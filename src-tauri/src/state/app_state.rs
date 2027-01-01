use crate::core::{ApplicationDiscoveryService, DiscoveryResult};
use crate::error::DomainError;
use crate::models::application::DiscoveredApplication;
use crate::models::system::{CpuCoordinatorState, SystemTimesSample};
use crate::security::InputGuard;
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Mutex, RwLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

/// Minimum interval in milliseconds between fresh Win32 CPU kernel sampling evaluations.
pub const MIN_CPU_SAMPLING_INTERVAL_MS: u64 = 500;

/// Default wait time in milliseconds for cold-start CPU baseline calibration.
pub const DEFAULT_CPU_BASELINE_WAIT_MS: u64 = 100;

/// Single synchronized in-memory catalog state.
///
/// Encapsulates generation tracking and application records within a unified
/// synchronization boundary, guaranteeing readers cannot observe torn state.
#[derive(Debug, Clone, Default)]
pub struct CatalogState {
    pub generation: u64,
    pub applications: HashMap<String, DiscoveredApplication>,
}

/// Application-wide runtime state managed by Tauri.
///
/// Contains internal operational health metadata, a discovery serialization mutex,
/// and the unified in-memory application catalog discovered from Windows.
#[derive(Debug)]
pub struct AppState {
    app_name: String,
    version: String,
    started_at: Instant,
    is_healthy: AtomicBool,
    is_quitting: AtomicBool,
    tray_available: AtomicBool,
    process_snapshot_seq: AtomicU64,
    catalog: RwLock<CatalogState>,
    discovery_lock: Mutex<()>,
    cpu_coordinator: Mutex<Option<CpuCoordinatorState>>,
    process_cpu: crate::core::ProcessCpuSampler,
}

impl AppState {
    pub fn new(app_name: impl Into<String>, version: impl Into<String>) -> Self {
        Self {
            app_name: app_name.into(),
            version: version.into(),
            started_at: Instant::now(),
            is_healthy: AtomicBool::new(true),
            is_quitting: AtomicBool::new(false),
            tray_available: AtomicBool::new(false),
            process_snapshot_seq: AtomicU64::new(1),
            catalog: RwLock::new(CatalogState::default()),
            discovery_lock: Mutex::new(()),
            cpu_coordinator: Mutex::new(None),
            process_cpu: crate::core::ProcessCpuSampler::new(),
        }
    }

    pub fn app_name(&self) -> &str {
        &self.app_name
    }

    pub fn version(&self) -> &str {
        &self.version
    }

    pub fn uptime_seconds(&self) -> u64 {
        self.started_at.elapsed().as_secs()
    }

    pub fn is_healthy(&self) -> bool {
        self.is_healthy.load(Ordering::Relaxed)
    }

    pub fn set_healthy(&self, healthy: bool) {
        self.is_healthy.store(healthy, Ordering::Relaxed);
    }

    pub fn is_quitting(&self) -> bool {
        self.is_quitting.load(Ordering::Relaxed)
    }

    pub fn set_quitting(&self, quitting: bool) {
        self.is_quitting.store(quitting, Ordering::Relaxed);
    }

    pub fn is_tray_available(&self) -> bool {
        self.tray_available.load(Ordering::Relaxed)
    }

    pub fn set_tray_available(&self, available: bool) {
        self.tray_available.store(available, Ordering::Relaxed);
    }

    /// Allocates the next monotonic process snapshot sequence number using a checked atomic increment.
    ///
    /// # Explicit Overflow Policy
    /// Snapshot sequence numbers increment monotonically starting from 1 up to `u64::MAX - 1`.
    /// When the sequence reaches `u64::MAX`, rather than wrapping or reusing sequence numbers,
    /// the function refuses further allocation and returns `Err(DomainError::OperationFailed)`.
    /// Concurrent callers are guaranteed never to receive duplicate sequence values or wrapped values.
    /// Used strictly to scope ephemeral process identities across snapshot iterations.
    /// Does not store process handles or records in `AppState`.
    pub fn next_process_snapshot_seq(&self) -> Result<u64, DomainError> {
        let mut current = self.process_snapshot_seq.load(Ordering::Relaxed);
        loop {
            if current == u64::MAX {
                return Err(DomainError::OperationFailed(
                    "Process snapshot sequence numbers exhausted (u64 overflow)".to_string(),
                ));
            }
            let next = current + 1;
            match self.process_snapshot_seq.compare_exchange_weak(
                current,
                next,
                Ordering::Relaxed,
                Ordering::Relaxed,
            ) {
                Ok(allocated) => return Ok(allocated),
                Err(actual) => current = actual,
            }
        }
    }

    /// Per-process CPU sampler used to derive current CPU % between snapshots.
    pub fn process_cpu(&self) -> &crate::core::ProcessCpuSampler {
        &self.process_cpu
    }

    /// Sets the process snapshot sequence number. Provided for deterministic boundary and overflow testing.
    pub fn set_process_snapshot_seq_for_testing(&self, seq: u64) {
        self.process_snapshot_seq.store(seq, Ordering::Relaxed);
    }

    /// Returns the current process snapshot sequence number without incrementing.
    pub fn current_process_snapshot_seq(&self) -> u64 {
        self.process_snapshot_seq.load(Ordering::Relaxed)
    }

    /// Returns the current CPU coordinator state, if initialized.
    pub fn cpu_coordinator_state(&self) -> Option<CpuCoordinatorState> {
        let guard = self
            .cpu_coordinator
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        *guard
    }

    /// Explicitly sets or resets the CPU coordinator state (provided for deterministic testing).
    pub fn set_cpu_coordinator_state_for_testing(&self, state: Option<CpuCoordinatorState>) {
        let mut guard = self
            .cpu_coordinator
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        *guard = state;
    }

    /// Coordinates CPU utilization sampling with mutual exclusion on cold start and rate limiting.
    ///
    /// Uses native Win32 `WindowsSystemProvider::query_system_times` and standard thread sleeping.
    pub fn sample_cpu_utilization(&self) -> Result<(f64, u64), DomainError> {
        self.sample_cpu_utilization_with(
            MIN_CPU_SAMPLING_INTERVAL_MS,
            DEFAULT_CPU_BASELINE_WAIT_MS,
            crate::platform::windows::WindowsSystemProvider::query_system_times,
            std::thread::sleep,
        )
    }

    /// Coordinates CPU utilization sampling with custom sample and sleep providers.
    pub fn sample_cpu_utilization_with<S, W>(
        &self,
        min_interval_ms: u64,
        baseline_wait_ms: u64,
        sample_fn: S,
        sleep_fn: W,
    ) -> Result<(f64, u64), DomainError>
    where
        S: FnMut() -> Result<SystemTimesSample, DomainError>,
        W: FnOnce(Duration),
    {
        self.sample_cpu_utilization_with_clock(
            min_interval_ms,
            baseline_wait_ms,
            sample_fn,
            sleep_fn,
            || {
                SystemTime::now()
                    .duration_since(UNIX_EPOCH)
                    .map(|d| d.as_millis() as u64)
                    .unwrap_or(0)
            },
        )
    }

    /// Fully parameterized CPU utilization sampling coordinator with custom clock supplier.
    ///
    /// # Concurrency & Synchronization Guarantees
    /// 1. **Cold-Start Mutual Exclusion:**
    ///    When uninitialized (`*guard == None`), the lock is held across the baseline sample,
    ///    the baseline delay (`baseline_wait_ms`), and the delta calculation.
    ///    Any concurrent threads attempting to sample block on this mutex. When they acquire
    ///    the lock after the baseline is established, they observe an initialized coordinator
    ///    with elapsed time ~0 ms, immediately returning the cached result without repeating
    ///    the baseline delay or querying the kernel again.
    /// 2. **Rate Limiting & Baseline Preservation:**
    ///    Subsequent queries arriving within `min_interval_ms` immediately return the cached
    ///    utilization percentage and timestamp without querying Win32 or perturbing the baseline.
    /// 3. **Monotonic Progression & Skew Resilience:**
    ///    Once `min_interval_ms` has elapsed (or if clock skew occurred), a fresh sample is taken,
    ///    delta utilization is computed against `baseline_sample`, and the coordinator is updated
    ///    with the new baseline and timestamp in a single atomic lock acquisition.
    pub fn sample_cpu_utilization_with_clock<S, W, C>(
        &self,
        min_interval_ms: u64,
        baseline_wait_ms: u64,
        mut sample_fn: S,
        sleep_fn: W,
        clock_fn: C,
    ) -> Result<(f64, u64), DomainError>
    where
        S: FnMut() -> Result<SystemTimesSample, DomainError>,
        W: FnOnce(Duration),
        C: Fn() -> u64,
    {
        let mut guard = self
            .cpu_coordinator
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());

        let now_ms = clock_fn();

        match *guard {
            None => {
                // Cold start: acquire initial baseline, sleep on background worker, acquire second sample
                let s0 = sample_fn()?;
                sleep_fn(Duration::from_millis(baseline_wait_ms));
                let s1 = sample_fn()?;
                let util = crate::core::SystemService::calculate_cpu_utilization(&s0, &s1);
                let evaluated_at = if s1.sampled_at_ms > 0 {
                    s1.sampled_at_ms
                } else {
                    now_ms
                };

                let state = CpuCoordinatorState::new(s1, util, evaluated_at);
                *guard = Some(state);
                Ok((util, evaluated_at))
            }
            Some(coord) => {
                let clock_skewed = now_ms < coord.last_evaluated_at_ms;
                let elapsed = now_ms.saturating_sub(coord.last_evaluated_at_ms);

                if !clock_skewed && elapsed < min_interval_ms {
                    // Cache hit: reuse prior utilization without perturbing baseline
                    return Ok((coord.last_utilization, coord.last_evaluated_at_ms));
                }

                // Minimum interval elapsed (or clock jump): compute delta against existing baseline
                let current = sample_fn()?;
                let util = crate::core::SystemService::calculate_cpu_utilization(
                    &coord.baseline_sample,
                    &current,
                );
                let evaluated_at = if current.sampled_at_ms > 0 {
                    current.sampled_at_ms
                } else {
                    now_ms
                };

                let state = CpuCoordinatorState::new(current, util, evaluated_at);
                *guard = Some(state);
                Ok((util, evaluated_at))
            }
        }
    }

    /// Atomically replaces the current application catalog with a new discovery generation.
    ///
    /// # Generational Semantics
    /// Generation count increments monotonically within the single write-lock acquisition.
    /// Generation overflow is handled deliberately by wrapping to 1 (reserving 0 for uninitialized).
    /// Internal domain models are indexed by their 128-bit application ID (`app_<32-hex>`).
    /// If duplicate IDs are encountered, later entries cleanly supersede earlier ones.
    pub fn update_catalog(
        &self,
        apps: Vec<DiscoveredApplication>,
    ) -> Result<(u64, usize), DomainError> {
        let mut map = HashMap::with_capacity(apps.len());
        for app in apps {
            map.insert(app.id.clone(), app);
        }
        let count = map.len();

        let mut lock = self
            .catalog
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner());

        // Deliberate overflow handling: 0 is uninitialized, wraps to 1
        let next_gen = lock.generation.checked_add(1).unwrap_or(1);
        lock.generation = next_gen;
        lock.applications = map;

        Ok((next_gen, count))
    }

    /// Safely retrieves an internal application record by its validated identifier.
    ///
    /// # Security Boundary
    /// 1. Strictly validates the identifier format before attempting any lookup.
    /// 2. Returns a cloned `DiscoveredApplication` record.
    /// 3. The catalog read lock is released immediately upon return, ensuring callers
    ///    never hold a catalog lock while performing disk I/O or pre-flight checks.
    pub fn get_application(&self, id: &str) -> Result<Option<DiscoveredApplication>, DomainError> {
        InputGuard::validate_application_id(id)?;

        let lock = self
            .catalog
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        Ok(lock.applications.get(id).cloned())
    }

    /// Safely retrieves an internal application record paired with its catalog generation.
    pub fn get_application_with_generation(
        &self,
        id: &str,
    ) -> Result<Option<(u64, DiscoveredApplication)>, DomainError> {
        InputGuard::validate_application_id(id)?;

        let lock = self
            .catalog
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        Ok(lock
            .applications
            .get(id)
            .cloned()
            .map(|app| (lock.generation, app)))
    }

    /// Returns the total number of applications currently stored in the in-memory catalog.
    pub fn catalog_len(&self) -> Result<usize, DomainError> {
        let lock = self
            .catalog
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        Ok(lock.applications.len())
    }

    /// Returns the current catalog generation counter.
    pub fn catalog_generation(&self) -> u64 {
        let lock = self
            .catalog
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        lock.generation
    }

    /// Clears the in-memory catalog and increments the generation counter within the write lock.
    pub fn clear_catalog(&self) -> Result<u64, DomainError> {
        let mut lock = self
            .catalog
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let next_gen = lock.generation.checked_add(1).unwrap_or(1);
        lock.generation = next_gen;
        lock.applications.clear();
        Ok(next_gen)
    }

    /// Returns a full snapshot of the catalog and its generation under a single read lock.
    /// Applications are sorted deterministically by display name then ID.
    pub fn catalog_snapshot(&self) -> Result<(u64, Vec<DiscoveredApplication>), DomainError> {
        let lock = self
            .catalog
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let mut apps: Vec<DiscoveredApplication> = lock.applications.values().cloned().collect();
        apps.sort_by(|a, b| {
            a.display_name
                .to_lowercase()
                .cmp(&b.display_name.to_lowercase())
                .then_with(|| a.id.cmp(&b.id))
        });
        Ok((lock.generation, apps))
    }

    /// Executes serialized application discovery.
    ///
    /// Serializes discovery scans via `discovery_lock` so concurrent requests cannot execute
    /// scans out of order or overwrite newer results with older ones.
    pub fn execute_serialized_discovery(&self) -> Result<DiscoveryResult, DomainError> {
        self.execute_serialized_discovery_with(ApplicationDiscoveryService::discover_all)
    }

    /// Executes serialized discovery with a custom scanner function.
    ///
    /// # Concurrency & Deadlock Prevention
    /// `discovery_lock` is held for the duration of the scan to serialize callers.
    /// No catalog locks are held during the scan (`scan_fn`).
    /// Catalog write lock is acquired briefly in `update_catalog` only after `scan_fn` succeeds.
    /// A fatal scan error aborts without modifying the pre-existing catalog.
    pub fn execute_serialized_discovery_with<F>(
        &self,
        scan_fn: F,
    ) -> Result<DiscoveryResult, DomainError>
    where
        F: FnOnce() -> Result<DiscoveryResult, DomainError>,
    {
        // 1. Acquire discovery serialization mutex
        let _guard = match self.discovery_lock.lock() {
            Ok(guard) => guard,
            Err(poisoned) => {
                // A prior discovery panicked. Deliberately recover guard to avoid permanent lockout.
                poisoned.into_inner()
            }
        };

        // 2. Perform discovery scan outside the catalog lock
        let result = scan_fn()?;

        // 3. Atomically replace catalog with internal domain models
        self.update_catalog(result.applications.clone())?;

        Ok(result)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::application::{AvailabilityState, DiscoverySource};
    use std::sync::Arc;

    fn make_test_app(id: &str, name: &str, target: Option<&str>) -> DiscoveredApplication {
        DiscoveredApplication {
            id: id.to_string(),
            display_name: name.to_string(),
            publisher: Some("Test Publisher".to_string()),
            version: Some("1.0.0".to_string()),
            sources: vec![DiscoverySource::TestFixture],
            install_location: None,
            target_path: target.map(|t| t.to_string()),
            availability: AvailabilityState::Available,
            discovered_at: 1000,
            package_aumid: None,
            shortcut: None,
            icon_path: None,
        }
    }

    #[test]
    fn test_app_state_initialization() {
        let state = AppState::new("DeskPilot", env!("CARGO_PKG_VERSION"));
        assert_eq!(state.app_name(), "DeskPilot");
        assert_eq!(state.version(), env!("CARGO_PKG_VERSION"));
        assert!(!state.version().trim().is_empty());
        assert!(state.is_healthy());
        assert!(!state.is_quitting());
        assert!(!state.is_tray_available());
        let _ = state.uptime_seconds();
        assert_eq!(state.catalog_len().unwrap(), 0);
        assert_eq!(state.catalog_generation(), 0);
    }

    #[test]
    fn test_app_state_health_toggle() {
        let state = AppState::new("DeskPilot", "0.1.0");
        state.set_healthy(false);
        assert!(!state.is_healthy());
        state.set_healthy(true);
        assert!(state.is_healthy());
    }

    #[test]
    fn test_app_state_quitting_toggle() {
        let state = AppState::new("DeskPilot", "0.1.0");
        assert!(!state.is_quitting());
        state.set_quitting(true);
        assert!(state.is_quitting());
        state.set_quitting(false);
        assert!(!state.is_quitting());
    }

    #[test]
    fn test_app_state_tray_available_toggle() {
        let state = AppState::new("DeskPilot", "0.1.0");
        assert!(!state.is_tray_available());
        state.set_tray_available(true);
        assert!(state.is_tray_available());
        state.set_tray_available(false);
        assert!(!state.is_tray_available());
    }

    #[test]
    fn test_process_snapshot_seq_lifecycle() {
        let state = AppState::new("DeskPilot", "0.1.0");
        assert_eq!(state.current_process_snapshot_seq(), 1);
        assert_eq!(state.next_process_snapshot_seq().unwrap(), 1);
        assert_eq!(state.next_process_snapshot_seq().unwrap(), 2);
        assert_eq!(state.next_process_snapshot_seq().unwrap(), 3);
        assert_eq!(state.current_process_snapshot_seq(), 4);
    }

    #[test]
    fn test_process_snapshot_seq_overflow_boundary() {
        let state = AppState::new("DeskPilot", "0.1.0");
        // Set counter to u64::MAX - 1
        state.set_process_snapshot_seq_for_testing(u64::MAX - 1);
        assert_eq!(state.current_process_snapshot_seq(), u64::MAX - 1);

        // Allocating u64::MAX - 1 succeeds and moves counter to u64::MAX
        let seq = state.next_process_snapshot_seq().unwrap();
        assert_eq!(seq, u64::MAX - 1);
        assert_eq!(state.current_process_snapshot_seq(), u64::MAX);

        // Once counter reaches u64::MAX, further allocations return Err
        let err1 = state.next_process_snapshot_seq();
        assert!(err1.is_err());
        assert_eq!(state.current_process_snapshot_seq(), u64::MAX);

        // Repeated attempts remain blocked and do not wrap
        let err2 = state.next_process_snapshot_seq();
        assert!(err2.is_err());
        assert_eq!(state.current_process_snapshot_seq(), u64::MAX);
    }

    #[test]
    fn test_process_snapshot_seq_concurrency() {
        use std::sync::Arc;
        use std::thread;

        let state = Arc::new(AppState::new("DeskPilot", "0.1.0"));
        let mut handles = Vec::new();

        for _ in 0..10 {
            let state_clone = Arc::clone(&state);
            handles.push(thread::spawn(move || {
                let mut seqs = Vec::new();
                for _ in 0..50 {
                    seqs.push(state_clone.next_process_snapshot_seq().unwrap());
                }
                seqs
            }));
        }

        let mut all_seqs = Vec::new();
        for h in handles {
            all_seqs.extend(h.join().unwrap());
        }

        assert_eq!(all_seqs.len(), 500);
        all_seqs.sort_unstable();
        all_seqs.dedup();
        // Strict uniqueness across concurrent threads
        assert_eq!(all_seqs.len(), 500);
        assert_eq!(all_seqs[0], 1);
        assert_eq!(all_seqs[499], 500);
    }

    #[test]
    fn test_catalog_update_and_lookup() {
        let state = AppState::new("DeskPilot", "0.1.0");
        let id = "app_0123456789abcdef0123456789abcdef";
        let app = make_test_app(id, "Test App", Some("C:\\App\\app.exe"));

        let (generation, count) = state.update_catalog(vec![app.clone()]).unwrap();
        assert_eq!(generation, 1);
        assert_eq!(count, 1);
        assert_eq!(state.catalog_len().unwrap(), 1);
        assert_eq!(state.catalog_generation(), 1);

        let retrieved = state.get_application(id).unwrap().expect("App must exist");
        assert_eq!(retrieved.id, id);
        assert_eq!(retrieved.display_name, "Test App");
        assert_eq!(retrieved.target_path.as_deref(), Some("C:\\App\\app.exe"));

        let with_gen = state
            .get_application_with_generation(id)
            .unwrap()
            .expect("Must exist with gen");
        assert_eq!(with_gen.0, 1);
        assert_eq!(with_gen.1.id, id);
    }

    #[test]
    fn test_catalog_malformed_and_unknown_id_rejection() {
        let state = AppState::new("DeskPilot", "0.1.0");
        let valid_unknown = "app_11111111111111111111111111111111";

        // Malformed IDs return InvalidInput error
        assert!(state.get_application("invalid-id").is_err());
        assert!(
            state
                .get_application("../app_0123456789abcdef0123456789abcdef")
                .is_err()
        );
        assert!(state.get_application("").is_err());
        // Whitespace rejected
        assert!(
            state
                .get_application(" app_11111111111111111111111111111111")
                .is_err()
        );

        // Valid syntax ID that is not in catalog returns Ok(None)
        let result = state.get_application(valid_unknown).unwrap();
        assert!(result.is_none());
    }

    #[test]
    fn test_catalog_atomic_replacement() {
        let state = AppState::new("DeskPilot", "0.1.0");
        let id_a = "app_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
        let id_b = "app_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

        state
            .update_catalog(vec![make_test_app(id_a, "App A", None)])
            .unwrap();
        assert_eq!(state.catalog_generation(), 1);
        assert!(state.get_application(id_a).unwrap().is_some());

        // Replace with new generation containing only App B
        state
            .update_catalog(vec![make_test_app(id_b, "App B", None)])
            .unwrap();
        assert_eq!(state.catalog_generation(), 2);
        assert!(state.get_application(id_a).unwrap().is_none());
        assert!(state.get_application(id_b).unwrap().is_some());
    }

    #[test]
    fn test_catalog_empty_and_clear_behavior() {
        let state = AppState::new("DeskPilot", "0.1.0");
        let id = "app_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

        state
            .update_catalog(vec![make_test_app(id, "App A", None)])
            .unwrap();
        assert_eq!(state.catalog_len().unwrap(), 1);

        state.clear_catalog().unwrap();
        assert_eq!(state.catalog_len().unwrap(), 0);
        assert_eq!(state.catalog_generation(), 2);
        assert!(state.get_application(id).unwrap().is_none());
    }

    #[test]
    fn test_catalog_duplicate_id_handling() {
        let state = AppState::new("DeskPilot", "0.1.0");
        let id = "app_cccccccccccccccccccccccccccccccc";
        let app1 = make_test_app(id, "Version 1", Some("C:\\v1.exe"));
        let app2 = make_test_app(id, "Version 2", Some("C:\\v2.exe"));

        let (generation, count) = state.update_catalog(vec![app1, app2]).unwrap();
        assert_eq!(generation, 1);
        assert_eq!(count, 1, "Duplicate IDs must result in exactly 1 entry");
        let app = state.get_application(id).unwrap().unwrap();
        assert_eq!(app.display_name, "Version 2");
    }

    #[test]
    fn test_catalog_snapshot_sorting_and_atomic_generation() {
        let state = AppState::new("DeskPilot", "0.1.0");
        let id_z = "app_ffffffffffffffffffffffffffffffff";
        let id_a = "app_00000000000000000000000000000000";

        state
            .update_catalog(vec![
                make_test_app(id_z, "Zebra App", None),
                make_test_app(id_a, "Alpha App", None),
            ])
            .unwrap();

        let (generation, snapshot) = state.catalog_snapshot().unwrap();
        assert_eq!(generation, 1);
        assert_eq!(snapshot.len(), 2);
        assert_eq!(snapshot[0].display_name, "Alpha App");
        assert_eq!(snapshot[1].display_name, "Zebra App");
    }

    #[test]
    fn test_concurrent_catalog_readers_and_writers() {
        let state = Arc::new(AppState::new("DeskPilot", "0.1.0"));
        let mut handles = vec![];

        // Spawn multiple reader threads
        for _ in 0..4 {
            let state_clone = Arc::clone(&state);
            handles.push(std::thread::spawn(move || {
                for _ in 0..50 {
                    let _ = state_clone.catalog_snapshot();
                    let _ = state_clone.catalog_len();
                    let _ = state_clone.catalog_generation();
                    std::thread::yield_now();
                }
            }));
        }

        // Spawn writer threads
        for i in 0..2 {
            let state_clone = Arc::clone(&state);
            handles.push(std::thread::spawn(move || {
                for j in 0..20 {
                    let id = format!("app_{:032x}", i * 100 + j);
                    let app = make_test_app(&id, "Concurrent App", None);
                    state_clone.update_catalog(vec![app]).unwrap();
                    std::thread::yield_now();
                }
            }));
        }

        for handle in handles {
            handle.join().expect("Concurrent thread must not panic");
        }

        assert!(state.catalog_generation() > 0);
    }

    #[test]
    fn test_serialized_discovery_execution_and_order() {
        let state = Arc::new(AppState::new("DeskPilot", "0.1.0"));

        let id_slow = "app_11111111111111111111111111111111";
        let id_fast = "app_22222222222222222222222222222222";

        let state_t1 = Arc::clone(&state);
        let t1 = std::thread::spawn(move || {
            state_t1
                .execute_serialized_discovery_with(|| {
                    // Simulate slow scan
                    std::thread::sleep(std::time::Duration::from_millis(60));
                    Ok(DiscoveryResult {
                        applications: vec![make_test_app(id_slow, "Slow App", None)],
                        scanned_sources: vec!["Source1".to_string()],
                        partial_failures: vec![],
                    })
                })
                .unwrap();
        });

        // Small delay to ensure T1 acquired discovery_lock first
        std::thread::sleep(std::time::Duration::from_millis(15));

        let state_t2 = Arc::clone(&state);
        let t2 = std::thread::spawn(move || {
            state_t2
                .execute_serialized_discovery_with(|| {
                    // Fast scan
                    Ok(DiscoveryResult {
                        applications: vec![make_test_app(id_fast, "Fast App", None)],
                        scanned_sources: vec!["Source2".to_string()],
                        partial_failures: vec![],
                    })
                })
                .unwrap();
        });

        t1.join().unwrap();
        t2.join().unwrap();

        // Because T1 ran first and held the discovery_lock, T2 waited and ran SECOND.
        // Therefore, T2's result is the final state and did NOT get overwritten by T1.
        assert_eq!(state.catalog_generation(), 2);
        assert!(state.get_application(id_fast).unwrap().is_some());
        assert!(state.get_application(id_slow).unwrap().is_none());
    }

    #[test]
    fn test_serialized_discovery_failure_preserves_catalog() {
        let state = AppState::new("DeskPilot", "0.1.0");
        let id = "app_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

        // Initial discovery succeeds
        state
            .execute_serialized_discovery_with(|| {
                Ok(DiscoveryResult {
                    applications: vec![make_test_app(id, "Initial App", None)],
                    scanned_sources: vec![],
                    partial_failures: vec![],
                })
            })
            .unwrap();
        assert_eq!(state.catalog_len().unwrap(), 1);
        assert_eq!(state.catalog_generation(), 1);

        // Subsequent discovery fails fatally
        let err = state.execute_serialized_discovery_with(|| {
            Err(DomainError::InternalError(
                "Simulated fatal scanner failure".to_string(),
            ))
        });
        assert!(err.is_err());

        // Previous catalog state MUST be preserved intact
        assert_eq!(state.catalog_len().unwrap(), 1);
        assert_eq!(state.catalog_generation(), 1);
        assert!(state.get_application(id).unwrap().is_some());
    }

    #[test]
    fn test_lock_poison_recovery() {
        let state = Arc::new(AppState::new("DeskPilot", "0.1.0"));
        let state_panic = Arc::clone(&state);

        // Intentionally poison the catalog lock by panicking while holding write guard
        let _ = std::thread::spawn(move || {
            let _lock = state_panic.catalog.write().unwrap();
            panic!("Intentional test panic to poison catalog RwLock");
        })
        .join();

        // Lock is now poisoned. Operations must recover gracefully via into_inner()
        let id = "app_1234567890abcdef1234567890abcdef";
        let (generation, count) = state
            .update_catalog(vec![make_test_app(id, "Recovered App", None)])
            .expect("Must recover from poisoned lock");
        assert_eq!(generation, 1);
        assert_eq!(count, 1);
        assert!(state.get_application(id).unwrap().is_some());
    }

    #[test]
    fn test_sample_cpu_utilization_cold_start_initialization() {
        let state = AppState::new("DeskPilot", "0.1.0");
        assert!(state.cpu_coordinator_state().is_none());

        let mut sample_count = 0;
        let mut sleep_called = false;

        let res = state.sample_cpu_utilization_with_clock(
            500,
            100,
            || {
                sample_count += 1;
                if sample_count == 1 {
                    Ok(SystemTimesSample::new(1000, 1000, 500, 1000))
                } else {
                    // Delta: Idle=100, Kernel=100, User=0 => 0% busy
                    Ok(SystemTimesSample::new(1100, 1100, 500, 1100))
                }
            },
            |_dur| {
                sleep_called = true;
            },
            || 1100,
        );

        assert!(res.is_ok());
        let (util, evaluated_at) = res.unwrap();
        assert_eq!(util, 0.0);
        assert_eq!(evaluated_at, 1100);
        assert_eq!(sample_count, 2);
        assert!(sleep_called);

        let coord = state.cpu_coordinator_state().expect("Must be initialized");
        assert_eq!(coord.last_utilization, 0.0);
        assert_eq!(coord.last_evaluated_at_ms, 1100);
        assert_eq!(coord.baseline_sample.sampled_at_ms, 1100);
    }

    #[test]
    fn test_sample_cpu_utilization_cache_hit_under_interval() {
        let state = AppState::new("DeskPilot", "0.1.0");
        // Pre-seed state at t=1000 with 45.0%
        let baseline = SystemTimesSample::new(1000, 1000, 500, 1000);
        state.set_cpu_coordinator_state_for_testing(Some(CpuCoordinatorState::new(
            baseline, 45.0, 1000,
        )));

        let mut sample_called = false;
        // Query at t=1200 (200ms elapsed < 500ms min interval)
        let res = state.sample_cpu_utilization_with_clock(
            500,
            100,
            || {
                sample_called = true;
                Ok(SystemTimesSample::new(2000, 2000, 1000, 1200))
            },
            |_| panic!("Sleep should never be called on cache hit"),
            || 1200,
        );

        assert!(res.is_ok());
        let (util, evaluated_at) = res.unwrap();
        assert_eq!(util, 45.0);
        assert_eq!(evaluated_at, 1000);
        assert!(
            !sample_called,
            "Win32 sampling must not be called when inside cache interval"
        );

        // Baseline must be unchanged
        let coord = state.cpu_coordinator_state().unwrap();
        assert_eq!(coord.baseline_sample, baseline);
    }

    #[test]
    fn test_sample_cpu_utilization_recalculation_after_interval() {
        let state = AppState::new("DeskPilot", "0.1.0");
        // Pre-seed state at t=1000 with baseline
        let baseline = SystemTimesSample::new(1000, 1000, 500, 1000);
        state.set_cpu_coordinator_state_for_testing(Some(CpuCoordinatorState::new(
            baseline, 20.0, 1000,
        )));

        let mut sample_called = false;
        // Query at t=1600 (600ms elapsed >= 500ms min interval)
        // Delta: Idle=0, Kernel=50, User=50 => Total=100, Busy=100 => 100.0%
        let s2 = SystemTimesSample::new(1000, 1050, 550, 1600);
        let res = state.sample_cpu_utilization_with_clock(
            500,
            100,
            || {
                sample_called = true;
                Ok(s2)
            },
            |_| panic!("Sleep should never be called on delta update"),
            || 1600,
        );

        assert!(res.is_ok());
        let (util, evaluated_at) = res.unwrap();
        assert_eq!(util, 100.0);
        assert_eq!(evaluated_at, 1600);
        assert!(sample_called);

        // Baseline must advance to s2
        let coord = state.cpu_coordinator_state().unwrap();
        assert_eq!(coord.baseline_sample, s2);
        assert_eq!(coord.last_utilization, 100.0);
        assert_eq!(coord.last_evaluated_at_ms, 1600);
    }

    #[test]
    fn test_sample_cpu_utilization_clock_backward_skew_recovery() {
        let state = AppState::new("DeskPilot", "0.1.0");
        let baseline = SystemTimesSample::new(1000, 1000, 500, 5000);
        state.set_cpu_coordinator_state_for_testing(Some(CpuCoordinatorState::new(
            baseline, 30.0, 5000,
        )));

        // System clock jumped backward from 5000 to 2000 (NTP correction)
        let s_new = SystemTimesSample::new(1000, 1100, 500, 2000);
        let res = state.sample_cpu_utilization_with_clock(
            500,
            100,
            || Ok(s_new),
            |_| panic!("Sleep should never be called on refresh"),
            || 2000,
        );

        assert!(res.is_ok());
        let (util, evaluated_at) = res.unwrap();
        assert_eq!(evaluated_at, 2000);
        assert_eq!(util, 100.0); // Delta: Idle=0, Kernel=100, User=0 => Total=100, Busy=100 => 100.0% busy
        let coord = state.cpu_coordinator_state().unwrap();
        assert_eq!(coord.last_evaluated_at_ms, 2000);
    }

    #[test]
    fn test_sample_cpu_utilization_concurrent_single_cold_start_wait() {
        use std::sync::Arc;
        use std::sync::atomic::AtomicUsize;
        use std::thread;

        let state = Arc::new(AppState::new("DeskPilot", "0.1.0"));
        let sleep_counter = Arc::new(AtomicUsize::new(0));
        let sample_counter = Arc::new(AtomicUsize::new(0));

        let mut handles = Vec::new();

        for _ in 0..8 {
            let state_clone = Arc::clone(&state);
            let sleep_counter_clone = Arc::clone(&sleep_counter);
            let sample_counter_clone = Arc::clone(&sample_counter);

            handles.push(thread::spawn(move || {
                state_clone.sample_cpu_utilization_with_clock(
                    500,
                    50,
                    || {
                        sample_counter_clone.fetch_add(1, Ordering::Relaxed);
                        Ok(SystemTimesSample::new(1000, 1050, 550, 1000))
                    },
                    |dur| {
                        sleep_counter_clone.fetch_add(1, Ordering::Relaxed);
                        thread::sleep(dur);
                    },
                    || 1000,
                )
            }));
        }

        let mut results = Vec::new();
        for h in handles {
            results.push(h.join().expect("Concurrent sampler thread must not panic"));
        }

        // Exactly one thread performed the cold-start wait
        assert_eq!(sleep_counter.load(Ordering::Relaxed), 1);
        // Initial cold start took exactly 2 samples, subsequent threads used the cache
        assert_eq!(sample_counter.load(Ordering::Relaxed), 2);

        // Every thread received Ok
        for r in results {
            assert!(r.is_ok());
        }
    }

    #[test]
    fn test_sample_cpu_utilization_error_propagation_leaves_state_clean() {
        let state = AppState::new("DeskPilot", "0.1.0");
        let res = state.sample_cpu_utilization_with_clock(
            500,
            100,
            || Err(DomainError::Unavailable("Win32 API error".to_string())),
            |_| (),
            || 1000,
        );

        assert!(res.is_err());
        // Coordinator must remain None
        assert!(state.cpu_coordinator_state().is_none());
    }
}
