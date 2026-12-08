//! A PID alone does not identify the process a saved record once launched.

use std::io;

#[cfg(any(target_os = "linux", test))]
fn linux_start(stat: &str) -> io::Result<u64> {
    stat.rsplit_once(") ")
        .and_then(|(_, fields)| fields.split_whitespace().nth(19))
        .and_then(|start| start.parse().ok())
        .ok_or_else(|| io::Error::other("the process start time does not read"))
}

#[cfg(target_os = "linux")]
pub(super) fn identity(pid: u32) -> io::Result<String> {
    let boot = std::fs::read_to_string("/proc/sys/kernel/random/boot_id")?;
    let stat = std::fs::read_to_string(format!("/proc/{pid}/stat"))?;
    Ok(format!("linux:{}:{}", boot.trim(), linux_start(&stat)?))
}

#[cfg(target_os = "macos")]
pub(super) fn identity(pid: u32) -> io::Result<String> {
    let pid = libc::pid_t::try_from(pid).map_err(io::Error::other)?;
    let mut info: libc::proc_bsdinfo = unsafe { std::mem::zeroed() };
    let length = std::mem::size_of_val(&info);
    let read = unsafe {
        libc::proc_pidinfo(
            pid,
            libc::PROC_PIDTBSDINFO,
            0,
            (&mut info as *mut libc::proc_bsdinfo).cast(),
            length as libc::c_int,
        )
    };
    if read != length as libc::c_int {
        return Err(io::Error::other("the process identity could not be read"));
    }
    let mut boot: libc::timeval = unsafe { std::mem::zeroed() };
    let mut length = std::mem::size_of_val(&boot);
    if unsafe {
        libc::sysctlbyname(
            c"kern.boottime".as_ptr(),
            (&mut boot as *mut libc::timeval).cast(),
            &mut length,
            std::ptr::null_mut(),
            0,
        )
    } != 0
        || length != std::mem::size_of_val(&boot)
    {
        return Err(io::Error::other("the machine boot time could not be read"));
    }
    Ok(format!(
        "macos:{}:{}:{}:{}",
        boot.tv_sec, boot.tv_usec, info.pbi_start_tvsec, info.pbi_start_tvusec
    ))
}

#[cfg(not(any(target_os = "macos", target_os = "linux")))]
pub(super) fn identity(_pid: u32) -> io::Result<String> {
    Err(io::Error::new(
        io::ErrorKind::Unsupported,
        "process identity is unavailable",
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn linux_process_names_do_not_shift_the_kernel_start_time_field() {
        let stat = "123 (a tricky ) name) S 1 123 123 0 -1 0 0 0 0 0 0 0 0 0 20 0 1 0 4567 0 0";
        assert_eq!(linux_start(stat).unwrap(), 4567);
        assert!(linux_start("123 incomplete").is_err());
        assert!(linux_start("123 (name) S 1").is_err());
    }

    #[test]
    fn a_current_process_can_be_identified_repeatably_without_starting_another() {
        let pid = std::process::id();
        let first = identity(pid).unwrap();
        assert!(!first.is_empty());
        assert_eq!(identity(pid).unwrap(), first);
    }
}
