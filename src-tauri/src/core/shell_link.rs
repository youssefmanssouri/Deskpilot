//! Reads the launch details of a Windows shortcut (`.lnk`, MS-SHLLINK) that sit next to its
//! target path: command-line arguments, working directory and an environment-variable target.
//!
//! Pure byte parsing with checked bounds: no COM, no file access, nothing is executed. It has
//! no Windows dependencies, so it is unit-tested on any platform.

/// Expected CLSID for Windows Shell Links: 00021401-0000-0000-C000-000000000046
pub const SHELL_LINK_CLSID: [u8; 16] = [
    0x01, 0x14, 0x02, 0x00, 0x00, 0x00, 0x00, 0x00, 0xC0, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x46,
];

const HEADER_SIZE: usize = 76;
const HAS_LINK_TARGET_ID_LIST: u32 = 0x01;
const HAS_LINK_INFO: u32 = 0x02;
const HAS_NAME: u32 = 0x04;
const HAS_RELATIVE_PATH: u32 = 0x08;
const HAS_WORKING_DIR: u32 = 0x10;
const HAS_ARGUMENTS: u32 = 0x20;
const HAS_ICON_LOCATION: u32 = 0x40;
const IS_UNICODE: u32 = 0x80;

/// `EnvironmentVariableDataBlock`: 8-byte header, 260 ANSI bytes, 260 UTF-16 units.
const ENV_BLOCK_SIGNATURE: u32 = 0xA000_0001;
const ENV_BLOCK_SIZE: usize = 0x314;
const ENV_BLOCK_UNICODE_OFFSET: usize = 8 + 260;

/// Longest accepted argument string, in characters (the limit of a `cmd.exe` command line).
pub const MAX_ARGUMENT_CHARS: usize = 8191;

/// Launch details stored in a shortcut. Values are raw: environment variables are unexpanded.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ShellLinkDetails {
    pub arguments: Option<String>,
    pub working_directory: Option<String>,
    /// Target written with environment variables, e.g. `%windir%\System32\cmd.exe`.
    pub environment_target: Option<String>,
}

/// Parses the launch details of a shortcut.
///
/// Returns `None` when the file is malformed or its arguments cannot be used exactly as
/// written. Callers must then not launch the target: running it without its arguments would
/// start something other than what the shortcut describes.
pub fn parse_shell_link_details(buffer: &[u8]) -> Option<ShellLinkDetails> {
    if read_u32(buffer, 0)? as usize != HEADER_SIZE || buffer.get(4..20)? != SHELL_LINK_CLSID {
        return None;
    }
    let flags = read_u32(buffer, 20)?;
    let mut offset = HEADER_SIZE;

    if flags & HAS_LINK_TARGET_ID_LIST != 0 {
        offset = offset
            .checked_add(2)?
            .checked_add(read_u16(buffer, offset)? as usize)?;
    }
    if flags & HAS_LINK_INFO != 0 {
        let size = read_u32(buffer, offset)? as usize;
        if size < 4 {
            return None;
        }
        offset = offset.checked_add(size)?;
    }

    // StringData: optional fields in this fixed order.
    let unicode = flags & IS_UNICODE != 0;
    let mut details = ShellLinkDetails::default();
    for flag in [
        HAS_NAME,
        HAS_RELATIVE_PATH,
        HAS_WORKING_DIR,
        HAS_ARGUMENTS,
        HAS_ICON_LOCATION,
    ] {
        if flags & flag == 0 {
            continue;
        }
        let units = read_u16(buffer, offset)? as usize;
        let start = offset.checked_add(2)?;
        let end = start.checked_add(if unicode { units * 2 } else { units })?;
        let raw = buffer.get(start..end)?;
        offset = end;
        match flag {
            // An unreadable working directory is not fatal: the launcher has a safe default.
            HAS_WORKING_DIR => {
                details.working_directory = decode(raw, unicode).and_then(non_empty);
            }
            HAS_ARGUMENTS => {
                let text = decode(raw, unicode)?;
                if text.chars().count() > MAX_ARGUMENT_CHARS
                    || text.chars().any(|c| c.is_control() && c != '\t')
                {
                    return None;
                }
                details.arguments = non_empty(text);
            }
            _ => {}
        }
    }

    details.environment_target = find_environment_target(buffer, offset);
    Some(details)
}

/// Expands `%NAME%` references using `lookup`. Returns `None` if a variable is unknown, so a
/// half-expanded path is never used.
pub fn expand_environment(raw: &str, lookup: impl Fn(&str) -> Option<String>) -> Option<String> {
    let mut out = String::with_capacity(raw.len());
    let mut rest = raw;
    while let Some(start) = rest.find('%') {
        out.push_str(&rest[..start]);
        let after = &rest[start + 1..];
        let end = after.find('%')?;
        out.push_str(&lookup(&after[..end])?);
        rest = &after[end + 1..];
    }
    out.push_str(rest);
    Some(out)
}

/// Walks the ExtraData blocks after StringData looking for the environment-variable target.
fn find_environment_target(buffer: &[u8], mut offset: usize) -> Option<String> {
    loop {
        let size = read_u32(buffer, offset)? as usize;
        if size < 8 {
            return None; // Terminal block.
        }
        if size == ENV_BLOCK_SIZE && read_u32(buffer, offset + 4)? == ENV_BLOCK_SIGNATURE {
            let block = buffer.get(offset..offset.checked_add(size)?)?;
            let text = decode(&block[ENV_BLOCK_UNICODE_OFFSET..], true)?;
            return non_empty(text);
        }
        offset = offset.checked_add(size)?;
    }
}

/// Decodes UTF-16LE, or ASCII for old non-Unicode shortcuts (their code page is unknown, so
/// other bytes are refused instead of guessed). Stops at the first NUL.
fn decode(raw: &[u8], unicode: bool) -> Option<String> {
    if unicode {
        let units: Vec<u16> = (0..raw.len() / 2)
            .map(|i| u16::from_le_bytes([raw[2 * i], raw[2 * i + 1]]))
            .take_while(|&u| u != 0)
            .collect();
        String::from_utf16(&units).ok()
    } else {
        let bytes: Vec<u8> = raw.iter().copied().take_while(|&b| b != 0).collect();
        bytes.is_ascii().then(|| String::from_utf8(bytes).ok())?
    }
}

fn non_empty(text: String) -> Option<String> {
    let trimmed = text.trim();
    (!trimmed.is_empty()).then(|| trimmed.to_string())
}

fn read_u16(buffer: &[u8], offset: usize) -> Option<u16> {
    let bytes = buffer.get(offset..offset.checked_add(2)?)?;
    Some(u16::from_le_bytes(bytes.try_into().ok()?))
}

fn read_u32(buffer: &[u8], offset: usize) -> Option<u32> {
    let bytes = buffer.get(offset..offset.checked_add(4)?)?;
    Some(u32::from_le_bytes(bytes.try_into().ok()?))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn utf16(text: &str) -> Vec<u8> {
        text.encode_utf16().flat_map(u16::to_le_bytes).collect()
    }

    fn string_data(text: &str) -> Vec<u8> {
        let mut out = (text.encode_utf16().count() as u16).to_le_bytes().to_vec();
        out.extend(utf16(text));
        out
    }

    fn header(flags: u32) -> Vec<u8> {
        let mut buf = vec![0u8; HEADER_SIZE];
        buf[0..4].copy_from_slice(&76u32.to_le_bytes());
        buf[4..20].copy_from_slice(&SHELL_LINK_CLSID);
        buf[20..24].copy_from_slice(&flags.to_le_bytes());
        buf
    }

    fn env_block(target: &str) -> Vec<u8> {
        let mut block = vec![0u8; ENV_BLOCK_SIZE];
        block[0..4].copy_from_slice(&(ENV_BLOCK_SIZE as u32).to_le_bytes());
        block[4..8].copy_from_slice(&ENV_BLOCK_SIGNATURE.to_le_bytes());
        let wide = utf16(target);
        block[ENV_BLOCK_UNICODE_OFFSET..ENV_BLOCK_UNICODE_OFFSET + wide.len()]
            .copy_from_slice(&wide);
        block
    }

    #[test]
    fn reads_arguments_and_working_directory_after_other_sections() {
        let all = HAS_LINK_TARGET_ID_LIST
            | HAS_LINK_INFO
            | HAS_NAME
            | HAS_RELATIVE_PATH
            | HAS_WORKING_DIR
            | HAS_ARGUMENTS
            | HAS_ICON_LOCATION
            | IS_UNICODE;
        let mut buf = header(all);
        buf.extend([3, 0, 9, 9, 9]); // ID list: size 3 + 3 bytes
        buf.extend(28u32.to_le_bytes());
        buf.extend([0u8; 24]); // LinkInfo, 28 bytes in total
        for text in [
            "Developer Command Prompt",
            r"..\cmd.exe",
            r"%USERPROFILE%\source",
            r#"/k "C:\VS\VsDevCmd.bat" -é"#,
            r"C:\icon.ico",
        ] {
            buf.extend(string_data(text));
        }
        buf.extend(env_block(r"%comspec%"));
        buf.extend([0u8; 4]);

        let details = parse_shell_link_details(&buf).unwrap();
        assert_eq!(
            details.arguments.as_deref(),
            Some(r#"/k "C:\VS\VsDevCmd.bat" -é"#)
        );
        assert_eq!(
            details.working_directory.as_deref(),
            Some(r"%USERPROFILE%\source")
        );
        assert_eq!(details.environment_target.as_deref(), Some("%comspec%"));
    }

    #[test]
    fn shortcut_without_strings_has_no_details() {
        assert_eq!(
            parse_shell_link_details(&header(IS_UNICODE)),
            Some(ShellLinkDetails::default())
        );
    }

    #[test]
    fn unusable_arguments_are_refused_instead_of_dropped() {
        // Truncated: claims 50 characters but has 2.
        let mut truncated = header(HAS_ARGUMENTS | IS_UNICODE);
        truncated.extend([50, 0, b'a', 0, b'b', 0]);
        assert_eq!(parse_shell_link_details(&truncated), None);

        let mut control = header(HAS_ARGUMENTS | IS_UNICODE);
        control.extend(string_data("a\nb"));
        assert_eq!(parse_shell_link_details(&control), None);

        let mut long = header(HAS_ARGUMENTS | IS_UNICODE);
        long.extend(string_data(&"x".repeat(MAX_ARGUMENT_CHARS + 1)));
        assert_eq!(parse_shell_link_details(&long), None);

        let mut non_ascii = header(HAS_ARGUMENTS);
        non_ascii.extend([1, 0, 0xE9]);
        assert_eq!(parse_shell_link_details(&non_ascii), None);
    }

    #[test]
    fn rejects_files_that_are_not_shortcuts() {
        assert_eq!(parse_shell_link_details(&[]), None);
        assert_eq!(parse_shell_link_details(&[0u8; 200]), None);
        let mut oversized = header(HAS_LINK_INFO);
        oversized.extend(u32::MAX.to_le_bytes());
        oversized.extend([0u8; 16]);
        assert_eq!(
            parse_shell_link_details(&oversized).map(|d| d.environment_target),
            Some(None)
        );
    }

    #[test]
    fn expands_known_variables_and_refuses_unknown_ones() {
        let lookup = |name: &str| {
            name.eq_ignore_ascii_case("windir")
                .then(|| r"C:\Windows".to_string())
        };
        assert_eq!(
            expand_environment(r"%windir%\System32\cmd.exe", lookup).as_deref(),
            Some(r"C:\Windows\System32\cmd.exe")
        );
        assert_eq!(
            expand_environment(r"C:\Tools", lookup).as_deref(),
            Some(r"C:\Tools")
        );
        assert_eq!(expand_environment(r"%nope%\x.exe", lookup), None);
        assert_eq!(expand_environment(r"C:\100%\x.exe", lookup), None);
    }
}
