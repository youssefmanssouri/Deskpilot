// End-to-end test of in-app updates, on a throwaway Windows machine with administrator rights.
//
// Expects an old DeskPilot (version 0.0.1, see installer-smoke-test.yml) to be installed. It
// starts that copy, waits for the update message, presses "Update now" in the real UI, and checks
// that the latest published release replaced it and was opened again.
//
//   node scripts/test-update.mjs <output-dir>

import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { pressButton } from './press-button.mjs';

const outDir = process.argv[2] ?? 'update-test';
const PORT = 9223;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const powershell = (command) =>
  execFileSync('powershell.exe', ['-NoProfile', '-Command', command], { encoding: 'utf8' }).trim();
const expect = (ok, what, detail = '') => {
  if (!ok) throw new Error(`CHECK FAILED: ${what} ${detail}`);
  console.log(`check passed: ${what} ${detail}`);
};

async function until(what, seconds, test) {
  for (let i = 0; i < seconds * 2; i++) {
    const result = await test();
    if (result) return result;
    await sleep(500);
  }
  throw new Error(`CHECK FAILED: timed out waiting for ${what}`);
}

const UNINSTALL = 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*';
const installedVersions = () =>
  powershell(
    `Get-ItemProperty '${UNINSTALL}' -ErrorAction SilentlyContinue | Where-Object { $_.PSObject.Properties['DisplayName'] -and $_.DisplayName -eq 'deskpilot' } | ForEach-Object { $_.DisplayVersion }`
  ).split(/\s+/).filter(Boolean);
const runningIds = () =>
  powershell(`Get-Process deskpilot -ErrorAction SilentlyContinue | ForEach-Object { $_.Id }`)
    .split(/\s+/).filter(Boolean).map(Number);

mkdirSync(outDir, { recursive: true });
expect(installedVersions().join() === '0.0.1', 'version 0.0.1 is installed', installedVersions().join());

const exe = join(process.env.ProgramFiles, 'deskpilot', 'deskpilot.exe');
const app = spawn(exe, [], {
  env: { ...process.env, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${PORT}` },
  stdio: 'ignore',
});
let browser;
try {
  // The debugging port opens a few seconds after the app starts.
  browser = await until('the WebView2 debugging port', 40, () =>
    chromium.connectOverCDP(`http://127.0.0.1:${PORT}`).catch(() => null));
  const page = await until('the main window', 30, () =>
    browser.contexts().flatMap((c) => c.pages())
      .find((p) => /^(http|tauri)/.test(p.url()) && !p.url().includes('window=launcher')));

  const message = page.getByText(/^DeskPilot \d+\.\d+\.\d+ is ready$/);
  await message.waitFor({ timeout: 60_000 });
  const latest = (await message.textContent()).match(/\d+\.\d+\.\d+/)[0];
  expect(true, 'the update message appears by itself for', latest);
  const shot = async (name) => writeFileSync(join(outDir, name), await page.screenshot());
  await shot('update_ready.png');

  // Uninstall a real app with its own uninstaller, as a user would. This copy has the rights for it.
  const screen = (name) => powershell(`Add-Type -AssemblyName System.Windows.Forms, System.Drawing; $b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
    $p = New-Object System.Drawing.Bitmap $b.Width, $b.Height
    [System.Drawing.Graphics]::FromImage($p).CopyFromScreen($b.Location, [System.Drawing.Point]::Empty, $b.Size); $p.Save('${join(outDir, name)}')`);
  const program = join(process.env.ProgramFiles, '7-Zip', '7zFM.exe');
  expect(existsSync(program), '7-Zip is installed before');
  await page.getByRole('button', { name: /^Apps( \d+)?$/ }).click();
  const zip = page.locator('.app-card--row').filter({ has: page.locator('.app-card-title', { hasText: /^7-Zip \d/ }) });
  await zip.waitFor({ timeout: 90_000 });
  const name = await zip.locator('.app-card-title').textContent();
  await zip.click();
  await page.getByTestId('application-inspector').getByRole('button', { name: /^Uninstall/ }).click({ timeout: 30_000 });
  await page.getByRole('dialog').getByRole('button', { name: 'Uninstall', exact: true }).click();
  const gone = page.getByText(`${name} was uninstalled.`);
  const pressed = [];
  try {
    await until('7-Zip to be uninstalled', 45, async () => {
      if (await gone.count()) return true;
      const answer = pressButton('7-Zip .*Uninstall', 'Uninstall|Yes|OK|Close');
      if (answer) pressed.push(answer);
      return false;
    });
  } finally {
    console.log('uninstaller:', pressed.join('; '));
    screen('uninstalled_screen.png');
  }
  await sleep(1500);
  expect(!existsSync(program), `${name} is really gone`);
  expect((await zip.count()) === 0, 'and is not in the list any more');
  await shot('uninstalled.png');

  // The same news as a Windows notification, which is for when another app is in front.
  // (The page can't tell: the debugger makes it believe that it always has the focus.)
  const setWindow = (show) => powershell(`$api = Add-Type -Name Window -Namespace Pilot -PassThru -MemberDefinition '
      [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr FindWindow(string name, string title);
      [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr window, int show);
      [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();'
    $window = $api::FindWindow([NullString]::Value, 'DeskPilot')
    [void]$api::ShowWindow($window, ${show})
    Start-Sleep 1
    "$($window -ne [IntPtr]::Zero -and $api::GetForegroundWindow() -ne $window)"`);
  expect(setWindow(6) === 'True', 'DeskPilot is minimized');
  await page.evaluate(() => window.__TAURI_INTERNALS__.invoke('check_for_update', { automatic: true }));
  const told = await until('the notification', 20, () =>
    powershell(`$m = [Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime]
      foreach ($t in $m::History.GetHistory('com.deskpilot.app')) { ([xml]$t.Content.GetXml()).toast.visual.InnerText }`));
  expect(told.includes(`DeskPilot v${latest} is ready`), 'Windows shows the notification', told);
  screen('update_notification.png');

  setWindow(9);

  await page.getByRole('button', { name: 'Home', exact: true }).click();
  await page.getByRole('button', { name: 'Update now' }).click();
  await page.getByRole('progressbar').waitFor({ timeout: 10_000 });
  await shot('update_progress.png').catch(() => console.log('the update was faster than the picture'));

  await until('DeskPilot to quit for the installer', 90, () => app.exitCode !== null);
  await until('the new version to be installed', 180, () => installedVersions().join() === latest);
  const [id] = await until('DeskPilot to open again', 60, () => {
    const ids = runningIds().filter((n) => n !== app.pid);
    return ids.length > 0 && ids;
  });
  const fileVersion = powershell(`(Get-Item '${exe}').VersionInfo.ProductVersion`);
  expect(fileVersion.startsWith(latest), 'the program file is the new version', fileVersion);
  await sleep(8_000);
  expect(runningIds().includes(id), 'the new version keeps running');
  console.log(`UPDATE TEST PASSED: 0.0.1 -> ${latest}`);
} finally {
  await browser?.close().catch(() => {});
  powershell('Get-Process deskpilot -ErrorAction SilentlyContinue | Stop-Process -Force');
}
