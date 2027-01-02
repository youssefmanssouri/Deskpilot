//! How much the programs of each app work, from two looks at all processes. Used for the battery
//! ranking and to see whether an app is busy. No Windows dependencies.

use std::collections::{HashMap, HashSet};

/// An app that moves more than this is downloading, copying or streaming. Chat and music apps that
/// do nothing stay around 10 KB a second.
const BUSY_BYTES_PER_SECOND: u64 = 50 * 1024;
/// Share of one processor core, in percent, that means work.
const BUSY_CPU_PERCENT: u64 = 10;
/// Processor time is counted in steps of 100 nanoseconds.
pub const TICKS_PER_SECOND: u64 = 10_000_000;

/// Never closed: closing them ends work that can't be seen from outside, or the desktop itself.
const NEVER_CLOSED: &[&str] = &[
    "anydesk.exe",
    "applicationframehost.exe",
    "deskpilot.exe",
    "docker desktop.exe",
    "explorer.exe",
    "mmc.exe",
    "msiexec.exe",
    "mstsc.exe",
    "obs64.exe",
    "parsecd.exe",
    "systemsettings.exe",
    "taskmgr.exe",
    "teamviewer.exe",
    "virtualbox.exe",
    "virtualboxvm.exe",
    "vmconnect.exe",
    "vmplayer.exe",
    "vmware.exe",
    "xampp-control.exe",
];

/// An app that started one of these may be running something for the user, such as a server.
const RUNNERS: &[&str] = &[
    "bash.exe",
    "cmd.exe",
    "httpd.exe",
    "java.exe",
    "mysqld.exe",
    "nginx.exe",
    "node.exe",
    "openconsole.exe",
    "php.exe",
    "postgres.exe",
    "powershell.exe",
    "pwsh.exe",
    "python.exe",
    "ssh.exe",
    "windowsterminal.exe",
    "wsl.exe",
];

/// One process at one moment.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProcessWork {
    pub process_id: u32,
    pub parent_id: u32,
    /// File name in lower case.
    pub name: String,
    /// What Windows tells, unless it refuses.
    pub counters: Option<Counters>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Counters {
    pub started: u64,
    /// Processor time so far, in 100 nanoseconds.
    pub cpu: u64,
    /// Everything read, written and sent so far.
    pub bytes: u64,
}

/// What one process did between two looks.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Work {
    pub cpu: u64,
    pub bytes: u64,
}

/// The work of every process since the look before. Those without an answer are left out.
pub fn work_between(before: &[ProcessWork], now: &[ProcessWork]) -> HashMap<u32, Work> {
    let old: HashMap<u32, Counters> = before
        .iter()
        .filter_map(|p| Some((p.process_id, p.counters?)))
        .collect();
    now.iter()
        .filter_map(|p| {
            let new = p.counters?;
            // Another start time means another process with the same number, or a new one.
            let base = old
                .get(&p.process_id)
                .filter(|o| o.started == new.started)
                .copied()
                .unwrap_or(Counters {
                    started: new.started,
                    cpu: 0,
                    bytes: 0,
                });
            let work = Work {
                cpu: new.cpu.saturating_sub(base.cpu),
                bytes: new.bytes.saturating_sub(base.bytes),
            };
            Some((p.process_id, work))
        })
        .collect()
}

/// `roots` and everything they started.
pub fn family(roots: &[u32], all: &[ProcessWork]) -> HashSet<u32> {
    let by_id: HashMap<u32, &ProcessWork> = all.iter().map(|p| (p.process_id, p)).collect();
    let mut found: HashSet<u32> = roots.iter().copied().collect();
    loop {
        let size = found.len();
        for process in all {
            let is_child = found.contains(&process.parent_id)
                && by_id.get(&process.parent_id).is_some_and(|parent| {
                    // A number can be used again, so a parent must be older than its child.
                    match (parent.counters, process.counters) {
                        (Some(parent), Some(child)) => parent.started <= child.started,
                        _ => true,
                    }
                });
            if is_child {
                found.insert(process.process_id);
            }
        }
        if found.len() == size {
            return found;
        }
    }
}

/// True when an app must stay open: it works, makes or records sound, or it is not clear.
/// `sound` is `None` when Windows didn't say who uses the sound.
pub fn is_busy(
    roots: &[u32],
    all: &[ProcessWork],
    work: &HashMap<u32, Work>,
    seconds: u64,
    sound: Option<&HashSet<u32>>,
) -> bool {
    let Some(sound) = sound else { return true };
    let family = family(roots, all);
    let mut sum = Work::default();
    for process in all.iter().filter(|p| family.contains(&p.process_id)) {
        let name = process.name.as_str();
        if process.counters.is_none()
            || NEVER_CLOSED.contains(&name)
            || RUNNERS.contains(&name)
            || sound.contains(&process.process_id)
        {
            return true;
        }
        let own = work.get(&process.process_id).copied().unwrap_or_default();
        sum.cpu += own.cpu;
        sum.bytes += own.bytes;
    }
    let seconds = seconds.max(1);
    sum.bytes / seconds >= BUSY_BYTES_PER_SECOND
        || sum.cpu * 100 / (seconds * TICKS_PER_SECOND) >= BUSY_CPU_PERCENT
}

#[cfg(test)]
mod tests {
    use super::*;

    fn process(process_id: u32, parent_id: u32, name: &str, cpu: u64, bytes: u64) -> ProcessWork {
        ProcessWork {
            process_id,
            parent_id,
            name: name.to_string(),
            counters: Some(Counters {
                started: u64::from(process_id),
                cpu,
                bytes,
            }),
        }
    }

    fn busy(before: &[ProcessWork], now: &[ProcessWork]) -> bool {
        let work = work_between(before, now);
        is_busy(&[10], now, &work, 60, Some(&HashSet::new()))
    }

    #[test]
    fn a_download_or_hard_work_is_busy_and_waiting_is_not() {
        let before = [process(10, 1, "game.exe", 0, 0)];
        let after = |cpu, bytes| [process(10, 1, "game.exe", cpu, bytes)];
        assert!(!busy(&before, &after(TICKS_PER_SECOND, 600 * 1024)));
        assert!(busy(&before, &after(0, 60 * 60 * 1024)));
        assert!(busy(&before, &after(7 * TICKS_PER_SECOND, 0)));
    }

    #[test]
    fn what_an_app_started_counts_too() {
        let before = [
            process(10, 1, "store.exe", 0, 0),
            process(11, 10, "helper.exe", 0, 0),
            process(12, 11, "download.exe", 0, 0),
        ];
        let mut now = before.clone();
        assert!(!busy(&before, &now));
        now[2] = process(12, 11, "download.exe", 0, 90 * 1024 * 1024);
        assert!(busy(&before, &now));
        // Older than its "parent", so it is not really its child.
        let mut stranger = process(12, 11, "download.exe", 0, 90 * 1024 * 1024);
        stranger.counters.as_mut().unwrap().started = 5;
        now[2] = stranger;
        assert!(!busy(&before, &now));
    }

    #[test]
    fn stays_open_when_it_is_not_clear() {
        let app = [process(10, 1, "app.exe", 0, 0)];
        let none = HashMap::new();
        assert!(is_busy(&[10], &app, &none, 60, None));
        assert!(is_busy(&[10], &app, &none, 60, Some(&HashSet::from([10]))));
        assert!(!is_busy(&[10], &app, &none, 60, Some(&HashSet::from([9]))));

        let mut hidden = app.clone();
        hidden[0].counters = None;
        assert!(busy(&app, &hidden));
        let with_server = [app[0].clone(), process(11, 10, "node.exe", 0, 0)];
        assert!(busy(&app, &with_server));
        assert!(busy(&[], &[process(10, 1, "explorer.exe", 0, 0)]));
    }

    #[test]
    fn a_number_that_is_used_again_starts_at_zero() {
        let before = [process(10, 1, "old.exe", 900, 900)];
        let mut now = process(10, 1, "new.exe", 50, 60);
        now.counters.as_mut().unwrap().started = 99;
        let work = work_between(&before, &[now]);
        assert_eq!(work[&10], Work { cpu: 50, bytes: 60 });
    }
}
