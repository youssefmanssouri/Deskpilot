// Captures real screenshots of the DeskPilot app on Windows.
//
// Starts the built app with WebView2's remote debugging port open, connects Playwright
// to the real webview, and drives the real UI: real discovery, real icons, real launches.
// Run on a throwaway machine (the GitHub Actions runner): it opens a few installed apps
// so "Recent apps" has real entries.
//
//   node scripts/capture-screenshots.mjs <path-to-deskpilot.exe> <output-dir>

import { spawn, execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';

const [exe, outDir = 'screenshots'] = process.argv.slice(2);
if (!exe) {
  console.error('usage: node scripts/capture-screenshots.mjs <deskpilot.exe> [output-dir]');
  process.exit(2);
}
mkdirSync(outDir, { recursive: true });

const PORT = 9222;
const VIEW = { width: 1280, height: 800 };
// Apps to open for "Recent apps", in order of preference; the runner image decides
// which exist. Only apps DeskPilot marks Ready are used.
const PREFERRED = [
  'Google Chrome', 'Mozilla Firefox', 'Microsoft Edge', 'Visual Studio Code',
  'PowerShell 7', 'Git Bash', '7-Zip File Manager', 'Docker Desktop', 'Notepad++',
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitForDebugger() {
  for (let i = 0; i < 80; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${PORT}/json/version`);
      if (res.ok) return;
    } catch {}
    await sleep(500);
  }
  throw new Error('WebView2 debugging port did not open');
}

async function findPage(browser, test) {
  for (let i = 0; i < 60; i++) {
    for (const context of browser.contexts()) {
      for (const page of context.pages()) if (test(page.url())) return page;
    }
    await sleep(500);
  }
  throw new Error('page not found');
}

const sessions = new Map();

async function prepare(page, scheme) {
  const cdp = sessions.get(page) ?? (await page.context().newCDPSession(page));
  sessions.set(page, cdp);
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width: VIEW.width, height: VIEW.height, deviceScaleFactor: 2, mobile: false,
  });
  await cdp.send('Emulation.setEmulatedMedia', {
    features: [{ name: 'prefers-color-scheme', value: scheme }],
  });
  await sleep(600);
}

// Icons load a few at a time; wait until the number drawn stops changing.
async function waitForIcons(page, quietMs = 2500, maxMs = 45_000) {
  const start = Date.now();
  let last = -1;
  let stableSince = Date.now();
  while (Date.now() - start < maxMs) {
    const n = await page.locator('canvas.app-icon-canvas').count();
    if (n !== last) {
      last = n;
      stableSince = Date.now();
    } else if (Date.now() - stableSince >= quietMs) {
      break;
    }
    await sleep(250);
  }
  return last;
}

async function shot(page, name) {
  const icons = await waitForIcons(page);
  console.log(`${name}: ${icons} real icons on screen`);
  const path = join(outDir, name);
  // Capture through CDP so the 2x device scale from `prepare` is kept (Playwright's own
  // screenshot of a connected WebView2 page renders at 1x).
  const cdp = sessions.get(page) ?? (await page.context().newCDPSession(page));
  const { data } = await cdp.send('Page.captureScreenshot', { format: 'png', fromSurface: true });
  writeFileSync(path, Buffer.from(data, 'base64'));
  console.log('saved', path);
}

// Personal files for the launcher's file search. The names are made up.
const documents = join(homedir(), 'Documents', 'Work');
const downloads = join(homedir(), 'Downloads');
mkdirSync(documents, { recursive: true });
mkdirSync(downloads, { recursive: true });
for (const name of ['Budget 2026.txt', 'Budget meeting notes.txt', 'Résumé.txt']) {
  writeFileSync(join(documents, name), 'Sample file for the DeskPilot screenshots.\r\n');
}
copyFileSync(join(process.env.SystemRoot, 'System32', 'whoami.exe'), join(downloads, 'budget-tool-setup.exe'));

/**
 * Uses the launcher's file, window, settings and administrator features for real, through the
 * same commands its page calls, and throws if one of them does not work on Windows.
 */
async function checkLauncherFeatures(launcher) {
  const call = (cmd, args) =>
    launcher.evaluate(([c, a]) => window.__TAURI_INTERNALS__.invoke(c, a).then(
      (value) => ({ value }), (error) => ({ error })
    ), [cmd, args]);
  const expect = (ok, what, detail) => {
    if (!ok) throw new Error(`CHECK FAILED: ${what}: ${JSON.stringify(detail)}`);
    console.log(`check passed: ${what}`);
  };
  const windowNamed = async (pattern) => {
    let titles = [];
    for (let i = 0; i < 40; i++) {
      const { value = [] } = await call('list_open_windows');
      titles = value.map((w) => `${w.title} (${w.appName})`);
      const found = value.find((w) => pattern.test(w.title));
      if (found) return found;
      await sleep(500);
    }
    throw new Error(`CHECK FAILED: no window matches ${pattern}; open: ${JSON.stringify(titles)}`);
  };

  await call('refresh_file_index');
  const { value: files } = await call('search_files', { query: 'budget' });
  const file = files.find((f) => f.name === 'Budget 2026.txt');
  const program = files.find((f) => f.name === 'budget-tool-setup.exe');
  expect(file?.canOpen && file.folder === 'Documents › Work', 'file search finds a document', files);
  expect(program && !program.canOpen, 'a program in Downloads is marked as not openable', files);
  expect(!JSON.stringify(files).includes(':\\\\'), 'no full path reaches the page', files);
  const { value: accents } = await call('search_files', { query: 'resume' });
  expect(accents.some((f) => f.name === 'Résumé.txt'), 'accents are ignored', accents);

  const refused = await call('open_file', { fileId: program.id });
  expect(refused.error?.code === 'PERMISSION_DENIED', 'opening a program is refused', refused);
  const opened = await call('open_file', { fileId: file.id });
  expect(!opened.error, 'opening a document', opened);
  const notepad = await windowNamed(/Budget 2026/);
  const shown = await call('show_file_in_folder', { fileId: file.id });
  expect(!shown.error, 'showing a document in its folder', shown);
  await windowNamed(/^Work\b/);

  const switched = await call('switch_to_window', { windowId: notepad.id });
  expect(!switched.error, 'switching to an open window', switched);
  await sleep(1000);
  // The list is ordered front to back.
  const { value: order } = await call('list_open_windows');
  expect(order[0]?.id === notepad.id, 'the chosen window is in front', order.map((w) => w.title));
  const closed = await call('switch_to_window', { windowId: 'win_1_1' });
  expect(closed.error?.code === 'NOT_FOUND', 'a window that is gone is reported', closed);

  const settings = await call('open_windows_setting', { pageId: 'bluetooth' });
  expect(!settings.error, 'opening a Windows settings page', settings);
  await windowNamed(/Settings/);
  const unknown = await call('open_windows_setting', { pageId: 'calc.exe' });
  expect(unknown.error?.code === 'INVALID_INPUT', 'an unknown settings page is refused', unknown);

  const { value: apps } = await call('list_applications');
  const { value: saved } = await call('get_settings');
  expect(saved.storeApps === true, 'Store apps are listed by default', saved);
  // Packaged apps have IDs from their own seed, so look for one Windows always has in Start.
  expect(apps.some((a) => a.displayName === 'Settings'), 'the packaged Settings app is listed', apps.map((a) => a.displayName));
  const app = apps.find((a) => a.displayName === '7-Zip File Manager' && a.availability === 'Available');
  if (app) {
    const admin = await call('run_application_as_admin', { applicationId: app.id });
    expect(!admin.error, 'starting an app as administrator', admin);
    await windowNamed(/7-Zip/);
  } else {
    console.log('administrator start not checked: 7-Zip is not on this machine');
  }
}

let checksFailed = false;

// Start DeskPilot as a standard user, like a normal double-click, so the administrator
// banner does not appear just because the CI runner is elevated. `runas /trustlevel`
// keeps the caller's environment, which carries the WebView2 debugging flag.
const env = { ...process.env, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${PORT}` };
let child = spawn('runas', ['/trustlevel:0x20000', exe], { env, stdio: 'inherit' });

let browser;
try {
  try {
    await waitForDebugger();
    console.log('started with standard-user rights (runas /trustlevel:0x20000)');
  } catch {
    console.log('standard-user start did not expose the debugger; starting directly (elevated)');
    try { execFileSync('taskkill', ['/F', '/IM', 'deskpilot.exe'], { stdio: 'ignore' }); } catch {}
    child = spawn(exe, [], { env, stdio: 'inherit' });
    await waitForDebugger();
  }
  browser = await chromium.connectOverCDP(`http://127.0.0.1:${PORT}`);
  // A window that is still opening has an empty address, so it cannot be told apart yet.
  const main = await findPage(browser, (u) => /^(https?|tauri):/.test(u) && !u.includes('window=launcher'));
  main.on('pageerror', (err) => console.error('page error:', err.stack ?? err.message));
  main.on('console', (m) => m.type() === 'error' && console.error('console error:', m.text()));
  await prepare(main, 'light');
  // GitHub's Windows runners have UAC turned off, so every process is elevated even when
  // started with runas /trustlevel, and DeskPilot correctly shows its administrator warning.
  // A normal PC does not show it, so it is hidden in these captures (and the README says so).
  await main.addStyleTag({ content: '.app-elevation-banner { display: none !important; }' });

  // Apps: wait for discovery and for real icons to be drawn.
  const appsButton = main.getByRole('button', { name: 'Apps', exact: true });
  try {
    await appsButton.waitFor({ timeout: 30_000 });
  } catch (err) {
    // Say what the window shows, so a blank or failed page can be told apart from a slow one.
    for (const page of browser.contexts().flatMap((c) => c.pages())) {
      const html = await page.evaluate(() => document.documentElement.outerHTML.slice(0, 1500)).catch((e) => e.message);
      console.error(`page ${page.url()}\n${html}`);
    }
    await shot(main, 'failed_start.png').catch(() => {});
    throw err;
  }
  await appsButton.click();
  const rows = main.locator('[data-testid^="app-card-"]');
  await rows.first().waitFor({ timeout: 60_000 });
  await main.waitForFunction(() => document.querySelectorAll('canvas.app-icon-canvas').length >= 3, null, { timeout: 60_000 });
  const total = await rows.count();
  const icons = await main.locator('canvas.app-icon-canvas').count();
  console.log(`apps listed: ${total}, real icons drawn: ${icons}`);

  // Open a few installed apps so Home shows real recent apps.
  const opened = [];
  for (const name of PREFERRED) {
    if (opened.length === 3) break;
    const row = rows.filter({ has: main.locator('.app-card-title', { hasText: new RegExp(`^${name}$`) }) });
    if ((await row.count()) === 0) continue;
    if (!(await row.first().textContent())?.includes('Ready')) continue;
    await row.first().click();
    const open = main.getByRole('button', { name: `Open ${name}`, exact: true });
    if (!(await open.isEnabled().catch(() => false))) continue;
    await open.click();
    await sleep(2500);
    opened.push(name);
  }
  console.log('opened for recent apps:', opened.join(', ') || '(none)');

  // Show the apps DeskPilot can open (the real "Ready" filter); server-only tools on the
  // runner without a program file would otherwise fill the first rows.
  await main.getByRole('button', { name: /^Ready\b/ }).first().click().catch(() => {});
  await sleep(600);
  const banner = await main.locator('.app-elevation-banner').count();
  console.log(`administrator banner present (hidden in captures): ${banner > 0}`);

  // Select the first opened app (or the first row) for the Apps screenshot.
  const pick = opened[0]
    ? rows.filter({ has: main.locator('.app-card-title', { hasText: new RegExp(`^${opened[0]}$`) }) }).first()
    : rows.first();
  await pick.click();
  await main.locator('#app-workspace-content').evaluate((el) => el.scrollTo(0, 0)).catch(() => {});
  await sleep(800);
  await shot(main, 'real_apps.png');

  await main.getByRole('button', { name: 'Home', exact: true }).click();
  await sleep(1500);
  await shot(main, 'real_home.png');

  await main.getByRole('button', { name: 'Settings', exact: true }).click();
  await sleep(800);
  await shot(main, 'real_settings.png');

  await prepare(main, 'dark');
  await main.getByRole('button', { name: 'Home', exact: true }).click();
  await sleep(1500);
  await shot(main, 'real_home_dark.png');

  // A different sky in each theme, then back to Auto.
  for (const [scheme, sky] of [['light', 'Sunset'], ['dark', 'Violet'], ['light', 'Ocean'], ['dark', 'Auto']]) {
    await prepare(main, scheme);
    await main.getByRole('button', { name: 'Settings', exact: true }).click();
    await main.getByRole('radio', { name: sky }).click();
    if (sky === 'Auto') break;
    await main.getByRole('button', { name: 'Home', exact: true }).click();
    await sleep(1500);
    await shot(main, `real_home_${sky.toLowerCase()}.png`);
  }

  // Quick launcher: its page is loaded while hidden; render it at its own size.
  try {
    const launcher = await findPage(browser, (u) => u.includes('window=launcher'));
    const cdp = await launcher.context().newCDPSession(launcher);
    sessions.set(launcher, cdp); // reuse this session in shot(), so the 2x scale is kept
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 640, height: 440, deviceScaleFactor: 2, mobile: false });
    await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] });
    await launcher.reload();
    const input = launcher.getByRole('combobox').or(launcher.locator('input')).first();
    await input.waitFor({ timeout: 15_000 });
    await input.fill(opened[0] ? opened[0].split(' ')[0] : 'win');
    await launcher.waitForFunction(() => document.querySelectorAll('canvas.app-icon-canvas').length >= 1, null, { timeout: 20_000 });
    await sleep(800);
    await shot(launcher, 'real_launcher.png');

    try {
      await checkLauncherFeatures(launcher);
    } catch (err) {
      checksFailed = true;
      console.error(err.message);
    }
    await launcher.reload();
    await input.waitFor({ timeout: 15_000 });
    await sleep(1500);
    for (const [query, name] of [['budget', 'files'], ['blue', 'windows_settings']]) {
      await input.fill(query);
      await sleep(1200);
      await shot(launcher, `real_launcher_${name}.png`);
    }

    // French: chosen in Settings, applied to both windows at once.
    try {
      await prepare(main, 'light');
      await main.getByRole('button', { name: 'Settings', exact: true }).click();
      await main.getByRole('radio', { name: 'Français' }).click();
      await main.getByRole('heading', { name: 'Paramètres' }).waitFor({ timeout: 10_000 });
      await sleep(600);
      await shot(main, 'real_settings_fr.png');
      await main.getByRole('button', { name: 'Accueil', exact: true }).click();
      await sleep(1500);
      await shot(main, 'real_home_fr.png');
      await input.fill('reseau');
      await launcher.getByText('Réseau et Internet').waitFor({ timeout: 10_000 });
      await sleep(600);
      await shot(launcher, 'real_launcher_fr.png');
      const first = await launcher.getByRole('option').first().innerText();
      if (!first.includes('Réseau et Internet')) throw new Error(`"reseau" lists "${first}" first`);
      console.log('check passed: French in both windows');
    } catch (err) {
      checksFailed = true;
      console.error(`CHECK FAILED: French: ${err.message}`);
    } finally {
      await main.getByRole('button', { name: 'Paramètres', exact: true }).click({ timeout: 5000 }).catch(() => {});
      await main.getByRole('radio', { name: 'English' }).click({ timeout: 5000 }).catch(() => {});
    }

    // Launcher demo frames for the README GIF: type real searches one key at a time and
    // capture each state at 1x. Only queries that match an app on this runner are used.
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 640, height: 440, deviceScaleFactor: 1, mobile: false });
    const DEMO = [
      ['vsc', 'Visual Studio Code'], // acronym
      ['shell', 'PowerShell'], // word inside a camelCase name
      ['chr', 'Chrome'], // prefix of a later word
      ['fire', 'Firefox'],
    ];
    let frame = 0;
    const grab = async () => {
      const { data } = await cdp.send('Page.captureScreenshot', { format: 'png', fromSurface: true });
      writeFileSync(join(outDir, `frame_${String(frame++).padStart(3, '0')}.png`), Buffer.from(data, 'base64'));
    };
    let used = 0;
    for (const [query, expect] of DEMO) {
      if (used === 3) break;
      await input.fill(query);
      await sleep(500);
      const top = await launcher.locator('[role="option"]').first().textContent().catch(() => '');
      if (!top?.includes(expect)) {
        console.log(`demo query "${query}" skipped: top result is ${JSON.stringify(top)}`);
        continue;
      }
      await input.fill('');
      await sleep(400);
      await grab();
      for (let i = 1; i <= query.length; i++) {
        await input.fill(query.slice(0, i));
        await sleep(450); // let the results and icons render
        await grab();
      }
      used++;
    }
    console.log(`launcher demo: ${used} queries, ${frame} frames`);
  } catch (err) {
    console.log('launcher screenshot skipped:', err.message);
  }
} finally {
  await browser?.close().catch(() => {});
  child.kill();
  try {
    execFileSync('taskkill', ['/F', '/IM', 'deskpilot.exe'], { stdio: 'ignore' });
  } catch {}
}
if (checksFailed) process.exit(1);
