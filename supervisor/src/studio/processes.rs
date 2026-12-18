//! Process inspection is on demand. Never sample on every terminal poll.
use anyhow::{Context, Result};
use serde_json::{Value, json};
use std::collections::HashSet;
use sysinfo::{Pid, ProcessRefreshKind, ProcessesToUpdate, System};

fn snapshot() -> System {
    let mut s = System::new();
    s.refresh_processes_specifics(
        ProcessesToUpdate::All,
        true,
        ProcessRefreshKind::nothing()
            .with_memory()
            .with_cpu()
            .without_tasks(),
    );
    s
}
pub fn resources(pid: u32) -> Result<Value> {
    let root = Pid::from_u32(pid);
    let s = snapshot();
    let first = s.process(root).context("Process has exited")?;
    let mut members = HashSet::from([root]);
    for _ in 0..32 {
        let n = members.len();
        for (id, p) in s.processes() {
            if p.start_time() >= first.start_time()
                && p.parent().is_some_and(|ppid| members.contains(&ppid))
            {
                members.insert(*id);
            }
        }
        if members.len() == n {
            break;
        }
    }
    let (memory, cpu) =
        members
            .iter()
            .filter_map(|id| s.process(*id))
            .fold((0u64, 0u64), |(m, c), p| {
                (
                    m.saturating_add(p.memory()),
                    c.saturating_add(p.accumulated_cpu_time()),
                )
            });
    Ok(json!({"processes":members.len(),"residentBytes":memory,"cpuMillis":cpu}))
}
#[cfg(unix)]
pub fn terminate_session(pid: libc::pid_t) {
    // Also cover background jobs in separate process groups. Verify the session
    // immediately before signalling and only while our initial child is unreaped.
    let s = snapshot();
    for id in s.processes().keys() {
        let other = id.as_u32() as libc::pid_t;
        if other > 1 && other != pid {
            // SAFETY: getsid and kill accept numeric process identifiers.
            unsafe {
                if libc::getsid(other) == pid {
                    libc::kill(other, libc::SIGTERM);
                }
            }
        }
    }
    std::thread::sleep(std::time::Duration::from_millis(80));
    for id in s.processes().keys() {
        let other = id.as_u32() as libc::pid_t;
        if other > 1 && other != pid {
            // SAFETY: a reused process identifier must still belong to this session.
            unsafe {
                if libc::getsid(other) == pid {
                    libc::kill(other, libc::SIGKILL);
                }
            }
        }
    }
}
