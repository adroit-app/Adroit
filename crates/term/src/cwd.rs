//! Where a terminal's program says it is, as a folder of this machine.

use std::path::Path;

/// The folder `reported` names, told by a shell as `file://host/path` (OSC 7),
/// or nothing when that is not a folder here, as on a machine it logged in to.
pub(crate) fn folder(reported: &str) -> Option<String> {
    folder_on(reported, &host_name())
}

fn folder_on(reported: &str, here: &str) -> Option<String> {
    let path = if reported.starts_with('/') {
        reported.to_owned()
    } else {
        let (scheme, rest) = reported.split_once("://")?;
        if !scheme.eq_ignore_ascii_case("file") {
            return None;
        }
        let (host, path) = rest.split_at(rest.find('/')?);
        if !is_here(host, here) {
            return None;
        }
        decoded(path)?
    };
    Path::new(&path).is_absolute().then_some(path)
}

/// Whether `host` is this machine, named `here`. Only a domain that names no
/// other network may differ: macOS goes between those as it changes networks,
/// while a shell goes on reporting the name it started with.
fn is_here(host: &str, here: &str) -> bool {
    let (host, here) = (host.to_lowercase(), here.to_lowercase());
    let bare = |name: &str| {
        let (label, domain) = name.split_once('.').unwrap_or((name, ""));
        matches!(domain, "" | "local" | "localdomain").then(|| label.to_owned())
    };
    matches!(host.as_str(), "" | "localhost")
        || host == here
        || bare(&host).is_some_and(|label| bare(&here) == Some(label))
}

/// `path` with its `%XX` read; a `%` that begins none stands for itself, as
/// some shells write the path unescaped.
fn decoded(path: &str) -> Option<String> {
    let bytes = path.as_bytes();
    let mut read = Vec::with_capacity(bytes.len());
    let mut at = 0;
    while let Some(&byte) = bytes.get(at) {
        let digit = |offset: usize| {
            bytes
                .get(at + offset)
                .and_then(|b| char::from(*b).to_digit(16))
        };
        if byte == b'%'
            && let (Some(high), Some(low)) = (digit(1), digit(2))
        {
            read.push((high * 16 + low) as u8);
            at += 3;
        } else {
            read.push(byte);
            at += 1;
        }
    }
    String::from_utf8(read).ok().filter(|p| !p.contains('\0'))
}

fn host_name() -> String {
    let mut name = [0u8; 256];
    // SAFETY: the buffer is as long as the length given.
    let done = unsafe { libc::gethostname(name.as_mut_ptr().cast(), name.len()) } == 0;
    let end = name.iter().position(|b| *b == 0).unwrap_or(name.len());
    if done {
        String::from_utf8_lossy(&name[..end]).into_owned()
    } else {
        String::new()
    }
}

#[cfg(test)]
mod tests {
    use super::folder_on;

    #[test]
    fn a_shell_s_url_is_read_as_the_folder_it_names() {
        for (reported, folder) in [
            ("file:///work/app", "/work/app"),
            ("file://localhost/work/app", "/work/app"),
            ("file://studio.localdomain/work/app", "/work/app"),
            ("file://Studio/work/app", "/work/app"),
            ("file://studio/work/my%20app", "/work/my app"),
            ("file://studio/work/%E4%BD%9C%E6%A5%AD", "/work/作業"),
            ("file://studio/work/100%", "/work/100%"),
            ("/work/app", "/work/app"),
        ] {
            assert_eq!(
                folder_on(reported, "studio.local").as_deref(),
                Some(folder),
                "{reported}"
            );
        }
    }

    #[test]
    fn what_names_no_folder_here_is_none() {
        for reported in [
            "file://elsewhere/work/app",
            "file://studio.production.example/work/app",
            "https://studio/work/app",
            "file://studio",
            "work/app",
            "",
            "file:///work/%FF",
        ] {
            assert_eq!(folder_on(reported, "studio.local"), None, "{reported:?}");
        }
    }
}
