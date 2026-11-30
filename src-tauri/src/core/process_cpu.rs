//! Current CPU usage per process, derived from successive process-list snapshots.
//!
//! Method (same definition as Task Manager's "CPU" column): between two snapshots,
//! `cpu% = Δ(kernel + user CPU time) / (Δ wall time × logical processors) × 100`.
//!
//! - Samples are keyed by the anchored process identity (`v1:{pid}:{creationTicks}`), so a
//!   recycled PID never inherits another process's history. Processes with an ephemeral
//!   identity or no readable CPU time get no percentage.
//! - The first snapshot of a process has no percentage (`None`): there is nothing to compare.
//! - Snapshots closer than `MIN_SAMPLE_INTERVAL_MS` reuse the previous value instead of
//!   computing a noisy one (e.g. two windows polling at once).
//! - Values are reported in tenths of a percent (0..=1000) and clamped to that range.
//! - Read-only: uses only the CPU times already queried by the process provider.

use std::collections::HashMap;
use std::sync::Mutex;
use std::time::Instant;

use crate::models::ProcessDto;

/// Shortest wall-clock gap between two samples that produces a new percentage.
pub const MIN_SAMPLE_INTERVAL_MS: u64 = 250;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Sample {
    cpu_ms: u64,
    at_ms: u64,
    tenths: Option<u16>,
}

/// Remembers the previous snapshot's CPU times. Holds no process handles.
#[derive(Debug)]
pub struct ProcessCpuSampler {
    origin: Instant,
    samples: Mutex<HashMap<String, Sample>>,
}

impl Default for ProcessCpuSampler {
    fn default() -> Self {
        Self::new()
    }
}

impl ProcessCpuSampler {
    pub fn new() -> Self {
        Self {
            origin: Instant::now(),
            samples: Mutex::new(HashMap::new()),
        }
    }

    /// Fills `cpu_percent_tenths` using a monotonic clock.
    pub fn annotate_now(&self, processes: &mut [ProcessDto], logical_processors: u32) {
        let now_ms = u64::try_from(self.origin.elapsed().as_millis()).unwrap_or(u64::MAX);
        self.annotate(processes, now_ms, logical_processors);
    }

    /// Fills `cpu_percent_tenths` for `processes` sampled at monotonic time `now_ms`, and
    /// forgets processes that are no longer present.
    pub fn annotate(&self, processes: &mut [ProcessDto], now_ms: u64, logical_processors: u32) {
        let mut samples = match self.samples.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        };
        let mut next = HashMap::with_capacity(processes.len());

        for process in processes.iter_mut() {
            process.cpu_percent_tenths = None;
            let Some(cpu_ms) = process.cpu_time_ms else {
                continue;
            };
            if !process.id.starts_with("v1:") {
                continue;
            }
            let sample = match samples.get(&process.id) {
                Some(prev) if now_ms.saturating_sub(prev.at_ms) < MIN_SAMPLE_INTERVAL_MS => *prev,
                Some(prev) => Sample {
                    cpu_ms,
                    at_ms: now_ms,
                    tenths: cpu_percent_tenths(
                        prev.cpu_ms,
                        prev.at_ms,
                        cpu_ms,
                        now_ms,
                        logical_processors,
                    ),
                },
                None => Sample {
                    cpu_ms,
                    at_ms: now_ms,
                    tenths: None,
                },
            };
            process.cpu_percent_tenths = sample.tenths;
            next.insert(process.id.clone(), sample);
        }
        *samples = next;
    }
}

/// CPU usage between two samples in tenths of a percent of the whole machine.
/// `None` when the inputs cannot give a meaningful value (no elapsed time, no processors,
/// or CPU time going backwards).
pub fn cpu_percent_tenths(
    prev_cpu_ms: u64,
    prev_at_ms: u64,
    cpu_ms: u64,
    at_ms: u64,
    logical_processors: u32,
) -> Option<u16> {
    if logical_processors == 0 {
        return None;
    }
    let wall_ms = at_ms.checked_sub(prev_at_ms).filter(|&d| d > 0)?;
    let used_ms = cpu_ms.checked_sub(prev_cpu_ms)?;
    let capacity_ms = u128::from(wall_ms) * u128::from(logical_processors);
    // Rounded to the nearest tenth of a percent.
    let tenths = (u128::from(used_ms) * 1000 + capacity_ms / 2) / capacity_ms;
    Some(tenths.min(1000) as u16)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::ProcessQueryStatus;

    fn proc(id: &str, cpu_ms: Option<u64>) -> ProcessDto {
        ProcessDto {
            id: id.to_string(),
            pid: 1,
            parent_pid: 0,
            name: "x.exe".to_string(),
            executable_path: None,
            created_at: None,
            working_set_bytes: None,
            cpu_time_ms: cpu_ms,
            cpu_percent_tenths: None,
            session_id: None,
            status: ProcessQueryStatus::Full,
        }
    }

    #[test]
    fn computes_share_of_all_logical_processors() {
        // 1 s of CPU in 1 s on 4 processors = one full core = 25.0 %.
        assert_eq!(cpu_percent_tenths(0, 0, 1000, 1000, 4), Some(250));
        // 15 ms in 2 s on 8 processors = 0.09375 % -> 0.1 %.
        assert_eq!(cpu_percent_tenths(100, 0, 115, 2000, 8), Some(1));
        // Idle.
        assert_eq!(cpu_percent_tenths(500, 0, 500, 2000, 8), Some(0));
    }

    #[test]
    fn clamps_and_rejects_meaningless_inputs() {
        assert_eq!(cpu_percent_tenths(0, 0, 10_000, 1000, 2), Some(1000));
        assert_eq!(cpu_percent_tenths(0, 1000, 10, 1000, 4), None); // no elapsed time
        assert_eq!(cpu_percent_tenths(0, 2000, 10, 1000, 4), None); // clock backwards
        assert_eq!(cpu_percent_tenths(50, 0, 10, 1000, 4), None); // CPU time backwards
        assert_eq!(cpu_percent_tenths(0, 0, 10, 1000, 0), None); // no processors
    }

    #[test]
    fn first_sample_is_unknown_then_values_follow() {
        let sampler = ProcessCpuSampler::new();
        let mut list = vec![proc("v1:10:abc", Some(1_000))];
        sampler.annotate(&mut list, 0, 2);
        assert_eq!(list[0].cpu_percent_tenths, None);

        let mut list = vec![proc("v1:10:abc", Some(1_500))];
        sampler.annotate(&mut list, 1_000, 2);
        assert_eq!(list[0].cpu_percent_tenths, Some(250)); // 500 ms / (1 s x 2)
    }

    #[test]
    fn recycled_pid_with_new_identity_starts_fresh() {
        let sampler = ProcessCpuSampler::new();
        sampler.annotate(&mut [proc("v1:10:old", Some(9_000))], 0, 1);
        let mut list = vec![proc("v1:10:new", Some(10))];
        sampler.annotate(&mut list, 2_000, 1);
        assert_eq!(list[0].cpu_percent_tenths, None);
    }

    #[test]
    fn ephemeral_or_unreadable_processes_get_no_value() {
        let sampler = ProcessCpuSampler::new();
        for t in [0, 2_000] {
            let mut list = vec![proc("eph:5:10", Some(t)), proc("v1:11:a", None)];
            sampler.annotate(&mut list, t, 1);
            assert!(list.iter().all(|p| p.cpu_percent_tenths.is_none()));
        }
    }

    #[test]
    fn close_snapshots_reuse_the_previous_value() {
        let sampler = ProcessCpuSampler::new();
        sampler.annotate(&mut [proc("v1:1:a", Some(0))], 0, 1);
        let mut l = vec![proc("v1:1:a", Some(500))];
        sampler.annotate(&mut l, 1_000, 1);
        assert_eq!(l[0].cpu_percent_tenths, Some(500));
        // 50 ms later: too close, keep 50.0 % instead of a noisy recomputation.
        let mut l = vec![proc("v1:1:a", Some(550))];
        sampler.annotate(&mut l, 1_050, 1);
        assert_eq!(l[0].cpu_percent_tenths, Some(500));
        // The baseline was kept, so the next real interval is measured from t=1000.
        let mut l = vec![proc("v1:1:a", Some(600))];
        sampler.annotate(&mut l, 2_000, 1);
        assert_eq!(l[0].cpu_percent_tenths, Some(100));
    }

    #[test]
    fn exited_processes_are_forgotten() {
        let sampler = ProcessCpuSampler::new();
        sampler.annotate(
            &mut [proc("v1:1:a", Some(0)), proc("v1:2:b", Some(0))],
            0,
            1,
        );
        sampler.annotate(&mut [proc("v1:1:a", Some(10))], 1_000, 1);
        assert_eq!(sampler.samples.lock().unwrap().len(), 1);
    }
}
