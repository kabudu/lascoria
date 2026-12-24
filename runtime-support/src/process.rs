//! A trusted Windows helper joins a kill-on-close job before it launches user code.
#[cfg(windows)]
pub fn workspace_helper() -> std::io::Result<bool> {
    use std::{
        mem::{size_of, zeroed},
        ptr::null,
    };
    use windows_sys::Win32::System::{JobObjects::*, Threading::GetCurrentProcess};
    let studio = std::env::args().nth(1).as_deref() == Some("--studio-job");
    if !studio && std::env::args().nth(1).as_deref() != Some("--workspace-job") {
        return Ok(false);
    }
    let command = std::env::args()
        .nth(2)
        .ok_or_else(|| std::io::Error::other("Test command missing"))?;
    // The non-inheritable handle lives for the helper lifetime. On helper termination,
    // Windows closes it and terminates every descendant before the job can outlive it.
    unsafe {
        let job = CreateJobObjectW(null(), null());
        if job.is_null() {
            return Err(std::io::Error::last_os_error());
        }
        let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = zeroed();
        info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        if SetInformationJobObject(
            job,
            JobObjectExtendedLimitInformation,
            (&info as *const JOBOBJECT_EXTENDED_LIMIT_INFORMATION).cast(),
            size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
        ) == 0
            || AssignProcessToJobObject(job, GetCurrentProcess()) == 0
        {
            let error = std::io::Error::last_os_error();
            windows_sys::Win32::Foundation::CloseHandle(job);
            return Err(error);
        }
    }
    if studio {
        // ConPTY owns stdin. Killing this helper closes its private job, including the shell.
        if command == "--node" {
            let root = dunce::canonicalize(std::env::current_dir()?)?;
            let bundled = std::env::args_os()
                .nth(3)
                .map(std::path::PathBuf::from)
                .filter(|p| p.is_absolute())
                .and_then(|p| dunce::canonicalize(p).ok());
            let candidates = std::env::split_paths(&std::env::var_os("PATH").unwrap_or_default())
                .filter(|p| p.is_absolute())
                .filter_map(|p| dunce::canonicalize(p.join("node.exe")).ok())
                .collect::<Vec<_>>();
            let node = bundled
                .into_iter()
                .chain(candidates)
                .find(|p| p.is_file() && !p.starts_with(&root))
                .ok_or_else(|| std::io::Error::other("Install Node outside the project"))?;
            let status = std::process::Command::new(node)
                .args(std::env::args_os().skip(4))
                .status()?;
            std::process::exit(status.code().unwrap_or(1));
        }
        let shell = std::path::PathBuf::from(
            std::env::var_os("SystemRoot")
                .ok_or_else(|| std::io::Error::other("Missing Windows directory"))?,
        )
        .join("System32")
        .join("cmd.exe");
        let mut cmd = std::process::Command::new(shell);
        cmd.arg("/D");
        if !command.is_empty() {
            if command.len() > 64
                || !command.as_bytes()[0].is_ascii_alphanumeric()
                || !command
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || b"-_:.".contains(&c))
            {
                return Err(std::io::Error::other("Invalid script name"));
            }
            use std::os::windows::process::CommandExt;
            let path = std::env::var_os("PATH").unwrap_or_default();
            let root = dunce::canonicalize(std::env::current_dir()?)?;
            let npm = std::env::split_paths(&path)
                .filter(|p| p.is_absolute())
                .filter_map(|p| dunce::canonicalize(p.join("npm.cmd")).ok())
                .find(|p| {
                    p.is_file()
                        && !p.starts_with(&root)
                        && !p
                            .to_string_lossy()
                            .contains(['%', '"', '!', '^', '&', '|', '<', '>'])
                })
                .ok_or_else(|| std::io::Error::other("Install npm outside the project"))?;
            cmd.env("NoDefaultCurrentDirectoryInExePath", "1");
            cmd.args(["/S", "/C"]).raw_arg(format!(
                r#"""{}" --ignore-scripts run -- {command}""#,
                npm.display()
            ));
        }
        std::process::exit(cmd.status()?.code().unwrap_or(1));
    }
    // Only the supervisor holds the write end. EOF also covers a hard supervisor crash.
    std::thread::spawn(|| {
        use std::io::Read;
        let mut byte = [0];
        let _ = std::io::stdin().read(&mut byte);
        unsafe {
            windows_sys::Win32::System::Threading::TerminateProcess(GetCurrentProcess(), 1);
        }
    });
    let shell = std::path::PathBuf::from(
        std::env::var_os("SystemRoot").unwrap_or_else(|| "C:\\Windows".into()),
    )
    .join("System32")
    .join("cmd.exe");
    use std::os::windows::process::CommandExt;
    let status = std::process::Command::new(shell)
        .args(["/D", "/S", "/C"])
        .raw_arg(format!("\"{command}\""))
        .stdin(std::process::Stdio::null())
        .status()?;
    std::process::exit(status.code().unwrap_or(1));
}
/// Own a newly started helper and its descendants. The helper must wait for its
/// input before spawning children so it cannot race assignment to this private job.
#[cfg(windows)]
pub fn attach_kill_on_close_job(
    child: &tokio::process::Child,
) -> std::io::Result<std::os::windows::io::OwnedHandle> {
    use std::{
        mem::{size_of, zeroed},
        os::windows::io::FromRawHandle,
        ptr::null,
    };
    use windows_sys::Win32::System::JobObjects::*;
    let process = child
        .raw_handle()
        .ok_or_else(|| std::io::Error::other("Helper process missing"))?;
    // The returned job handle is owned and non-inheritable. Only this child is assigned.
    unsafe {
        let job = CreateJobObjectW(null(), null());
        if job.is_null() {
            return Err(std::io::Error::last_os_error());
        }
        let owner = std::os::windows::io::OwnedHandle::from_raw_handle(job);
        let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = zeroed();
        info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        if SetInformationJobObject(
            job,
            JobObjectExtendedLimitInformation,
            (&info as *const JOBOBJECT_EXTENDED_LIMIT_INFORMATION).cast(),
            size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
        ) == 0
            || AssignProcessToJobObject(job, process) == 0
        {
            return Err(std::io::Error::last_os_error());
        }
        Ok(owner)
    }
}

#[cfg(windows)]
pub struct ProcessTree {
    handle: std::os::windows::io::OwnedHandle,
    _liveness: tokio::process::ChildStdin,
}
#[cfg(windows)]
impl ProcessTree {
    pub fn new(child: &mut tokio::process::Child) -> std::io::Result<Self> {
        use std::{os::windows::io::FromRawHandle, ptr::null_mut};
        use windows_sys::Win32::{
            Foundation::{DUPLICATE_SAME_ACCESS, DuplicateHandle},
            System::Threading::GetCurrentProcess,
        };
        let handle = child
            .raw_handle()
            .ok_or_else(|| std::io::Error::other("Test process handle missing"))?;
        unsafe {
            let mut copy = null_mut();
            if DuplicateHandle(
                GetCurrentProcess(),
                handle,
                GetCurrentProcess(),
                &mut copy,
                0,
                0,
                DUPLICATE_SAME_ACCESS,
            ) == 0
            {
                return Err(std::io::Error::last_os_error());
            }
            let handle = std::os::windows::io::OwnedHandle::from_raw_handle(copy);
            let liveness = child
                .stdin
                .take()
                .ok_or_else(|| std::io::Error::other("Test liveness pipe missing"))?;
            Ok(Self {
                handle,
                _liveness: liveness,
            })
        }
    }
}
#[cfg(windows)]
impl Drop for ProcessTree {
    fn drop(&mut self) {
        use std::os::windows::io::AsRawHandle;
        unsafe {
            windows_sys::Win32::System::Threading::TerminateProcess(self.handle.as_raw_handle(), 1);
        }
    }
}
