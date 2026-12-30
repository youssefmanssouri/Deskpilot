## What and why
<!-- What does this change, and which problem or issue does it address? Link it: "Fixes #123". -->

## How it was tested
<!-- Commands you ran and what you checked by hand. Say so if you could not test something (for example, no Windows 10 machine). -->
- [ ] `npm test`
- [ ] `npx tsc --noEmit`
- [ ] `cd src-tauri && cargo test --locked` (Windows)
- [ ] Tried the change in the running app (`npm run tauri dev`)

## Checklist
- [ ] No telemetry, accounts or cloud services added, and no network calls beyond the update check
- [ ] Process monitoring stays read-only (no termination, suspension or priority changes)
- [ ] No shell commands (`cmd.exe`, `powershell.exe`) or new launch mechanisms without review
- [ ] Frontend never receives raw paths it did not have before, and the backend never trusts frontend input
- [ ] Docs updated where behaviour changed (README, PRIVACY.md, SECURITY.md)
- [ ] No unrelated changes

## Notes for reviewers
<!-- Anything unusual, trade-offs, or follow-ups. -->
