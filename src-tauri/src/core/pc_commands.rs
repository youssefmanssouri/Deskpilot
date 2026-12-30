//! The PC commands the quick launcher can run.
//!
//! The UI sends a command ID; only the commands in this list exist. Commands that close apps or
//! delete something run only when the user confirmed them, which is checked here and not only in
//! the UI. Labels and search words live in the UI (`src/launcher/pcCommands.ts`).

use crate::error::DomainError;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PcCommand {
    Lock,
    Sleep,
    Restart,
    ShutDown,
    SignOut,
    Mute,
    EmptyRecycleBin,
}

const COMMANDS: &[(&str, PcCommand)] = &[
    ("lock", PcCommand::Lock),
    ("sleep", PcCommand::Sleep),
    ("restart", PcCommand::Restart),
    ("shut-down", PcCommand::ShutDown),
    ("sign-out", PcCommand::SignOut),
    ("mute", PcCommand::Mute),
    ("empty-bin", PcCommand::EmptyRecycleBin),
];

impl PcCommand {
    pub fn needs_confirmation(self) -> bool {
        matches!(
            self,
            Self::Restart | Self::ShutDown | Self::SignOut | Self::EmptyRecycleBin
        )
    }
}

/// The command to run, or an error for an unknown ID or a missing confirmation.
pub fn resolve_command(id: &str, confirmed: bool) -> Result<PcCommand, DomainError> {
    let command = COMMANDS
        .iter()
        .find(|(known, _)| *known == id)
        .map(|(_, command)| *command)
        .ok_or_else(|| DomainError::InvalidInput("Unknown PC command.".to_string()))?;
    if command.needs_confirmation() && !confirmed {
        return Err(DomainError::PermissionDenied(
            "This command must be confirmed first.".to_string(),
        ));
    }
    Ok(command)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_known_commands_resolve() {
        assert_eq!(resolve_command("lock", false), Ok(PcCommand::Lock));
        for bad in ["", "Lock", "shutdown.exe", "lock ", "format"] {
            assert!(matches!(
                resolve_command(bad, true),
                Err(DomainError::InvalidInput(_))
            ));
        }
    }

    #[test]
    fn commands_that_lose_something_need_a_confirmation() {
        for id in ["restart", "shut-down", "sign-out", "empty-bin"] {
            assert!(matches!(
                resolve_command(id, false),
                Err(DomainError::PermissionDenied(_))
            ));
            assert!(resolve_command(id, true).is_ok(), "{id}");
        }
        for id in ["lock", "sleep", "mute"] {
            assert!(resolve_command(id, false).is_ok(), "{id}");
        }
    }

    /// The UI's list and this one must name the same commands and ask about the same ones.
    #[test]
    fn matches_the_list_in_the_ui() {
        let ui = include_str!("../../../src/launcher/pcCommands.ts");
        let mut ui_commands: Vec<(&str, bool)> = ui
            .lines()
            .filter_map(|line| {
                let id = line.split("{ id: '").nth(1)?.split('\'').next()?;
                Some((id, line.contains("confirm: {")))
            })
            .collect();
        let mut commands: Vec<(&str, bool)> = COMMANDS
            .iter()
            .map(|(id, command)| (*id, command.needs_confirmation()))
            .collect();
        ui_commands.sort_unstable();
        commands.sort_unstable();
        assert_eq!(ui_commands, commands);
    }
}
