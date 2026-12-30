// End-to-end test of in-app updates, on a throwaway Windows machine with administrator rights.
//
// Expects an old DeskPilot (version 0.0.1, see installer-smoke-test.yml) to be installed. It
// starts that copy, waits for the update message, presses "Update now" in the real UI, and checks
// that the latest published release replaced it and was opened again.
//
//   node scripts/test-update.mjs <output-dir>

import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright-core';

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
  await until('the WebView2 debugging port', 40, () =>
    fetch(`http://127.0.0.1:${PORT}/json/version`).then((r) => r.ok, () => false));
  browser = await chromium.connectOverCDP(`http://127.0.0.1:${PORT}`);
  const page = await until('the main window', 30, () =>
    browser.contexts().flatMap((c) => c.pages())
      .find((p) => /^(http|tauri)/.test(p.url()) && !p.url().includes('window=launcher')));

  const message = page.getByText(/^DeskPilot \d+\.\d+\.\d+ is ready$/);
  await message.waitFor({ timeout: 60_000 });
  const latest = (await message.textContent()).match(/\d+\.\d+\.\d+/)[0];
  expect(true, 'the update message appears by itself for', latest);
  const shot = async (name) => writeFileSync(join(outDir, name), await page.screenshot());
  await shot('update_ready.png');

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
