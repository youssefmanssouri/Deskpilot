import { execFileSync } from 'node:child_process';

const powershell = (script) =>
  execFileSync('powershell', ['-NoProfile', '-STA', '-Command', script], { encoding: 'utf8' });

/** Presses a button in a window of another program, found by the names of both. */
export const pressButton = (windowName, buttons) => powershell(`
  Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
  $ui = [System.Windows.Automation.AutomationElement]
  $all = [System.Windows.Automation.Condition]::TrueCondition
  foreach ($window in $ui::RootElement.FindAll('Children', $all)) {
    if ($window.Current.Name -notmatch '${windowName}') { continue }
    $parts = @($window.FindAll('Descendants', $all))
    $text = ($parts | ForEach-Object { $_.Current.Name }) -join ' | '
    # Never restart the machine that runs this test.
    $wanted = if ($text -match 'restart|reboot') { 'No|Later|Close' } else { '${buttons}' }
    # Windows' own buttons, which are small windows of their own. That leaves out the X at the top.
    $button = $parts | Where-Object { $_.Current.NativeWindowHandle -ne 0 -and $_.Current.IsEnabled -and $_.Current.Name -match "^&?($wanted)$" } | Select-Object -First 1
    if ($button) {
      $pressed = "pressed $($button.Current.Name) in $($window.Current.Name) ($text)"
      $api = Add-Type -Name Press -Namespace Win -PassThru -MemberDefinition '[DllImport("user32.dll")] public static extern bool PostMessage(IntPtr window, uint message, IntPtr a, IntPtr b);'
      [void]$api::PostMessage([IntPtr]$button.Current.NativeWindowHandle, 0xF5, [IntPtr]::Zero, [IntPtr]::Zero)
      $pressed
      break
    }
    "no button to press in $($window.Current.Name): $text"
  }`).trim();
