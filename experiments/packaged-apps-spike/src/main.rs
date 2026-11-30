//! T3 spike: discover packaged apps via the Shell AppsFolder, compare with the
//! WinRT PackageManager API, resolve icons and (optionally) launch apps via
//! IApplicationActivationManager. No PowerShell, no subprocesses, read-only
//! except for the explicit `--launch` option.
//!
//! Usage (Windows, normal non-admin terminal):
//!   packaged-apps-spike.exe                 discovery + icons + comparison, no launches
//!   packaged-apps-spike.exe --launch        also launches the 4 target apps + invalid-AUMID test
//!   packaged-apps-spike.exe --iterations 10 number of timed enumeration runs (default 5)
//! Writes `spike-report.json` and `spike-apps.tsv` to the current directory.

mod aumid;

#[cfg(not(windows))]
fn main() {
    eprintln!("This prototype only runs on Windows. Run `cargo test` for the portable unit tests.");
    std::process::exit(2);
}

#[cfg(windows)]
fn main() {
    if let Err(e) = win::run() {
        eprintln!("spike failed: {e:?}");
        std::process::exit(1);
    }
}

#[cfg(windows)]
mod win {
    use crate::aumid::{family_of, is_packaged_aumid, json_str, median_ms};
    use std::fmt::Write as _;
    use std::time::Instant;
    use windows::core::{Interface, GUID, HSTRING, PCWSTR, PWSTR};
    use windows::Management::Deployment::PackageManager;
    use windows::Win32::Foundation::{CloseHandle, HANDLE, SIZE};
    use windows::Win32::Graphics::Gdi::{DeleteObject, GetObjectW, BITMAP, HGDIOBJ};
    use windows::Win32::Security::{GetTokenInformation, TokenElevation, TOKEN_ELEVATION, TOKEN_QUERY};
    use windows::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize, CLSCTX_LOCAL_SERVER,
        COINIT_APARTMENTTHREADED,
    };
    use windows::Win32::System::Registry::{RegGetValueW, HKEY_LOCAL_MACHINE, RRF_RT_REG_DWORD, RRF_RT_REG_SZ};
    use windows::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};
    
    use windows::Win32::Foundation::PROPERTYKEY;
    use windows::Win32::UI::Shell::{
        ApplicationActivationManager, FOLDERID_AppsFolder, IApplicationActivationManager,
        IEnumShellItems, IShellItem, IShellItem2, IShellItemImageFactory, SHGetKnownFolderItem,
        AO_NONE, BHID_EnumItems, KF_FLAG_DEFAULT, SIGDN_NORMALDISPLAY, SIGDN_PARENTRELATIVEPARSING,
        SIIGBF_ICONONLY,
    };


    /// PKEY_AppUserModel_ID {9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3}, 5 (propkey.h).
    const PKEY_APPUSERMODEL_ID: PROPERTYKEY = PROPERTYKEY {
        fmtid: GUID::from_u128(0x9F4C2855_9F79_4B39_A8D0_E1D42DE1D5F3),
        pid: 5,
    };

    struct Target {
        label: &'static str,
        family: &'static str,
        name_hints: &'static [&'static str],
    }

    const TARGETS: &[Target] = &[
        Target { label: "Calculator", family: "microsoft.windowscalculator_8wekyb3d8bbwe", name_hints: &["calculator"] },
        Target { label: "Settings", family: "windows.immersivecontrolpanel_cw5n1h2txyewy", name_hints: &["settings"] },
        Target { label: "Windows Terminal", family: "microsoft.windowsterminal_8wekyb3d8bbwe", name_hints: &["terminal"] },
        Target { label: "Photos", family: "microsoft.windows.photos_8wekyb3d8bbwe", name_hints: &["photos"] },
    ];

    struct Item {
        name: String,
        aumid: Option<String>,
        parsing: Option<String>,
        packaged: bool,
        icon: Option<(i32, i32, u16)>, // width, height, bits per pixel
        icon_err: Option<String>,
    }

    struct Guard;
    impl Drop for Guard {
        fn drop(&mut self) {
            unsafe { CoUninitialize() };
        }
    }

    fn take_pwstr(p: PWSTR) -> Option<String> {
        if p.is_null() {
            return None;
        }
        let s = unsafe { p.to_string().ok() };
        unsafe { CoTaskMemFree(Some(p.0 as *const _)) };
        s
    }

    fn enumerate(with_icons: bool) -> windows::core::Result<Vec<Item>> {
        unsafe {
            let folder: IShellItem = SHGetKnownFolderItem(&FOLDERID_AppsFolder, KF_FLAG_DEFAULT, None)?;
            let en: IEnumShellItems = folder.BindToHandler(None, &BHID_EnumItems)?;
            let mut out = Vec::new();
            loop {
                let mut buf: [Option<IShellItem>; 1] = [None];
                let mut fetched = 0u32;
                let hr = en.Next(&mut buf, Some(&mut fetched));
                if hr.is_err() || fetched == 0 {
                    break;
                }
                let Some(item) = buf[0].take() else { break };
                let name = item.GetDisplayName(SIGDN_NORMALDISPLAY).ok().and_then(take_pwstr).unwrap_or_default();
                let parsing = item.GetDisplayName(SIGDN_PARENTRELATIVEPARSING).ok().and_then(take_pwstr);
                let aumid = item
                    .cast::<IShellItem2>()
                    .ok()
                    .and_then(|i2| i2.GetString(&PKEY_APPUSERMODEL_ID).ok())
                    .and_then(take_pwstr);
                let packaged = aumid.as_deref().map(is_packaged_aumid).unwrap_or(false);
                let (mut icon, mut icon_err) = (None, None);
                if with_icons {
                    match item.cast::<IShellItemImageFactory>().and_then(|f| f.GetImage(SIZE { cx: 32, cy: 32 }, SIIGBF_ICONONLY)) {
                        Ok(hbmp) => {
                            let mut bm = BITMAP::default();
                            let obj = HGDIOBJ(hbmp.0);
                            let n = GetObjectW(obj, std::mem::size_of::<BITMAP>() as i32, Some(&mut bm as *mut _ as *mut _));
                            if n > 0 {
                                icon = Some((bm.bmWidth, bm.bmHeight, bm.bmBitsPixel));
                            } else {
                                icon_err = Some("GetObjectW returned 0".into());
                            }
                            let _ = DeleteObject(obj);
                        }
                        Err(e) => icon_err = Some(format!("{:#010x}", e.code().0)),
                    }
                }
                out.push(Item { name, aumid, parsing, packaged, icon, icon_err });
            }
            Ok(out)
        }
    }

    fn reg_sz(name: &str) -> Option<String> {
        let mut buf = [0u16; 256];
        let mut size = (buf.len() * 2) as u32;
        let r = unsafe {
            RegGetValueW(
                HKEY_LOCAL_MACHINE,
                &HSTRING::from(r"SOFTWARE\Microsoft\Windows NT\CurrentVersion"),
                &HSTRING::from(name),
                RRF_RT_REG_SZ,
                None,
                Some(buf.as_mut_ptr() as *mut _),
                Some(&mut size),
            )
        };
        if r.is_err() {
            return None;
        }
        let len = (size as usize / 2).saturating_sub(1);
        Some(String::from_utf16_lossy(&buf[..len]))
    }

    fn reg_dword(name: &str) -> Option<u32> {
        let mut v = 0u32;
        let mut size = 4u32;
        let r = unsafe {
            RegGetValueW(
                HKEY_LOCAL_MACHINE,
                &HSTRING::from(r"SOFTWARE\Microsoft\Windows NT\CurrentVersion"),
                &HSTRING::from(name),
                RRF_RT_REG_DWORD,
                None,
                Some(&mut v as *mut _ as *mut _),
                Some(&mut size),
            )
        };
        r.is_ok().then_some(v)
    }

    fn is_elevated() -> Option<bool> {
        unsafe {
            let mut tok = HANDLE::default();
            OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut tok).ok()?;
            let mut el = TOKEN_ELEVATION::default();
            let mut ret = 0u32;
            let r = GetTokenInformation(
                tok,
                TokenElevation,
                Some(&mut el as *mut _ as *mut _),
                std::mem::size_of::<TOKEN_ELEVATION>() as u32,
                &mut ret,
            );
            let _ = CloseHandle(tok);
            r.ok()?;
            Some(el.TokenIsElevated != 0)
        }
    }

    /// Alternative API for comparison: WinRT PackageManager for the current user.
    fn package_manager_scan() -> Result<(usize, usize, f64, Vec<(String, String)>), String> {
        let t = Instant::now();
        let pm = PackageManager::new().map_err(|e| format!("{:#010x}", e.code().0))?;
        let pkgs = pm
            .FindPackagesByUserSecurityId(&HSTRING::new())
            .map_err(|e| format!("{:#010x}", e.code().0))?;
        let (mut n_pkgs, mut entries) = (0usize, Vec::new());
        for p in pkgs {
            n_pkgs += 1;
            if let Ok(list) = p.GetAppListEntries() {
                for e in list {
                    let id = e.AppUserModelId().map(|h| h.to_string()).unwrap_or_default();
                    let name = e
                        .DisplayInfo()
                        .and_then(|d| d.DisplayName())
                        .map(|h| h.to_string())
                        .unwrap_or_default();
                    entries.push((id, name));
                }
            }
        }
        let ms = t.elapsed().as_secs_f64() * 1000.0;
        Ok((n_pkgs, entries.len(), ms, entries))
    }

    fn activate(aumid: &str) -> Result<(u32, f64), String> {
        unsafe {
            let mgr: IApplicationActivationManager =
                CoCreateInstance(&ApplicationActivationManager, None, CLSCTX_LOCAL_SERVER)
                    .map_err(|e| format!("CoCreateInstance {:#010x}", e.code().0))?;
            let t = Instant::now();
            let pid = mgr
                .ActivateApplication(&HSTRING::from(aumid), PCWSTR::null(), AO_NONE)
                .map_err(|e| format!("{:#010x} {}", e.code().0, e.message()))?;
            Ok((pid, t.elapsed().as_secs_f64() * 1000.0))
        }
    }

    pub fn run() -> windows::core::Result<()> {
        let args: Vec<String> = std::env::args().collect();
        let do_launch = args.iter().any(|a| a == "--launch");
        let iterations: usize = args
            .iter()
            .position(|a| a == "--iterations")
            .and_then(|i| args.get(i + 1))
            .and_then(|v| v.parse().ok())
            .unwrap_or(5)
            .clamp(1, 50);

        unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED).ok()? };
        let _g = Guard;

        // --- Environment ---
        let build = reg_sz("CurrentBuild").unwrap_or_default();
        let env = format!(
            "{{\"productName\":{},\"displayVersion\":{},\"currentBuild\":{},\"ubr\":{},\"editionId\":{},\"elevated\":{},\"arch\":{}}}",
            json_str(&reg_sz("ProductName").unwrap_or_default()),
            json_str(&reg_sz("DisplayVersion").unwrap_or_default()),
            json_str(&build),
            reg_dword("UBR").map(|v| v.to_string()).unwrap_or("null".into()),
            json_str(&reg_sz("EditionID").unwrap_or_default()),
            is_elevated().map(|b| b.to_string()).unwrap_or("null".into()),
            json_str(std::env::consts::ARCH),
        );
        println!("Environment: {env}");
        println!("(Registry ProductName says \"Windows 10\" on Windows 11; build >= 22000 means Windows 11.)");

        // --- Timed enumeration without icons ---
        let mut times = Vec::new();
        let mut last = Vec::new();
        for _ in 0..iterations {
            let t = Instant::now();
            last = enumerate(false)?;
            times.push(t.elapsed().as_secs_f64() * 1000.0);
        }
        let first_ms = times[0];
        let warm_median = median_ms(times[1.min(times.len() - 1)..].to_vec());

        // --- Enumeration with icons ---
        let t = Instant::now();
        let items = enumerate(true)?;
        let icon_run_ms = t.elapsed().as_secs_f64() * 1000.0;

        let total = items.len();
        let packaged = items.iter().filter(|i| i.packaged).count();
        let no_aumid = items.iter().filter(|i| i.aumid.is_none()).count();
        let icons_ok = items.iter().filter(|i| i.icon.is_some()).count();
        let mut seen = std::collections::HashSet::new();
        let dup_aumids = items
            .iter()
            .filter_map(|i| i.aumid.as_ref().map(|a| a.to_ascii_lowercase()))
            .filter(|a| !seen.insert(a.clone()))
            .count();
        println!(
            "AppsFolder: {total} items ({packaged} packaged, {no_aumid} without AUMID, {dup_aumids} duplicate AUMIDs), icons {icons_ok}/{total}"
        );
        println!(
            "Timing: first run {first_ms:.1} ms, warm median {warm_median:.1} ms over {} runs, with icons {icon_run_ms:.1} ms",
            iterations
        );
        let _ = last;

        // --- Alternative API ---
        let pm = package_manager_scan();
        let pm_json = match &pm {
            Ok((p, e, ms, _)) => {
                println!("PackageManager: {p} packages, {e} app-list entries, {ms:.1} ms");
                format!("{{\"ok\":true,\"packages\":{p},\"appListEntries\":{e},\"ms\":{ms:.1}}}")
            }
            Err(err) => {
                println!("PackageManager failed: {err}");
                format!("{{\"ok\":false,\"error\":{}}}", json_str(err))
            }
        };

        // --- Targets ---
        let mut targets_json = Vec::new();
        for tgt in TARGETS {
            let by_family = items.iter().find(|i| i.aumid.as_deref().and_then(family_of).as_deref() == Some(tgt.family));
            let by_name = items.iter().find(|i| {
                let n = i.name.to_lowercase();
                tgt.name_hints.iter().any(|h| n == *h || n.starts_with(h))
            });
            let hit = by_family.or(by_name);
            let in_pm = pm.as_ref().ok().map(|(_, _, _, e)| {
                e.iter().any(|(id, _)| family_of(id).as_deref() == Some(tgt.family))
            });
            let mut launch_json = "null".to_string();
            if do_launch {
                if let Some(a) = hit.and_then(|i| i.aumid.clone()).filter(|a| is_packaged_aumid(a)) {
                    let r = activate(&a);
                    println!("Launch {:<16} {}", tgt.label, match &r { Ok((pid, ms)) => format!("OK pid={pid} ({ms:.0} ms)"), Err(e) => format!("FAILED {e}") });
                    launch_json = match r {
                        Ok((pid, ms)) => format!("{{\"ok\":true,\"pid\":{pid},\"ms\":{ms:.1}}}"),
                        Err(e) => format!("{{\"ok\":false,\"error\":{}}}", json_str(&e)),
                    };
                    std::thread::sleep(std::time::Duration::from_millis(1500));
                } else {
                    println!("Launch {:<16} SKIPPED (no packaged AUMID discovered)", tgt.label);
                    launch_json = "{\"ok\":false,\"error\":\"not discovered\"}".into();
                }
            }
            println!(
                "Target {:<16} found={} aumid={:?} name={:?} icon={:?} inPackageManager={:?}",
                tgt.label,
                hit.is_some(),
                hit.and_then(|i| i.aumid.clone()),
                hit.map(|i| i.name.clone()),
                hit.and_then(|i| i.icon),
                in_pm
            );
            targets_json.push(format!(
                "{{\"label\":{},\"found\":{},\"matchedBy\":{},\"name\":{},\"aumid\":{},\"icon\":{},\"iconError\":{},\"inPackageManager\":{},\"launch\":{}}}",
                json_str(tgt.label),
                hit.is_some(),
                json_str(if by_family.is_some() { "family" } else if by_name.is_some() { "name" } else { "none" }),
                hit.map(|i| json_str(&i.name)).unwrap_or("null".into()),
                hit.and_then(|i| i.aumid.as_deref()).map(json_str).unwrap_or("null".into()),
                hit.and_then(|i| i.icon).map(|(w, h, b)| format!("{{\"w\":{w},\"h\":{h},\"bpp\":{b}}}")).unwrap_or("null".into()),
                hit.and_then(|i| i.icon_err.as_deref()).map(json_str).unwrap_or("null".into()),
                in_pm.map(|b| b.to_string()).unwrap_or("null".into()),
                launch_json
            ));
        }

        // --- Failure cases ---
        let mut failures = Vec::new();
        if do_launch {
            // Well-formed but not installed.
            let r = activate("DeskPilot.NotInstalled_0000000000000!App");
            println!("Invalid AUMID activation -> {:?}", r.as_ref().map(|x| x.0));
            failures.push(format!(
                "{{\"case\":\"well-formed, not installed\",\"result\":{}}}",
                match r { Ok((pid, _)) => format!("{{\"ok\":true,\"pid\":{pid}}}"), Err(e) => format!("{{\"ok\":false,\"error\":{}}}", json_str(&e)) }
            ));
        }
        failures.push(format!(
            "{{\"case\":\"malformed rejected before COM\",\"result\":{}}}",
            !is_packaged_aumid("calc.exe; whoami")
        ));

        // --- Reports ---
        let mut tsv = String::from("name\taumid\tparsingName\tpackaged\ticon\ticonError\n");
        for i in &items {
            let _ = writeln!(
                tsv,
                "{}\t{}\t{}\t{}\t{}\t{}",
                i.name,
                i.aumid.as_deref().unwrap_or(""),
                i.parsing.as_deref().unwrap_or(""),
                i.packaged,
                i.icon.map(|(w, h, b)| format!("{w}x{h}@{b}")).unwrap_or_default(),
                i.icon_err.as_deref().unwrap_or("")
            );
        }
        let report = format!(
            "{{\"spike\":\"T3 packaged-app discovery\",\"environment\":{env},\"appsFolder\":{{\"items\":{total},\"packaged\":{packaged},\"withoutAumid\":{no_aumid},\"duplicateAumids\":{dup_aumids},\"iconsResolved\":{icons_ok},\"firstRunMs\":{first_ms:.1},\"warmMedianMs\":{warm_median:.1},\"iterations\":{iterations},\"withIconsMs\":{icon_run_ms:.1},\"allRunsMs\":[{}]}},\"packageManager\":{pm_json},\"targets\":[{}],\"failureCases\":[{}],\"launchesPerformed\":{do_launch}}}",
            times.iter().map(|t| format!("{t:.1}")).collect::<Vec<_>>().join(","),
            targets_json.join(","),
            failures.join(",")
        );
        std::fs::write("spike-report.json", report).ok();
        std::fs::write("spike-apps.tsv", tsv).ok();
        println!("Wrote spike-report.json and spike-apps.tsv (the TSV contains your installed app names — review before sharing).");
        Ok(())
    }
}
