use serde::{Deserialize, Serialize};

/// Discovered source provenance indicating where the application was found.
#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum DiscoverySource {
    RegistryHklm64,
    RegistryHklm32,
    RegistryHkcu,
    StartMenuUser,
    StartMenuCommon,
    /// Packaged (Microsoft Store / MSIX) apps listed in the Shell `AppsFolder`.
    PackagedApps,
    TestFixture,
}

impl DiscoverySource {
    pub fn display_label(&self) -> &'static str {
        match self {
            DiscoverySource::RegistryHklm64 => "Registry (HKLM 64-bit)",
            DiscoverySource::RegistryHklm32 => "Registry (HKLM 32-bit)",
            DiscoverySource::RegistryHkcu => "Registry (HKCU User)",
            DiscoverySource::StartMenuUser => "Start Menu (User)",
            DiscoverySource::StartMenuCommon => "Start Menu (Common)",
            DiscoverySource::PackagedApps => "Packaged apps",
            DiscoverySource::TestFixture => "Test Fixture",
        }
    }
}

/// Operational availability state of a discovered application.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum AvailabilityState {
    /// The target executable has been verified to exist on disk.
    Available,
    /// A target path or installation folder was specified, but is missing from disk.
    MissingTarget,
    /// The application was recorded without a program DeskPilot can start.
    IncompleteMetadata,
    /// A shortcut or record exists, but the target has not yet been resolved or verified.
    Unverified,
}

impl AvailabilityState {
    pub fn as_str(&self) -> &'static str {
        match self {
            AvailabilityState::Available => "Available",
            AvailabilityState::MissingTarget => "MissingTarget",
            AvailabilityState::IncompleteMetadata => "IncompleteMetadata",
            AvailabilityState::Unverified => "Unverified",
        }
    }
}

/// Internal domain model representing an identified, normalized Windows application.
///
/// Note: Sensitive operating system details (such as raw executable paths or registry keys)
/// are preserved internally for future launcher functionality, but are NEVER exposed
/// across the IPC boundary to the frontend.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DiscoveredApplication {
    pub id: String,
    pub display_name: String,
    pub publisher: Option<String>,
    pub version: Option<String>,
    pub sources: Vec<DiscoverySource>,
    pub install_location: Option<String>,
    pub target_path: Option<String>,
    pub availability: AvailabilityState,
    pub discovered_at: u64,
    /// AppUserModelID of a packaged (MSIX / Store) app, e.g.
    /// `Microsoft.WindowsCalculator_8wekyb3d8bbwe!App`. `None` for Win32 apps.
    /// Packaged apps are launched by activation, never by executable path.
    #[serde(default)]
    pub package_aumid: Option<String>,
    /// How the app's Start menu shortcut starts `target_path`. `None` when no shortcut was found.
    #[serde(default)]
    pub shortcut: Option<ShortcutLaunch>,
    /// Icon file Windows lists for the app, used when `target_path` has no icon. Never launched.
    #[serde(default)]
    pub icon_path: Option<String>,
}

/// Launch details read from a Start menu shortcut. Internal only: never sent to the frontend.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct ShortcutLaunch {
    /// Command-line arguments exactly as stored in the shortcut.
    pub arguments: Option<String>,
    /// "Start in" folder, with environment variables expanded.
    pub working_directory: Option<String>,
}

/// A packaged app as reported by the platform scanner, before normalization.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RawPackagedEntry {
    pub display_name: String,
    pub aumid: String,
}
