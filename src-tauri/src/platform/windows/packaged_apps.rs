//! Packaged (Microsoft Store / MSIX) app discovery, icons and activation.
//!
//! - Discovery enumerates the Shell `AppsFolder` (the list Start shows) and keeps only
//!   entries whose AppUserModelID has the packaged form `Family!AppId`. Win32 apps are
//!   already covered by the registry and Start Menu scanners.
//! - Activation uses `IApplicationActivationManager`, the documented way to start a
//!   packaged app. No shell strings, `explorer.exe`, `shell:` URIs or subprocesses.
//! - Icons come from `IShellItemImageFactory` and reuse the GDI reader of
//!   `icon_extractor`.
//!
//! Every COM call runs on a thread that initializes COM for itself (`ComApartment`).
//! Discovery and activation use a dedicated short-lived thread, because Tauri's synchronous
//! commands run on the UI thread, whose COM apartment belongs to the webview.

use windows::Win32::Foundation::{PROPERTYKEY, RPC_E_CHANGED_MODE, SIZE};
use windows::Win32::Graphics::Gdi::{CreateCompatibleDC, DeleteDC, DeleteObject, HGDIOBJ};
use windows::Win32::System::Com::{
    CLSCTX_LOCAL_SERVER, COINIT_APARTMENTTHREADED, CoCreateInstance, CoInitializeEx, CoTaskMemFree,
    CoUninitialize,
};
use windows::Win32::UI::Shell::{
    AO_NONE, ApplicationActivationManager, BHID_EnumItems, FOLDERID_AppsFolder,
    IApplicationActivationManager, IEnumShellItems, IShellItem, IShellItem2,
    IShellItemImageFactory, KF_FLAG_DEFAULT, SHCreateItemInKnownFolder, SHGetKnownFolderItem,
    SIGDN_NORMALDISPLAY, SIIGBF_ICONONLY,
};
use windows::core::{GUID, HSTRING, Interface, PCWSTR, PWSTR};

use crate::models::RawPackagedEntry;
use crate::security::InputGuard;

/// `PKEY_AppUserModel_ID` {9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3}, 5 (propkey.h).
const PKEY_APPUSERMODEL_ID: PROPERTYKEY = PROPERTYKEY {
    fmtid: GUID::from_u128(0x9F4C2855_9F79_4B39_A8D0_E1D42DE1D5F3),
    pid: 5,
};

/// Upper bound on AppsFolder entries read, against a misbehaving shell extension.
const MAX_APPS_FOLDER_ITEMS: usize = 10_000;

/// Initializes COM (single-threaded apartment) for the current thread and undoes it on drop.
///
/// If the thread already belongs to another apartment (`RPC_E_CHANGED_MODE`), COM is
/// usable as is and must not be uninitialized by us.
struct ComApartment {
    owns_init: bool,
}

impl ComApartment {
    fn enter() -> Result<Self, String> {
        // SAFETY: plain COM initialization for the calling thread.
        let hr = unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) };
        if hr == RPC_E_CHANGED_MODE {
            return Ok(Self { owns_init: false });
        }
        // S_OK and S_FALSE both require a matching CoUninitialize.
        hr.ok()
            .map(|_| Self { owns_init: true })
            .map_err(|e| format!("COM initialization failed ({:#010x}).", e.code().0))
    }
}

impl Drop for ComApartment {
    fn drop(&mut self) {
        if self.owns_init {
            // SAFETY: balances the successful CoInitializeEx above on the same thread.
            unsafe { CoUninitialize() };
        }
    }
}

/// Runs `f` on a new thread with its own COM apartment and waits for the result.
fn on_com_thread<T: Send + 'static>(
    name: &str,
    f: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    std::thread::Builder::new()
        .name(name.to_string())
        .spawn(move || {
            let _com = ComApartment::enter()?;
            f()
        })
        .map_err(|_| "Could not start the packaged-app worker thread.".to_string())?
        .join()
        .map_err(|_| "The packaged-app worker thread stopped unexpectedly.".to_string())?
}

/// Copies and frees a COM-allocated wide string.
fn take_pwstr(p: PWSTR) -> Option<String> {
    if p.is_null() {
        return None;
    }
    // SAFETY: `p` is a valid NUL-terminated string allocated by the shell with
    // CoTaskMemAlloc; it is read once and then freed exactly once.
    let s = unsafe { p.to_string().ok() };
    unsafe { CoTaskMemFree(Some(p.0 as *const _)) };
    s
}

/// Lists packaged apps visible to the current user in Start. No administrator rights.
pub fn enumerate_packaged_apps() -> Result<Vec<RawPackagedEntry>, String> {
    on_com_thread("deskpilot-packaged-scan", || {
        // SAFETY: COM is initialized on this thread; all interfaces are released on drop.
        unsafe {
            let folder: IShellItem =
                SHGetKnownFolderItem(&FOLDERID_AppsFolder, KF_FLAG_DEFAULT, None)
                    .map_err(|e| format!("AppsFolder unavailable ({:#010x}).", e.code().0))?;
            let items: IEnumShellItems = folder
                .BindToHandler(None, &BHID_EnumItems)
                .map_err(|e| format!("AppsFolder enumeration failed ({:#010x}).", e.code().0))?;

            let mut out = Vec::new();
            for _ in 0..MAX_APPS_FOLDER_ITEMS {
                let mut buf: [Option<IShellItem>; 1] = [None];
                let mut fetched = 0u32;
                if items.Next(&mut buf, Some(&mut fetched)).is_err() || fetched == 0 {
                    break;
                }
                let Some(item) = buf[0].take() else { break };

                let Some(aumid) = item
                    .cast::<IShellItem2>()
                    .ok()
                    .and_then(|i2| i2.GetString(&PKEY_APPUSERMODEL_ID).ok())
                    .and_then(take_pwstr)
                else {
                    continue;
                };
                // Win32 entries (no `!`) are left to the existing scanners.
                if InputGuard::validate_packaged_aumid(&aumid).is_err() {
                    continue;
                }
                let display_name = item
                    .GetDisplayName(SIGDN_NORMALDISPLAY)
                    .ok()
                    .and_then(take_pwstr)
                    .unwrap_or_default();
                out.push(RawPackagedEntry {
                    display_name,
                    aumid,
                });
            }
            Ok(out)
        }
    })
}

/// Starts a packaged app and returns its process ID.
///
/// The caller must pass an AUMID taken from the in-memory catalog; it is re-validated here.
/// The returned PID can belong to an already-running instance (single-instance apps).
pub fn activate_packaged_app(aumid: &str) -> Result<u32, String> {
    InputGuard::validate_packaged_aumid(aumid)
        .map_err(|_| "Invalid app identifier.".to_string())?;
    let aumid = HSTRING::from(aumid);
    on_com_thread("deskpilot-packaged-launch", move || {
        // SAFETY: COM is initialized on this thread; arguments are a valid HSTRING and a
        // null argument string.
        unsafe {
            let manager: IApplicationActivationManager =
                CoCreateInstance(&ApplicationActivationManager, None, CLSCTX_LOCAL_SERVER)
                    .map_err(|e| {
                        format!("Activation service unavailable ({:#010x}).", e.code().0)
                    })?;
            manager
                .ActivateApplication(&aumid, PCWSTR::null(), AO_NONE)
                .map_err(|e| activation_error_message(e.code().0))
        }
    })
}

/// Sanitized, user-facing message for an activation failure.
fn activation_error_message(hresult: i32) -> String {
    // 0x80073CF1 ERROR_INSTALL_PACKAGE_NOT_FOUND / 0x80070490 ERROR_NOT_FOUND
    match hresult as u32 {
        0x8007_3CF1 | 0x8007_0490 => {
            "The app is no longer installed. Refresh the app list.".to_string()
        }
        0x8007_0005 => "Windows denied starting this app.".to_string(),
        other => format!("Windows could not start this app ({other:#010x})."),
    }
}

/// Reads a packaged app's icon at `size` x `size` as straight RGBA, top row first.
/// `None` when the app has no usable icon. Intended for a blocking worker thread.
pub fn extract_packaged_icon_rgba(aumid: &str, size: u32) -> Option<Vec<u8>> {
    if size == 0 || size > 256 || InputGuard::validate_packaged_aumid(aumid).is_err() {
        return None;
    }
    let _com = ComApartment::enter().ok()?;
    // SAFETY: COM is initialized on this thread. The HBITMAP returned by GetImage is owned
    // by us and deleted exactly once below.
    unsafe {
        let item: IShellItem =
            SHCreateItemInKnownFolder(&FOLDERID_AppsFolder, KF_FLAG_DEFAULT, &HSTRING::from(aumid))
                .ok()?;
        let factory: IShellItemImageFactory = item.cast().ok()?;
        let side = i32::try_from(size).ok()?;
        let bitmap = factory
            .GetImage(SIZE { cx: side, cy: side }, SIIGBF_ICONONLY)
            .ok()?;

        let dc = CreateCompatibleDC(None);
        let pixels = if dc.is_invalid() {
            None
        } else {
            let bgra = super::icon_extractor::read_hbitmap_bgra(dc.0, bitmap.0, size);
            let _ = DeleteDC(dc);
            bgra
        };
        let _ = DeleteObject(HGDIOBJ(bitmap.0));
        pixels.map(|mut bgra| {
            unpremultiply_if_needed(&mut bgra);
            for px in bgra.as_chunks_mut::<4>().0 {
                px.swap(0, 2); // BGRA -> RGBA
            }
            bgra
        })
    }
}

/// Shell thumbnails are usually premultiplied by alpha; the frontend expects straight alpha.
/// Converts only when every pixel is consistent with premultiplication (no channel above its
/// alpha), so straight-alpha bitmaps are left untouched.
fn unpremultiply_if_needed(bgra: &mut [u8]) {
    let premultiplied = bgra
        .as_chunks::<4>()
        .0
        .iter()
        .all(|px| px[0] <= px[3] && px[1] <= px[3] && px[2] <= px[3]);
    if !premultiplied {
        return;
    }
    for px in bgra.as_chunks_mut::<4>().0 {
        let a = u32::from(px[3]);
        if a == 0 || a == 255 {
            continue;
        }
        for c in &mut px[..3] {
            *c = ((u32::from(*c) * 255 + a / 2) / a).min(255) as u8;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unpremultiply_converts_premultiplied_pixels_only() {
        // Half-transparent white, premultiplied: (128,128,128,128) -> (255,255,255,128).
        let mut px = vec![128u8, 128, 128, 128, 0, 0, 0, 0];
        unpremultiply_if_needed(&mut px);
        assert_eq!(px, vec![255, 255, 255, 128, 0, 0, 0, 0]);

        // A channel above alpha means the bitmap is straight alpha: left untouched.
        let mut straight = vec![200u8, 10, 10, 100];
        unpremultiply_if_needed(&mut straight);
        assert_eq!(straight, vec![200, 10, 10, 100]);
    }

    #[test]
    fn activation_errors_are_sanitized() {
        assert!(activation_error_message(0x8007_3CF1_u32 as i32).contains("no longer installed"));
        assert!(activation_error_message(0x8007_0005_u32 as i32).contains("denied"));
        assert!(activation_error_message(0x8000_4005_u32 as i32).contains("0x80004005"));
    }

    #[test]
    fn rejects_malformed_aumid_before_com() {
        assert!(activate_packaged_app("calc.exe; whoami").is_err());
        assert!(extract_packaged_icon_rgba("not-an-aumid", 64).is_none());
    }

    /// Runs against the real Windows shell. CI (windows-2022) and every Windows 10/11
    /// desktop ship the packaged Settings app.
    #[test]
    fn enumerates_settings_app_without_admin_requirements() {
        let apps = enumerate_packaged_apps().expect("AppsFolder enumeration should succeed");
        assert!(!apps.is_empty(), "expected at least one packaged app");
        for app in &apps {
            assert!(
                InputGuard::validate_packaged_aumid(&app.aumid).is_ok(),
                "{}",
                app.aumid
            );
        }
        assert!(
            apps.iter().any(|a| a
                .aumid
                .eq_ignore_ascii_case("windows.immersivecontrolpanel_cw5n1h2txyewy!microsoft.windows.immersivecontrolpanel")),
            "Settings app not found among {} packaged apps",
            apps.len()
        );
    }

    #[test]
    fn extracts_settings_icon_at_catalog_size() {
        let px = extract_packaged_icon_rgba(
            "windows.immersivecontrolpanel_cw5n1h2txyewy!microsoft.windows.immersivecontrolpanel",
            64,
        )
        .expect("Settings icon should resolve");
        assert_eq!(px.len(), 64 * 64 * 4);
        assert!(
            px.as_chunks::<4>().0.iter().any(|p| p[3] > 0),
            "icon is fully transparent"
        );
    }
}
