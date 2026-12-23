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
    let mut services = members
        .iter()
        .filter_map(|id| s.process(*id))
        .collect::<Vec<_>>();
    services.sort_by_key(|p| (p.pid() != root, p.start_time(), p.pid()));
    let nodes:Vec<_>=services.into_iter().take(48).map(|p|json!({
        "pid":p.pid().as_u32(),"parent":p.parent().filter(|id|members.contains(id)).map(Pid::as_u32),
        "name":p.name().to_string_lossy().chars().take(64).collect::<String>(),
        "residentBytes":p.memory(),"cpuMillis":p.accumulated_cpu_time()
    })).collect();
    Ok(json!({"nodes":nodes,"processes":members.len(),"residentBytes":memory,"cpuMillis":cpu}))
}
#[cfg(unix)]
pub fn exited(pid: u32) -> std::io::Result<bool> {
    // SAFETY: siginfo_t is a C output buffer. A zero si_pid means no state
    // change under WNOHANG. WNOWAIT leaves the owned child waitable.
    unsafe {
        let mut info: libc::siginfo_t = std::mem::zeroed();
        if libc::waitid(
            libc::P_PID,
            pid as libc::id_t,
            &mut info,
            libc::WEXITED | libc::WNOHANG | libc::WNOWAIT,
        ) < 0
        {
            return Err(std::io::Error::last_os_error());
        }
        Ok(info.si_pid() == pid as libc::pid_t)
    }
}

#[cfg(unix)]
pub fn terminate_session(pid: libc::pid_t) {
    // Also cover background jobs in separate process groups. Verify the session
    // immediately before signalling and only while our initial child is unreaped.
    // SAFETY: the caller owns the unreaped leader. Prevent respawns before
    // scanning for jobs in its session. Its PID stays pinned until wait().
    unsafe {
        libc::kill(pid, libc::SIGKILL);
    }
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
    let s = snapshot();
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
