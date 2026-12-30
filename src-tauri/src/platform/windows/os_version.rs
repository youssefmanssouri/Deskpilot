//! Windows display language.

/// True when the Windows display language is French, in any country.
pub fn windows_is_french() -> bool {
    const LANG_FRENCH: u16 = 0x0c;
    // SAFETY: takes no arguments and only reads a value Windows keeps for the current user.
    let language = unsafe { windows_sys::Win32::Globalization::GetUserDefaultUILanguage() };
    language & 0x3ff == LANG_FRENCH
}
