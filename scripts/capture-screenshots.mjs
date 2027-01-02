// Captures real screenshots of the DeskPilot app on Windows.
//
// Starts the built app with WebView2's remote debugging port open, connects Playwright
// to the real webview, and drives the real UI: real discovery, real icons, real launches.
// Run on a throwaway machine (the GitHub Actions runner): it opens a few installed apps
// so "Recent apps" has real entries.
//
//   node scripts/capture-screenshots.mjs <path-to-deskpilot.exe> <output-dir>

import { spawn, execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright-core';
import { pressButton } from './press-button.mjs';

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

async function shot(page, name, { atOnce = false } = {}) {
  if (!atOnce) console.log(`${name}: ${await waitForIcons(page)} real icons on screen`);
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

/** Ways to call the app's commands, state what must be true, and find a window by its title. */
function toolsFor(page) {
  const call = (cmd, args) =>
    page.evaluate(([c, a]) => window.__TAURI_INTERNALS__.invoke(c, a).then(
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
  return { call, expect, windowNamed };
}

/** Runs a script in Windows PowerShell, which stands in for "another app" that copies and types. */
function powershell(script) {
  return execFileSync('powershell', ['-NoProfile', '-STA', '-Command', script], { encoding: 'utf8' });
}
const FORMS = 'Add-Type -AssemblyName System.Windows.Forms, System.Drawing;';
const copyText = (text) => powershell(`Set-Clipboard -Value '${text.replaceAll("'", "''")}'`);
/** Copies text together with a marker that asks history tools to leave it alone. */
const copyPrivately = (text, format, bytes) => powershell(`${FORMS}
  $data = New-Object System.Windows.Forms.DataObject
  $data.SetData('UnicodeText', '${text}')
  $data.SetData('${format}', (New-Object System.IO.MemoryStream (,[byte[]](${bytes}))))
  [System.Windows.Forms.Clipboard]::SetDataObject($data, $true)`);
const copyPicture = () => powershell(`${FORMS}
  $bitmap = New-Object System.Drawing.Bitmap 1440, 900
  $canvas = [System.Drawing.Graphics]::FromImage($bitmap)
  $area = New-Object System.Drawing.Rectangle 0, 0, 1440, 900
  $sky = New-Object System.Drawing.Drawing2D.LinearGradientBrush $area, ([System.Drawing.Color]::OrangeRed), ([System.Drawing.Color]::MediumBlue), 90
  $canvas.FillRectangle($sky, $area)
  [System.Windows.Forms.Clipboard]::SetImage($bitmap)`);
/** Presses real keys together. The default is the global shortcut, Ctrl+Alt+Space. */
const pressShortcut = (...keys) => powershell(`
  $keys = Add-Type -Name Keys -Namespace Win -PassThru -MemberDefinition '[DllImport("user32.dll")] public static extern void keybd_event(byte key, byte scan, uint flags, UIntPtr extra);'
  foreach ($key in ${keys.length ? keys : '0x11, 0x12, 0x20'}) { $keys::keybd_event($key, 0, 0, [UIntPtr]::Zero) }
  foreach ($key in ${keys.length ? keys.reverse() : '0x20, 0x12, 0x11'}) { $keys::keybd_event($key, 0, 2, [UIntPtr]::Zero) }`);

/**
 * Switches to a window with the launcher open, as a user does, and opens the launcher again over
 * it. Windows may refuse to bring a window to the front for a program that is not in front itself.
 */
async function openLauncherOver(launcher, target) {
  const { call, expect } = toolsFor(launcher);
  const front = async () => (await call('list_open_windows')).value[0]?.title;
  pressShortcut();
  await sleep(1200);
  await call('switch_to_window', { windowId: target.id });
  await sleep(1000);
  expect((await call('list_open_windows')).value[0]?.id === target.id, 'switching from the open launcher', await front());
  pressShortcut();
  await sleep(1200);
  const previous = (await call('get_previous_window')).value;
  expect(previous?.id === target.id, 'the launcher knows which window the user was in', previous);
}

/** What Notepad shows and which window is in front, to tell a failed paste from a failed save. */
const notepadState = () => powershell(`[Console]::OutputEncoding = [Text.Encoding]::UTF8
  $api = Add-Type -Name Text -Namespace Pad -PassThru -MemberDefinition '
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr FindWindowEx(IntPtr parent, IntPtr after, string name, string title);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr SendMessage(IntPtr window, uint message, IntPtr size, System.Text.StringBuilder text);
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();'
  $pad = (Get-Process notepad | Where-Object { $_.MainWindowTitle -like '*Paste here*' } | Select-Object -First 1)
  $text = New-Object System.Text.StringBuilder 2000
  [void]$api::SendMessage($api::FindWindowEx($pad.MainWindowHandle, [IntPtr]::Zero, 'Edit', $null), 13, [IntPtr]2000, $text)
  $front = Get-Process | Where-Object { $_.MainWindowHandle -eq $api::GetForegroundWindow() } | Select-Object -First 1
  "shows <$text>; title <$($pad.MainWindowTitle)>; in front <$($front.ProcessName) $($front.MainWindowTitle)>; clipboard <$(Get-Clipboard -Raw)>"`).trim();

/**
 * Plays the opening scene in the real window, at its own speed, and then takes pictures of it at
 * set moments. Reloading starts it again; the runner's own animation setting is overridden.
 */
async function checkOpening(page) {
  const { expect } = toolsFor(page);
  const cdp = sessions.get(page);
  // The light ones run with Windows' animations off: the opening must play then too.
  const reload = async (scheme) => {
    await cdp.send('Emulation.setEmulatedMedia', {
      features: [
        { name: 'prefers-color-scheme', value: scheme },
        { name: 'prefers-reduced-motion', value: scheme === 'light' ? 'reduce' : 'no-preference' },
      ],
    });
    await page.reload({ waitUntil: 'commit' });
    await page.waitForSelector('[data-opening="playing"]', { state: 'attached', timeout: 15_000 });
  };
  // Not waitForFunction: its repeated checks are refused by the app's security policy.
  const gone = async () => {
    for (let i = 0; i < 200; i++) {
      if (await page.evaluate(() => !document.querySelector('.opening') && !document.documentElement.dataset.opening)) return;
      await sleep(50);
    }
    throw new Error('CHECK FAILED: the opening did not end');
  };

  for (const scheme of ['light', 'dark']) {
    await reload(scheme);
    const start = Date.now();
    await gone();
    const took = Date.now() - start;
    expect(took > 1500 && took < 4200, `the ${scheme} opening plays and then leaves the app`, { took });
  }
  const logo = await page.locator('.app-brand-icon').evaluate((el) => getComputedStyle(el).visibility);
  expect(logo === 'visible', 'the sidebar logo is shown after the opening', { logo });
  const lowest = await page.evaluate(() => new Promise((done) => {
    const parts = ['.app-sidebar', '.app-header', '.app-workspace'].map((c) => document.querySelector(c));
    const until = performance.now() + 3000;
    let min = 1;
    const look = (now) => {
      for (const part of parts) min = Math.min(min, Number(getComputedStyle(part).opacity));
      if (now < until) requestAnimationFrame(look);
      else done(min);
    };
    requestAnimationFrame(look);
  }));
  expect(lowest === 1, 'the app does not flicker after the opening', { lowest });

  for (const scheme of ['dark', 'light']) {
    // Started again for every picture: held still for too long, the opening ends by itself.
    for (const ms of [600, 750, 950, 1200, 1500, 1850, 2100, 2450]) {
      await reload(scheme);
      await page.evaluate((time) => {
        for (const a of document.getAnimations()) {
          if (!a.animationName?.startsWith('opening-')) continue;
          a.pause();
          a.currentTime = time;
        }
      }, ms);
      await shot(page, `opening_${scheme}_${String(ms).padStart(4, '0')}.png`, { atOnce: true });
      const state = await page.evaluate(() => ({
        stage: document.documentElement.dataset.opening,
        sidebar: getComputedStyle(document.querySelector('.app-sidebar')).opacity,
        logo: getComputedStyle(document.querySelector('.app-brand-icon')).visibility,
      }));
      expect(state.stage === 'playing' && state.logo === 'hidden', `the ${scheme} picture at ${ms} ms shows the opening`, state);
    }
  }

  await reload('light');
  await gone();
  await prepare(page, 'light');
}

/** Uses clipboard history, PC commands and web search for real. */
async function checkLauncherTools(launcher) {
  const { call, expect, windowNamed } = toolsFor(launcher);
  const clips = async () => (await call('list_clips')).value;
  const waitForClip = async (test) => {
    for (let i = 0; i < 20; i++) {
      const found = (await clips()).find(test);
      if (found) return found;
      await sleep(250);
    }
    return undefined;
  };
  const kept = join(process.env.LOCALAPPDATA, 'com.deskpilot.app', 'clipboard', 'kept.json');

  // Clipboard history: off, on, private copies, pictures.
  copyText('copied while history is off');
  await sleep(1000);
  expect((await clips()).length === 0, 'nothing is remembered while history is off', await clips());
  const on = await call('set_clipboard_history', { enabled: true });
  expect(on.value?.clipboardHistory, 'turning clipboard history on', on);
  expect((await clips()).length === 0, 'an earlier copy is not picked up', await clips());

  const sentence = 'Pasted by DeskPilot: déjà vu 100%';
  copyText(sentence);
  const text = await waitForClip((c) => c.preview === sentence);
  expect(text?.kind === 'text', 'a copied text is remembered', await clips());
  console.log('copied from:', text.source);
  copyPicture();
  const picture = await waitForClip((c) => c.kind === 'picture');
  expect(picture?.width === 1440 && picture.height === 900, 'a copied picture is remembered', await clips());
  const colours = await launcher.evaluate(async (clipId) => {
    const pixels = new Uint8Array(await window.__TAURI_INTERNALS__.invoke('get_clip_thumbnail', { clipId }));
    return [pixels.length, [...pixels.slice(0, 3)], [...pixels.slice(-4, -1)]];
  }, picture.id);
  expect(colours[0] === 64 * 64 * 4 && colours[1][0] > 200 && colours[2][2] > 150, 'its thumbnail has the right colours', colours);

  copyPrivately('secret one', 'ExcludeClipboardContentFromMonitorProcessing', '1');
  copyPrivately('secret two', 'CanIncludeInClipboardHistory', '0,0,0,0');
  await sleep(1500);
  expect(!JSON.stringify(await clips()).includes('secret'), 'copies marked private are skipped', await clips());

  const { value: apps } = await call('list_clipboard_apps');
  expect(apps.some((a) => a.program === 'powershell.exe'), 'PowerShell can be left out', apps.length);
  await call('set_clipboard_app_ignored', { program: 'powershell.exe', ignored: true });
  copyText('from an ignored app');
  await sleep(1500);
  expect(!(await clips()).some((c) => c.preview.includes('ignored')), 'copies from a chosen app are skipped', await clips());
  await call('set_clipboard_app_ignored', { program: 'powershell.exe', ignored: false });

  expect(!existsSync(kept), 'nothing is written to disk before something is kept', kept);
  await call('set_clip_kept', { clipId: text.id, kept: true });
  expect(readFileSync(kept, 'utf8').includes('Pasted by DeskPilot'), 'a kept item is saved', kept);

  // Paste into a real Notepad, through the real shortcut.
  const target = join(documents, 'Paste here.txt');
  writeFileSync(target, '');
  const { value: files } = await call('refresh_file_index').then(() => sleep(500)).then(() => call('search_files', { query: 'paste here' }));
  if (files[0]) await call('open_file', { fileId: files[0].id });
  else spawn('notepad.exe', [target], { detached: true, stdio: 'ignore' }).unref();
  const notepad = await windowNamed(/Paste here/);
  await openLauncherOver(launcher, notepad);
  const pasted = await call('paste_clip', { clipId: text.id });
  expect(pasted.value === true, 'pasting into the previous window', pasted);
  await sleep(1000);
  console.log('after pasting:', notepadState());
  powershell(`${FORMS} [System.Windows.Forms.SendKeys]::SendWait('^s')`);
  await sleep(1500);
  const saved = readFileSync(target, 'utf8');
  expect(saved.includes(sentence), 'the text arrived in Notepad', saved);
  expect((await clips()).length === 2, 'pasting does not add a copy', await clips());

  // PC commands. Shut down, restart, sign out and sleep would end this run.
  for (const commandId of ['shut-down', 'restart', 'sign-out', 'empty-bin']) {
    const refused = await call('run_pc_command', { commandId, confirmed: false });
    expect(refused.error?.code === 'PERMISSION_DENIED', `${commandId} needs a confirmation`, refused);
  }
  const unknown = await call('run_pc_command', { commandId: 'calc.exe', confirmed: true });
  expect(unknown.error?.code === 'INVALID_INPUT', 'an unknown command is refused', unknown);
  for (let i = 0; i < 2; i++) {
    const mute = await call('run_pc_command', { commandId: 'mute', confirmed: false });
    expect(!mute.error, 'the mute key', mute);
  }
  const unwanted = join(documents, 'Unwanted.txt');
  writeFileSync(unwanted, 'x');
  powershell(`Add-Type -AssemblyName Microsoft.VisualBasic; [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile('${unwanted}', 'OnlyErrorDialogs', 'SendToRecycleBin')`);
  const emptied = await call('run_pc_command', { commandId: 'empty-bin', confirmed: true });
  expect(!emptied.error, 'emptying the recycle bin', emptied);
  const again = await call('run_pc_command', { commandId: 'empty-bin', confirmed: true });
  expect(again.error?.code === 'NOT_FOUND', 'an empty recycle bin is reported', again);

  // Web search.
  const site = await call('search_web', { site: 'https://example.com', words: 'a' });
  expect(site.error?.code === 'INVALID_INPUT', 'an unknown site is refused', site);
  const search = await call('search_web', { site: 'youtube', words: 'cats & dogs' });
  expect(!search.error, 'opening a web search', search);
  // The browser may already be running, and then the program that brings the address is gone at
  // once. The workflow makes Windows log every program start with its command line.
  const address = 'https://www.youtube.com/results?search_query=cats%20%26%20dogs';
  let started = '';
  for (let i = 0; i < 20 && !started.includes(address); i++) {
    await sleep(500);
    started = powershell(`Get-WinEvent -MaxEvents 60 -FilterHashtable @{ LogName = 'Security'; Id = 4688 } -ErrorAction SilentlyContinue |
      ForEach-Object { $_.Properties[8].Value } | Where-Object { $_ -match 'chrome|msedge.exe|firefox|https:' }; exit 0`);
  }
  expect(started.includes(address), 'the browser was given the right address', started.slice(0, 3000));

  const off = await call('set_clipboard_history', { enabled: false });
  expect(off.value?.clipboardCount === 0 && !existsSync(kept), 'turning history off forgets everything', off);
}

/**
 * Uses the launcher's file, window, settings and administrator features for real, through the
 * same commands its page calls, and throws if one of them does not work on Windows.
 */
async function checkLauncherFeatures(launcher) {
  const { call, expect, windowNamed } = toolsFor(launcher);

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

/** Left, top, right and bottom of a window's visible part, and the usable part of the screen. */
const windowPlace = (title) => JSON.parse(powershell(`${FORMS}
  $api = Add-Type -Name Api -Namespace Place -PassThru -MemberDefinition '[DllImport("dwmapi.dll")] public static extern int DwmGetWindowAttribute(IntPtr window, int attribute, int[] rect, int size);'
  $window = (Get-Process | Where-Object { $_.MainWindowTitle -like '*${title}*' } | Select-Object -First 1).MainWindowHandle
  $rect = New-Object 'int[]' 4
  [void]$api::DwmGetWindowAttribute($window, 9, $rect, 16)
  $screen = [System.Windows.Forms.Screen]::PrimaryScreen.WorkingArea
  @{ window = @($rect | ForEach-Object { $_ }); screen = @($screen.Left, $screen.Top, $screen.Right, $screen.Bottom) } | ConvertTo-Json -Compress`));

/** A picture of the whole screen, as the user sees it. */
const photographScreen = (name) => powershell(`${FORMS}
  $bounds = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
  $picture = New-Object System.Drawing.Bitmap $bounds.Width, $bounds.Height
  [System.Drawing.Graphics]::FromImage($picture).CopyFromScreen($bounds.Location, [System.Drawing.Point]::Empty, $bounds.Size)
  $picture.Save('${resolve(outDir, name)}')`);

const frontWindow = () => powershell(`
  $api = Add-Type -Name FrontTitle -Namespace Win -PassThru -MemberDefinition '
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr window, System.Text.StringBuilder text, int size);'
  $text = New-Object System.Text.StringBuilder 300
  [void]$api::GetWindowText($api::GetForegroundWindow(), $text, 300)
  "$text"`).trim();

/** A real mouse click, measured from the bottom right corner of the screen. */
const clickFromCorner = (right, bottom) => powershell(`${FORMS}
  $api = Add-Type -Name Mouse -Namespace Win -PassThru -MemberDefinition '[DllImport("user32.dll")] public static extern void mouse_event(uint what, int x, int y, uint data, UIntPtr extra);'
  $screen = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
  [System.Windows.Forms.Cursor]::Position = New-Object System.Drawing.Point ($screen.Width - ${right}), ($screen.Height - ${bottom})
  Start-Sleep -Milliseconds 200
  $api::mouse_event(2, 0, 0, 0, [UIntPtr]::Zero)
  $api::mouse_event(4, 0, 0, 0, [UIntPtr]::Zero)`);

/** Titles and texts of the notifications Windows keeps for DeskPilot. */
const notifications = () => powershell(`[Console]::OutputEncoding = [Text.Encoding]::UTF8
  $manager = [Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime]
  foreach ($toast in $manager::History.GetHistory('com.deskpilot.app')) { "$($toast.Tag): $(([xml]$toast.Content.GetXml()).toast.visual.InnerText)" }`).trim();

/** Takes them off the screen too. Windows shows one at a time, so an old one hides the next. */
const clearNotifications = () => powershell(`$manager = [Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime]
  $manager::History.Clear('com.deskpilot.app')`);

/** Sizes, screen time, the notification about app updates, and the Uninstall button. */
async function checkV14(main) {
  const { call, expect, windowNamed } = toolsFor(main);
  const row = (name) => main.locator('[data-testid^="app-card-"]').filter({ has: main.locator('.app-card-title', { hasText: name }) }).first();
  const settle = async (what, seconds, test) => {
    for (let i = 0; i < seconds; i++) {
      const found = await test();
      if (found) return found;
      await sleep(1000);
    }
    throw new Error(`CHECK FAILED: timed out waiting for ${what}`);
  };
  await prepare(main, 'light');

  // Another app in front, as a user has it. Its time must be counted, and a notification is only
  // shown while DeskPilot is not in front.
  const { value: apps } = await call('list_applications');
  const zip = apps.find((a) => /^7-Zip/.test(a.displayName) && a.availability === 'Available');
  expect(zip, 'this machine has 7-Zip to test with', apps.map((a) => a.displayName));
  const secondsOf = async () => (await call('get_screen_time')).value.apps.find((a) => a.applicationId === zip.id)?.seconds.at(-1) ?? 0;
  const before = await secondsOf();
  await call('launch_application', { applicationId: zip.id });
  const window = await windowNamed(/7-Zip|\\$/);
  await call('switch_to_window', { windowId: window.id });
  pressShortcut('0x10'); // Shift: someone is at the PC.
  await sleep(16_000);
  const counted = (await secondsOf()) - before;
  await call('set_app_update_alerts', { enabled: true });
  const asked = Date.now();
  let shown = '';
  try {
    await settle('the notification about app updates', 170, () => (shown = notifications()).includes('app-updates:'));
    photographScreen('real_v14_notification.png');
    clickFromCorner(283, 84); // "See updates"
  } finally {
    const found = (await call('get_app_updates')).value;
    console.log(`updates found: ${found.updates.length}; notifications: ${shown || '(none)'}; after ${Math.round((Date.now() - asked) / 1000)} s`);
  }
  const { updates } = (await call('get_app_updates')).value;
  expect(updates.length > 0 && (updates.length === 1 || shown.includes(`${updates.length} apps have updates`)), 'the notification names the number of apps', shown);
  const chip = main.getByRole('button', { name: /^Updates/ });
  await settle('"See updates" to show the updates', 15, async () => (await chip.count()) === 1 && (await chip.getAttribute('aria-pressed')) === 'true');
  console.log('check passed: "See updates" on the notification shows the updates');
  await sleep(2500); // Windows may give the focus back to the window that had it.
  photographScreen('real_v14_see_updates_screen.png');
  const front = frontWindow();
  expect(front === 'DeskPilot', 'and brings DeskPilot in front', front);
  expect(counted >= 10, 'the time an app is in front is counted', { before, counted });

  await sleep(800);
  await shot(main, 'real_v14_updates.png');
  await main.getByRole('button', { name: /^All\b/ }).first().click();
  await main.getByRole('button', { name: 'Size', exact: true }).click();
  await sleep(800);
  const sizes = await main.locator('.app-row-number').allTextContents();
  expect(sizes.filter((s) => /[MG]B$/.test(s)).length >= 5, 'the list shows sizes', sizes.slice(0, 30));
  await shot(main, 'real_v14_apps.png');

  // Open 7-Zip's own uninstaller, as a user would.
  powershell('Get-Process 7zFM -ErrorAction SilentlyContinue | Stop-Process');
  await row(zip.displayName).click();
  const details = main.getByTestId('application-inspector');
  await details.getByRole('button', { name: /^Uninstall/ }).waitFor({ timeout: 10_000 });
  await sleep(500);
  await shot(main, 'real_v14_details.png');
  await details.getByRole('button', { name: /^Uninstall/ }).click();
  const question = main.getByRole('dialog', { name: `Uninstall ${zip.displayName}?` });
  await sleep(400);
  await shot(main, 'real_v14_question.png');
  const program = join(process.env.ProgramFiles, '7-Zip', '7zFM.exe');
  expect(existsSync(program), '7-Zip is installed before', program);
  await question.getByRole('button', { name: 'Uninstall', exact: true }).click();
  await main.getByText(/uninstaller is open/).waitFor({ timeout: 10_000 });
  await sleep(1500);
  photographScreen('real_v14_uninstaller.png');
  expect(existsSync(program), 'nothing is removed before the user says so in the uninstaller', program);
  // This copy runs with limited rights and the runner asks for no permission, so 7-Zip can't be
  // removed here. test-update.mjs does that. Here the user changes their mind.
  const pressed = pressButton('7-Zip .*Uninstall', 'Cancel');
  await main.getByText(`${zip.displayName} is still installed.`).waitFor({ state: 'attached', timeout: 20_000 });
  expect(existsSync(program) && (await row(zip.displayName).count()) === 1, 'cancelling the uninstaller changes nothing, and DeskPilot says so', pressed);
}

/** The virus check, the storage reminder, closing unused apps and battery use. */
async function checkV15(main) {
  const { call, expect, windowNamed } = toolsFor(main);
  const problems = [];
  const part = async (name, run) => {
    try {
      await run();
    } catch (err) {
      problems.push(`${name}: ${err.message}`);
      console.error(`${name}: ${err.message}`);
      photographScreen(`failed_v15_${name}.png`);
    }
  };
  // Someone is at the PC: nobody is warned about closing apps while the user is away.
  const settle = async (what, seconds, test) => {
    for (const end = Date.now() + seconds * 1000; Date.now() < end; ) {
      pressShortcut('0x10');
      const found = await test();
      if (found) return found;
      await sleep(1000);
    }
    throw new Error(`CHECK FAILED: timed out waiting for ${what}; notifications: ${notifications() || '(none)'}`);
  };
  const toast = (tag, seconds) => settle(`the notification "${tag}"`, seconds, () => notifications().split(/\r?\n/).find((n) => n.startsWith(`${tag}:`)));
  const pageIs = (title) => settle(`the page ${title}`, 15, async () => (await main.locator('h1').first().textContent()) === title);
  /** Presses a notification's button. One of Windows Security can lie on top, so look and press again. */
  const pressUntilPage = async (title) => {
    for (let i = 0; i < 4; i++) {
      clickFromCorner(283, 84);
      for (let wait = 0; wait < 6; wait++) {
        await sleep(500);
        if ((await main.locator('h1').first().textContent()) === title) return;
      }
      console.log(`another notification was on top; pressing again for ${title}`);
    }
    await pageIs(title);
  };
  await prepare(main, 'light');
  const { value: apps } = await call('list_applications');
  const appNamed = (pattern) => {
    const app = apps.find((a) => pattern.test(a.displayName) && a.availability === 'Available');
    expect(app, `this machine has ${pattern}`, apps.map((a) => a.displayName));
    return app;
  };
  // Another app in front, as a user has it.
  const inFront = async () => {
    await call('launch_application', { applicationId: appNamed(/^7-Zip/).id });
    await call('switch_to_window', { windowId: (await windowNamed(/7-Zip|\\$/)).id });
  };
  await inFront();
  // What is counted from here on is about the busy app below.
  await call('set_battery_use', { enabled: false });

  await part('security', async () => {
    const bad = join(downloads, 'free-game.exe');
    // The harmless file every virus scanner reports, in parts, so this script is not reported.
    writeFileSync(bad, ['X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD', '-ANTIVIRUS-TEST-FILE!$H+H*'].join(''));
    console.log('harmful file:', await toast('harmful-file', 180));
    photographScreen('real_v15_harmful_notification.png');
    await pressUntilPage('Security'); // "See the file"
    await main.getByText('free-game.exe').waitFor({ timeout: 10_000 });
    console.log('check passed: a harmful download is found and its notification opens Security');
    await main.getByRole('button', { name: 'Quick check' }).click();
    await main.getByText(/places checked/).waitFor({ timeout: 10_000 });
    await sleep(1500);
    await shot(main, 'real_v15_security_running.png');
    await settle('the quick check to finish', 240, async () => !(await call('get_security')).value.check.isRunning);
    const { check, findings } = (await call('get_security')).value;
    expect(!check.error && check.places.every((p) => p.state !== 'waiting'), 'the quick check looks at every place', check);
    // Microsoft Defender also reports a program of GitHub's own runner.
    for (const other of findings.filter((f) => f.name !== 'free-game.exe')) {
      console.log('also reported on this machine:', other.name, other.threat);
      await call('ignore_harmful_file', { id: other.id });
    }
    const mine = findings.filter((f) => f.name === 'free-game.exe');
    expect(check.places.find((p) => p.name === 'Downloads')?.harmful === 1 && mine.length === 1, 'and finds the harmful file once', { check, findings });
    await sleep(700);
    await shot(main, 'real_v15_security.png');
    await main.getByRole('button', { name: 'Remove', exact: true }).click();
    const question = main.getByRole('dialog', { name: 'Remove free-game.exe?' });
    await sleep(400);
    await shot(main, 'real_v15_remove.png');
    expect(existsSync(bad), 'nothing is removed before the user says so', bad);
    await question.getByRole('button', { name: 'Remove', exact: true }).click();
    await main.getByText('free-game.exe is removed.').waitFor({ timeout: 30_000 });
    expect(!existsSync(bad), 'the harmful file is gone', bad);
    await sleep(400);
    await shot(main, 'real_v15_security_clean.png');
    // The other file it reports here would put its own notification over the next one.
    await call('set_check_downloads', { enabled: false });
    clearNotifications();
    await sleep(3000);
  });

  await part('storage', async () => {
    // A 20 GB drive that is almost full. Neither takes space on the real drive.
    const disk = join(process.env.RUNNER_TEMP ?? process.env.TEMP, 'deskpilot-test.vhd');
    const script = join(process.env.TEMP, 'deskpilot-disk.txt');
    const diskpart = (lines) => {
      writeFileSync(script, lines.join('\r\n'));
      execFileSync('diskpart', ['/s', script], { stdio: 'ignore' });
    };
    diskpart([`create vdisk file="${disk}" maximum=20480 type=expandable`, 'attach vdisk', 'create partition primary', 'format fs=ntfs quick label=Games', 'assign letter=T']);
    try {
      execFileSync('fsutil', ['file', 'createnew', 'T:\\big.bin', String(19 * 1024 ** 3)], { stdio: 'ignore' });
      await call('set_storage_alert_percent', { percent: 10 });
      await call('set_storage_alerts', { enabled: true });
      const text = await toast('storage', 90);
      expect(/Drive T: is almost full/.test(text), 'the reminder names the full drive', text);
      photographScreen('real_v15_storage_notification.png');
      await pressUntilPage('Files'); // "Free up space"
      console.log('check passed: "Free up space" opens the Files page');
    } finally {
      diskpart([`select vdisk file="${disk}"`, 'detach vdisk']);
    }
  });

  // One app works hard while the others are left alone.
  const busy = spawn('powershell', ['-NoProfile', '-Command', 'while ($true) {}'], { stdio: 'ignore' });
  try {
    await call('set_battery_use', { enabled: true });
    await part('unused', async () => {
      const notepad = appNamed(/^Notepad$/);
      const zip = appNamed(/^7-Zip/);
      // Opened by earlier checks. Without this it gets a warning of its own.
      const chrome = apps.find((a) => a.displayName === 'Google Chrome');
      if (chrome) await call('set_app_kept_open', { applicationId: chrome.id, kept: true });
      await call('launch_application', { applicationId: zip.id });
      await windowNamed(/7-Zip|\\$/);
      await call('launch_application', { applicationId: notepad.id });
      await windowNamed(/Notepad/);
      const titles = async () => (await call('list_open_windows')).value.map((w) => `${w.title} (${w.appName})`);
      const isOpen = async (pattern) => (await titles()).some((t) => pattern.test(t));
      await call('set_app_kept_open', { applicationId: zip.id, kept: true });
      await call('set_auto_close_hours', { hours: 2 });
      await call('set_auto_close', { enabled: true });
      await main.getByRole('button', { name: 'Settings', exact: true }).click();
      await main.locator('#settings-auto-close').evaluate((el) => el.closest('section').scrollIntoView({ block: 'start' }));
      await sleep(800);
      await shot(main, 'real_v15_settings.png');
      await inFront(); // Notepad is the one nobody uses.
      const first = await toast('close-apps', 240);
      expect(/Notepad/.test(first) && !/7-Zip/.test(first), 'it says which app it closes, and leaves out the one to keep', first);
      photographScreen('real_v15_close_notification.png');
      clickFromCorner(115, 84); // "Keep it open"
      await settle('the notification to go', 15, () => !notifications().includes('close-apps:'));
      await sleep(70_000); // Longer than the 10 minutes, which pass in 10 seconds here.
      expect(await isOpen(/Notepad/), '"Keep it open" keeps it open', await titles());
      console.log('asked again:', await toast('close-apps', 240));
      await settle('Notepad to be closed', 100, async () => !(await isOpen(/Notepad/)));
      expect(await isOpen(/7-Zip|\\ \(/), 'an unused app is closed, and the one to keep stays open', await titles());
      await settle('the message about a closed app to go', 30, () => !notifications().includes('close-apps:'));
      console.log('check passed: the message about a closed app goes by itself');
      await call('set_auto_close', { enabled: false });
    });
    await call('set_auto_close', { enabled: false });
    await part('battery', async () => {
      await call('set_battery_alerts', { enabled: true });
      const text = await toast('battery', 240);
      expect(/PowerShell drains the battery/.test(text), 'the notification names the app that drains the battery', text);
      photographScreen('real_v15_battery_notification.png');
      await pressUntilPage('Battery'); // "See battery use"
      await sleep(1200);
      await shot(main, 'real_v15_battery.png');
      const use = (await call('get_battery_use')).value;
      const sum = use.apps.reduce((all, a) => all + a.used[6], 0);
      const shell = use.apps.find((a) => /PowerShell/.test(a.name ?? ''))?.used[6] ?? 0;
      expect(shell > sum / 2, 'the busy app is first', use.apps);
      await prepare(main, 'dark');
      await main.getByRole('button', { name: 'Settings', exact: true }).click();
      await main.getByRole('radio', { name: 'Français' }).click();
      await main.getByRole('button', { name: 'Batterie', exact: true }).click();
      await main.getByText('Qui consomme le plus').waitFor({ timeout: 10_000 });
      await sleep(800);
      await shot(main, 'real_v15_battery_fr.png');
      await main.getByRole('button', { name: 'Sécurité', exact: true }).click();
      await sleep(800);
      await shot(main, 'real_v15_security_fr.png');
      await main.getByRole('button', { name: 'Paramètres', exact: true }).click();
      await main.getByRole('radio', { name: 'English' }).click();
    });
  } finally {
    busy.kill();
    if (existsSync(testLog)) console.log(`the app saw:\n${readFileSync(testLog, 'utf8')}`);
  }
  if (problems.length) throw new Error(`CHECK FAILED: v0.15: ${problems.join(' | ')}`);
}

/** Puts DeskPilot in front with a real click on an empty place, as a user has it. */
const clickDeskPilot = () => powershell(`${FORMS}
  $api = Add-Type -Name FrontClick -Namespace Win -PassThru -MemberDefinition '
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr window);
    [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr window, int[] rect);
    [DllImport("user32.dll")] public static extern void keybd_event(byte key, byte scan, uint what, UIntPtr extra);
    [DllImport("user32.dll")] public static extern void mouse_event(uint what, int x, int y, uint data, UIntPtr extra);'
  $window = (Get-Process deskpilot | Where-Object { $_.MainWindowTitle -eq 'DeskPilot' } | Select-Object -First 1).MainWindowHandle
  $api::keybd_event(0x12, 0, 0, [UIntPtr]::Zero); [void]$api::SetForegroundWindow($window); $api::keybd_event(0x12, 0, 2, [UIntPtr]::Zero)
  Start-Sleep -Milliseconds 400
  $rect = New-Object int[] 4; [void]$api::GetWindowRect($window, $rect)
  [System.Windows.Forms.Cursor]::Position = New-Object System.Drawing.Point ([int](($rect[0] + $rect[2]) / 2)), ($rect[1] + 60)
  Start-Sleep -Milliseconds 200
  $api::mouse_event(2, 0, 0, 0, [UIntPtr]::Zero); $api::mouse_event(4, 0, 0, 0, [UIntPtr]::Zero)
  Start-Sleep -Milliseconds 400`);

/** Apps that are already open, and questions to Pip, also to the real service. */
async function checkV16(main) {
  const { call, expect, windowNamed } = toolsFor(main);
  await prepare(main, 'light');
  const { value: apps } = await call('list_applications');
  const zip = apps.find((a) => /^7-Zip/.test(a.displayName) && a.availability === 'Available');
  expect(zip, 'this machine has 7-Zip to open', apps.map((a) => a.displayName));
  const windows = async () => (await call('list_open_windows')).value.filter((w) => /7-Zip|\\$/.test(w.title));
  if (!(await windows()).length) await call('launch_application', { applicationId: zip.id });
  await windowNamed(/7-Zip|\\$/);
  const count = (await windows()).length;
  clickDeskPilot(); // Otherwise the other app may be in front already, and nothing is proved.
  const atStart = frontWindow();
  expect(atStart === 'DeskPilot', 'DeskPilot is in front before switching', atStart);

  await main.getByRole('button', { name: /^Apps( \d+)?$/ }).click();
  await main.getByRole('button', { name: /^Open now/ }).first().click();
  const card = main.getByTestId(`app-card-${zip.id}`);
  await card.waitFor({ timeout: 15_000 });
  const shown = await main.locator('[data-testid^="app-card-"]').count();
  expect(shown > 0 && shown < apps.length, '"Open now" shows only open apps', { shown, all: apps.length });
  await card.click();
  await sleep(800);
  await shot(main, 'real_v16_open_apps.png');
  await card.press('Enter');
  const question = main.getByRole('dialog', { name: `${zip.displayName} is already open` });
  await question.waitFor({ timeout: 10_000 });
  await sleep(400);
  await shot(main, 'real_v16_already_open.png');
  await question.getByRole('button', { name: 'Switch to it' }).click();
  await sleep(1500);
  const front = frontWindow();
  const tries = existsSync(testLog) ? readFileSync(testLog, 'utf8').split('\n').filter((l) => l.startsWith('switch')).slice(-6) : [];
  expect(/7-Zip|\\$/.test(front), 'DeskPilot switches to the open window', { front, tries });
  expect((await windows()).length === count, 'and opens no second one', await windows());

  const ask = async (text) => {
    await main.getByRole('textbox', { name: /DeskPilot/ }).fill(text);
    await main.keyboard.press('Enter');
    const answers = main.locator('.ask-message.ask-pip');
    await main.getByText(/^(Pip is thinking|Pip réfléchit)/).waitFor({ state: 'detached', timeout: 45_000 });
    return { text: await answers.last().innerText(), isGuide: (await answers.last().locator('.ask-note').count()) > 0 };
  };
  await main.getByRole('button', { name: 'Ask Pip', exact: true }).click();
  await sleep(600);
  await shot(main, 'real_v16_ask_start.png');
  const local = await ask('How do I free up space?');
  expect(/Recycle Bin/.test(local.text), 'Pip answers from the guide', local);
  const refused = await call('ask_pip', { question: 'Hello?', history: [], language: 'en' });
  expect(refused.error?.code === 'PERMISSION_DENIED', 'nothing goes online before the user turns it on', refused);
  await main.getByRole('button', { name: 'Open Files' }).last().click();
  await main.getByRole('heading', { level: 1, name: 'Files' }).waitFor({ timeout: 5000 });

  await main.getByRole('button', { name: 'Settings', exact: true }).click();
  await main.getByRole('switch', { name: 'Online answers' }).click();
  await main.getByRole('switch', { name: 'Let Pip see my settings' }).waitFor({ timeout: 5000 });
  await main.locator('#settings-ask-pip').evaluate((el) => el.closest('section').scrollIntoView({ block: 'start' }));
  await sleep(600);
  await shot(main, 'real_v16_ask_settings.png');
  await main.getByRole('button', { name: 'Ask Pip', exact: true }).click();
  const online = await ask('Is closing unused apps switched on for me?');
  expect(!online.isGuide && /\b(off|not|no)\b/i.test(online.text), 'Pip answers online and knows which settings are off', online);
  await sleep(500);
  await shot(main, 'real_v16_ask_online.png');
  await call('set_ask_pip', { part: 'online', enabled: false });

  await prepare(main, 'dark');
  await main.getByRole('button', { name: 'Settings', exact: true }).click();
  await main.getByRole('radio', { name: 'Français' }).click();
  await main.getByRole('button', { name: 'Demander à Pip', exact: true }).click();
  const french = await ask('comment changer le raccourci ?');
  const view = await main.evaluate(() => {
    const bottom = (selector) => document.querySelector(selector).getBoundingClientRect().bottom;
    return { window: innerHeight, box: bottom('.ask-box'), answer: bottom('.ask-chat > :last-child'), chat: bottom('.ask-chat') };
  });
  expect(view.box <= view.window && view.answer <= view.chat + 1, 'the newest answer and the question box stay in view', view);
  expect(/Lanceur rapide/.test(french.text), 'Pip answers in French', french);
  await sleep(500);
  await shot(main, 'real_v16_ask_fr.png');
  await main.getByRole('button', { name: 'Paramètres', exact: true }).click();
  await main.getByRole('radio', { name: 'English' }).click();
}

/** Uses saved text, workspaces, notes, timers, window layouts and the other quick tools for real. */
async function checkQuickTools(browser, launcher) {
  const { call, expect, windowNamed } = toolsFor(launcher);
  const good = async (what, cmd, args) => {
    const result = await call(cmd, args);
    expect(!result.error, what, result);
    return result.value;
  };
  const refused = async (what, code, cmd, args) => {
    const result = await call(cmd, args);
    expect(result.error?.code === code, what, result);
  };
  const clipboard = () => powershell('[Console]::OutputEncoding = [Text.Encoding]::UTF8; Get-Clipboard -Raw').trim();
  /** Opens the launcher over Notepad with the real shortcut, as a user would. */
  const fromNotepad = async () => {
    const notepad = await windowNamed(/Paste here/);
    await openLauncherOver(launcher, notepad);
    return notepad;
  };

  // Saved text and emoji, pasted into Notepad.
  const target = join(documents, 'Paste here.txt');
  let items = await good('saving a text', 'save_snippet', { id: null, word: 'Mail', name: 'My email address', text: 'hello@example.com' });
  expect(items.snippets[0].word === 'mail', 'its word is saved in lower case', items);
  await refused('a word is used once', 'INVALID_INPUT', 'save_snippet', { id: null, word: 'mail', name: 'Again', text: 'x' });
  await fromNotepad();
  await good('pasting a saved text', 'paste_snippet', { id: items.snippets[0].id });
  await sleep(700);
  await fromNotepad();
  await good('pasting an emoji', 'paste_emoji', { emoji: '🥳' });
  await sleep(700);
  await refused('only emoji are pasted as emoji', 'INVALID_INPUT', 'paste_emoji', { emoji: 'calc.exe' });
  powershell(`${FORMS} [System.Windows.Forms.SendKeys]::SendWait('^s')`);
  await sleep(1200);
  const saved = readFileSync(target, 'utf8');
  expect(saved.includes('hello@example.com🥳'), 'both arrived in Notepad', saved);

  // Window layouts.
  const notepad = await fromNotepad();
  const move = (layout) => good(`moving a window: ${layout}`, 'move_window', { windowId: notepad.id, layout });
  const near = (a, b) => a.every((v, i) => Math.abs(v - b[i]) <= 2);
  for (const [layout, wanted] of [
    ['left', ([l, t, r, b]) => [l, t, l + Math.floor((r - l) / 2), b]],
    ['bottom', ([l, t, r, b]) => [l, t + Math.floor((b - t) / 2), r, b]],
    ['right-third', ([l, t, r, b]) => [r - Math.floor((r - l) / 3), t, r, b]],
  ]) {
    await move(layout);
    await sleep(500);
    const place = windowPlace('Paste here');
    expect(near(place.window, wanted(place.screen)), `the window is there: ${layout}`, place);
  }
  await move('center');
  await move('full');
  await move('left');
  await refused('there is no other screen', 'UNAVAILABLE', 'move_window', { windowId: notepad.id, layout: 'next-screen' });
  await refused('an unknown layout is refused', 'INVALID_INPUT', 'move_window', { windowId: notepad.id, layout: 'away' });

  // Copies.
  const { value: files } = await call('search_files', { query: 'budget 2026' });
  await good('copying the path of a file', 'copy_file_path', { fileId: files[0].id });
  expect(clipboard() === join(documents, 'Budget 2026.txt'), 'the path is on the clipboard', clipboard());
  await good('copying a file', 'copy_file', { fileId: files[0].id });
  const dropped = powershell('(Get-Clipboard -Format FileDropList).FullName').trim();
  expect(dropped === join(documents, 'Budget 2026.txt'), 'the file itself is on the clipboard', dropped);
  const { value: apps } = await call('list_applications');
  const app = apps.find((a) => /^(7-Zip File Manager|Notepad\+\+|Google Chrome)$/.test(a.displayName) && a.availability === 'Available');
  expect(app, 'an app to test with', apps.length);
  await good('copying the path of an app', 'copy_app_path', { applicationId: app.id });
  expect(existsSync(clipboard()), 'it is a program', clipboard());
  await good('showing an app in its folder', 'show_app_in_folder', { applicationId: app.id });

  // A new password stays out of clipboard histories, ours included.
  await call('set_clipboard_history', { enabled: true });
  await good('copying a password', 'copy_private_text', { text: 'vK7#mTq2' });
  await sleep(1200);
  expect(clipboard() === 'vK7#mTq2', 'the password can be pasted', clipboard());
  expect((await call('list_clips')).value.length === 0, 'the password is not remembered', (await call('list_clips')).value);
  await call('set_clipboard_history', { enabled: false });
  expect((await good('looking for a link', 'get_copied_link')) === null, 'other text is not read as a link', '');
  copyText('https://deskpilot.youssefmanssouri.site/');
  const link = await good('reading the copied link', 'get_copied_link');
  expect(link === 'https://deskpilot.youssefmanssouri.site/', 'the link was read', link);

  // Workspace: one app, and one folder chosen in Windows' own dialog.
  // From the open launcher to the Settings page, as a user gets there, so the dialog has the keyboard.
  pressShortcut();
  await sleep(1200);
  await good('opening Settings from the launcher', 'show_main_window', { view: 'settings', applicationId: null });
  await sleep(1500);
  let picked;
  const picking = call('pick_workspace_folder').then((result) => (picked = result));
  await sleep(2500);
  powershell(`${FORMS} [System.Windows.Forms.SendKeys]::SendWait('${documents.replace(/[+^%~(){}[\]]/g, '{$&}')}')`);
  await sleep(800);
  photographScreen('real_screen_folder.png');
  // The first Enter may only open the folder in the dialog; the next one chooses it.
  for (let i = 0; i < 3 && !picked; i++) {
    powershell(`${FORMS} [System.Windows.Forms.SendKeys]::SendWait('{ENTER}')`);
    await Promise.race([picking, sleep(2000)]);
  }
  picked ??= { error: 'the dialog is still open' };
  expect(picked.value?.name === 'Work' && !JSON.stringify(picked).includes('Documents'), 'picking a folder', picked);
  items = await good('saving a workspace', 'save_workspace', { id: null, word: 'work', name: 'Work', itemIds: [app.id, picked.value.id] });
  const { id } = items.workspaces[0];
  await good('opening its app', 'open_workspace_item', { id, index: 0 });
  let again = false;
  for (let i = 0; i < 20 && !again; i++) {
    await sleep(1000);
    again = await good('opening its app again', 'open_workspace_item', { id, index: 0 });
  }
  expect(again === true, 'an open app is not opened twice', app.displayName);
  await good('opening its folder', 'open_workspace_item', { id, index: 1 });
  await windowNamed(/^Work\b/);
  await refused('a path is not accepted', 'NOT_FOUND', 'save_workspace', { id: null, word: 'bad', name: 'Bad', itemIds: ['C:\\Windows'] });

  // Notes, and everything on disk.
  await good('saving a note', 'add_note', { text: 'Printer code is on the shelf' });
  const stored = readFileSync(join(process.env.LOCALAPPDATA, 'com.deskpilot.app', 'launcher-items.json'), 'utf8');
  expect(['mail', 'work', 'Printer code'].every((w) => stored.includes(w)), 'everything is saved on this PC', stored);

  // Volume, brightness and answers. Virtual machines have no speakers or screen to adjust.
  const levels = await good('reading volume and brightness', 'get_levels');
  console.log('levels:', JSON.stringify(levels));
  for (const level of ['volume', 'brightness']) {
    const result = await call('set_level', { level, percent: 40 });
    if (levels[level] === null) expect(result.error?.code === 'UNAVAILABLE', `${level} is not there`, result);
    else expect((await call('get_levels')).value[level] === 40, `${level} is set`, result);
  }
  const facts = await good('answers about this PC', 'get_pc_facts');
  expect(facts.drives.some((d) => d.drive === 'C:' && d.availableBytes > 0), 'free space', facts);
  expect(/^\d+\.\d+\.\d+\.\d+$/.test(facts.networkAddress), 'network address', facts);

  // A timer rings in its own window, which closes when it is answered.
  await good('starting a timer', 'start_timer', { seconds: 2, label: 'tea', focus: false });
  const timerPage = () => browser.contexts().flatMap((c) => c.pages()).find((p) => p.url().includes('window=timer'));
  for (let i = 0; i < 40 && !timerPage(); i++) await sleep(250);
  const page = timerPage();
  expect(page, 'the timer window opens', '');
  await page.getByText('Tea is ready to land!').waitFor({ timeout: 10_000 });
  await sleep(500);
  await shot(page, 'real_timer.png');
  photographScreen('real_screen_timer.png');
  await page.getByRole('button', { name: '5 more minutes' }).click();
  for (let i = 0; i < 20 && timerPage(); i++) await sleep(250);
  expect(!timerPage(), 'the timer window closes', '');
  const running = await good('listing timers', 'list_timers');
  expect(running.length === 1 && !running[0].rung && running[0].seconds === 300, 'the timer runs again', running);
  await good('stopping it', 'remove_timer', { id: running[0].id });
}

/** Pictures of the quick tools with what the checks above saved. */
async function showQuickTools(launcher, input) {
  const { call } = toolsFor(launcher);
  const { value: apps } = await call('list_applications');
  const byName = (name) => apps.find((a) => a.displayName === name && a.availability === 'Available')?.id;
  const { value: items } = await call('get_launcher_items');
  const [workspace] = items.workspaces;
  const wanted = ['Visual Studio Code', 'Google Chrome', '7-Zip File Manager'].map(byName).filter(Boolean);
  const folder = workspace.items.find((i) => i.kind === 'folder');
  await call('save_workspace', { id: workspace.id, word: 'work', name: 'Work', itemIds: [...wanted, folder.id] });
  await call('save_snippet', { id: null, word: 'thanks', name: 'Mail reply: thank you', text: 'Hi, thank you for your message. I will get back to you tomorrow.' });
  await call('add_note', { text: 'Ask about the summer dates' });
  await call('start_timer', { seconds: 1450, label: 'Stand up and stretch', focus: false });
  await launcher.reload();
  await input.waitFor({ timeout: 15_000 });
  await sleep(1500);
  const look = async (query, name, ...keys) => {
    await input.fill(query);
    await sleep(900);
    for (const key of keys) await input.press(key);
    if (keys.length) await sleep(300);
    await shot(launcher, `real_quick_${name}.png`);
  };
  await look('chrome', 'actions', 'Tab');
  await input.press('Escape');
  await look('budget', 'actions_file', 'Tab');
  await input.press('Escape');
  await look('mail', 'saved_text');
  await look('10 km in miles', 'convert');
  await look('left', 'windows');
  await look(':happy', 'emoji', 'ArrowRight', 'ArrowRight', 'ArrowDown');
  await look('timer 10 min tea', 'timer');
  await look('note buy a birthday card', 'notes');
  await look('qr', 'phone');
  await look('volume 40', 'volume');
  await look('space', 'pc');
  await look('time in tokyo', 'clock');
  await look('days until 14 july', 'days');
  await look('password 20', 'password');
  await look('work', 'workspace');
  await input.press('Enter');
  await launcher.getByText('Work is taking off').waitFor({ timeout: 5000 });
  await shot(launcher, 'real_quick_takeoff.png', { atOnce: true });
  await launcher.getByText('Work is taking off').waitFor({ state: 'detached', timeout: 30_000 });
  console.log('check passed: the workspace opened from the launcher');
}

/** One page that says "Total 460", written by hand so that nothing has to be installed. */
function samplePdf() {
  const text = 'BT /F1 34 Tf 60 740 Td (Invoice) Tj /F1 16 Tf 0 -50 Td (Website design   400) Tj 0 -26 Td (Hosting, 1 year   60) Tj 0 -40 Td (Total   460) Tj ET';
  const parts = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${text.length} >>\nstream\n${text}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let pdf = '%PDF-1.4\n';
  const places = parts.map((part, i) => {
    const at = pdf.length;
    pdf += `${i + 1} 0 obj\n${part}\nendobj\n`;
    return `${String(at).padStart(10, '0')} 00000 n \n`;
  });
  const table = pdf.length;
  return `${pdf}xref\n0 6\n0000000000 65535 f \n${places.join('')}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${table}\n%%EOF\n`;
}

/** The features of v0.11. Every part runs, so one run tells everything that fails. */
async function checkV11(browser, main, launcher, input) {
  const { call, expect, windowNamed } = toolsFor(launcher);
  const good = async (what, cmd, args) => {
    const result = await call(cmd, args);
    expect(!result.error, what, result);
    return result.value;
  };
  const part = async (name, run) => {
    try {
      await run();
    } catch (err) {
      checksFailed = true;
      console.error(`${name}: ${err.message}`);
    }
  };
  const look = async (query, name) => {
    await input.fill(query);
    await sleep(1000);
    await shot(launcher, `real_v11_${name}.png`);
  };
  const fresh = async () => {
    await launcher.reload();
    await input.waitFor({ timeout: 15_000 });
    await sleep(1500);
  };
  const pageOf = async (kind) => {
    const find = () => browser.contexts().flatMap((c) => c.pages()).find((p) => p.url().includes(`window=${kind}`));
    for (let i = 0; i < 60 && !find(); i++) await sleep(250);
    expect(find(), `the ${kind} window opens`, '');
    return find();
  };
  const gone = async (kind) => {
    const isOpen = () => browser.contexts().flatMap((c) => c.pages()).some((p) => p.url().includes(`window=${kind}`));
    for (let i = 0; i < 40 && isOpen(); i++) await sleep(250);
    expect(!isOpen(), `the ${kind} window closes`, '');
  };
  const clipboard = () => powershell('[Console]::OutputEncoding = [Text.Encoding]::UTF8; Get-Clipboard -Raw').trim();

  await part('websites', async () => {
    const items = await good('saving a website', 'save_site', { id: null, word: 'amazon', name: 'Amazon', url: 'https://www.amazon.com/s?k={words}' });
    await call('save_site', { id: null, word: 'bank', name: 'My bank', url: 'https://bank.example/' });
    expect(items.sites[0].word === 'amazon', 'its word is saved', items.sites);
    await good('opening it with words', 'open_site', { id: items.sites[0].id, words: 'desk lamp' });
    await fresh();
    await look('amazon desk lamp', 'site');
  });

  await part('bookmarks', async () => {
    const folder = join(process.env.LOCALAPPDATA, 'Google', 'Chrome', 'User Data', 'Default');
    mkdirSync(folder, { recursive: true });
    const page = (name, url) => ({ type: 'url', name, url });
    const children = [page('Lasagna, the easy way', 'https://recipes.example/lasagna'), page('Lasagna without oven', 'https://recipes.example/pan')];
    writeFileSync(join(folder, 'Bookmarks'), JSON.stringify({
      roots: { bookmark_bar: { type: 'folder', name: 'Bookmarks bar', children: [{ type: 'folder', name: 'Cooking', children }] } },
    }));
    await good('reading bookmarks', 'refresh_bookmarks');
    const found = await good('searching bookmarks', 'search_bookmarks', { query: 'lasagna' });
    expect(found.length === 2 && found[0].place.includes('Cooking'), 'bookmarks of Chrome are found', found);
    await fresh();
    await look('lasagna', 'bookmarks');
  });

  await part('file preview', async () => {
    writeFileSync(join(documents, 'Invoice March.pdf'), samplePdf(), 'latin1');
    powershell(`${FORMS} $b = New-Object System.Drawing.Bitmap 1600, 1000
      $g = [System.Drawing.Graphics]::FromImage($b); $g.Clear([System.Drawing.Color]::SteelBlue)
      $g.FillEllipse([System.Drawing.Brushes]::Gold, 1100, 120, 260, 260); $g.FillRectangle([System.Drawing.Brushes]::SeaGreen, 0, 700, 1600, 300)
      foreach ($n in 1..3) { $b.Save("${documents}\\Invoice photo $n.png") }`);
    // The index is only read again after two minutes, but looking for space always does it.
    await good('reading the folders again', 'get_disk_space');
    const files = await good('searching', 'search_files', { query: 'invoice' });
    const id = (name) => files.find((f) => f.name === name).id;
    const pdf = await good('previewing a PDF', 'get_file_preview', { fileId: id('Invoice March.pdf') });
    expect(pdf.pages === 1 && pdf.extension === 'pdf', 'its pages are counted', pdf);
    const size = (fileId) => launcher.evaluate(async (f) => {
      const bytes = await window.__TAURI_INTERNALS__.invoke('get_file_picture', { fileId: f });
      const picture = await createImageBitmap(new Blob([bytes]));
      return [picture.width, picture.height];
    }, fileId);
    expect((await size(id('Invoice March.pdf')))[0] === 1200, 'its first page is drawn', await size(id('Invoice March.pdf')));
    expect((await size(id('Invoice photo 1.png')))[0] === 1200, 'a picture is drawn', '');
    const notes = await good('searching', 'search_files', { query: 'budget 2026' });
    const text = await good('previewing a text', 'get_file_preview', { fileId: notes[0].id });
    expect(text.text.startsWith('Sample file'), 'its text is shown', text);
    await fresh();
    await look('invoice march', 'preview');
    await input.fill('invoice');
    await sleep(1000);
    await input.press('ArrowDown');
    await sleep(800);
    await input.press(' ');
    await sleep(500);
    await shot(launcher, 'real_v11_preview_big.png');
  });

  await part('many files', async () => {
    await main.getByRole('button', { name: 'Files', exact: true }).click();
    pressShortcut();
    await sleep(1000);
    await call('show_main_window', { view: 'files', applicationId: null });
    await sleep(1200);
    let picked;
    const picking = call('pick_batch_files').then((result) => (picked = result));
    await sleep(2500);
    // File names with spaces are typed in quotes; the first one carries the folder.
    copyText([1, 2, 3].map((n) => `"${join(documents, `Invoice photo ${n}.png`)}"`).join(' '));
    powershell(`${FORMS} [System.Windows.Forms.SendKeys]::SendWait('^v')`);
    await sleep(800);
    photographScreen('real_screen_files.png');
    for (let i = 0; i < 3 && !picked; i++) {
      powershell(`${FORMS} [System.Windows.Forms.SendKeys]::SendWait('{ENTER}')`);
      await Promise.race([picking, sleep(2000)]);
    }
    expect(picked?.value?.names.length === 3 && picked.value.allPictures, 'picking files', picked ?? 'the dialog is still open');
    await main.getByRole('button', { name: 'Home', exact: true }).click();
    await main.getByRole('button', { name: 'Files', exact: true }).click();
    await main.getByLabel('New name', { exact: true }).fill('Holiday');
    await main.getByLabel('Picture type').selectOption('jpg');
    await main.getByLabel('Picture size').selectOption('800');
    await main.getByText('Holiday 3.jpg').waitFor({ timeout: 5000 });
    await shot(main, 'real_v11_files.png');
    await main.getByRole('button', { name: 'Change 3 files' }).click();
    await main.getByText('Your originals are kept.').first().waitFor({ timeout: 20_000 });
    await main.getByText('3 files changed.').waitFor({ timeout: 20_000 });
    const made = join(documents, 'Holiday 1.jpg');
    const width = powershell(`${FORMS} $p = [System.Drawing.Image]::FromFile('${made}'); $p.Width; $p.Dispose()`).trim();
    expect(width === '800' && existsSync(join(documents, 'Invoice photo 1.png')), 'smaller pictures were made, originals kept', width);
    await main.getByRole('button', { name: 'Undo last time' }).click();
    await main.getByText('Everything is as it was.').waitFor({ timeout: 10_000 });
    expect(!existsSync(made), 'undo takes them away', made);
  });

  await part('reminders', async () => {
    const now = Date.now();
    await good('adding a reminder', 'add_reminder', { text: 'call mum', dueAtMs: now + 26 * 3600_000, repeat: 'never' });
    await good('adding one for now', 'add_reminder', { text: 'pay the bill', dueAtMs: now + 5000, repeat: 'never' });
    const page = await pageOf('timer');
    await page.getByText('Pay the bill').waitFor({ timeout: 10_000 });
    await shot(page, 'real_v11_reminder.png', { atOnce: true });
    await page.getByRole('button', { name: 'Done' }).click();
    await gone('timer');
    await fresh();
    await look('remind me tomorrow at 9 to water the plants', 'remind');
  });

  await part('focus', async () => {
    const [timer] = await good('starting a focus time', 'start_timer', { seconds: 1500, label: '', focus: true }).then((l) => l.filter((t) => t.kind === 'focus'));
    const page = await pageOf('focus');
    await sleep(1500);
    await shot(page, 'real_v11_focus.png', { atOnce: true });
    photographScreen('real_screen_focus.png');
    await good('stopping it', 'remove_timer', { id: timer.id });
    await gone('focus');
    await look('focus 25', 'focus_row');
  });

  await part('on top', async () => {
    const notepad = await windowNamed(/Paste here/);
    for (const onTop of [true, false]) {
      await good('changing a window', 'set_window_on_top', { windowId: notepad.id, onTop });
      await sleep(400);
      expect((await windowNamed(/Paste here/)).onTop === onTop, `always on top: ${onTop}`, '');
    }
  });

  await part('music', async () => {
    const music = await good('asking what is playing', 'get_music');
    console.log('playing:', JSON.stringify(music));
    await look('music', 'music');
  });

  await part('disk space', async () => {
    const old = join(downloads, 'Old trip video.mp4');
    writeFileSync(old, Buffer.alloc(40 * 1024 * 1024));
    const longAgo = new Date(Date.now() - 200 * 24 * 3600_000);
    utimesSync(old, longAgo, longAgo);
    const space = await good('looking for space', 'get_disk_space');
    const found = space.oldDownloads.find((f) => f.name === 'Old trip video.mp4');
    expect(found, 'an old download is found', space.oldDownloads);
    const no = await call('recycle_files', { fileIds: [found.id], confirmed: false });
    expect(no.error?.code === 'PERMISSION_DENIED' && existsSync(old), 'it needs a confirmation', no);
    await fresh();
    await look('clean', 'clean');
    const again = (await good('looking again', 'get_disk_space')).oldDownloads.find((f) => f.name === 'Old trip video.mp4');
    await good('recycling it', 'recycle_files', { fileIds: [again.id], confirmed: true });
    expect(!existsSync(old), 'it left the Downloads folder', old);
    expect((await good('looking at the bin', 'get_disk_space')).recycleBin.count > 0, 'it is in the Recycle Bin', '');
  });

  // The tools over a copy of the screen, with Notepad showing something to read.
  writeFileSync(join(documents, 'Room.txt'), 'The meeting is in room 204 on Thursday\r\n'.repeat(8));
  await call('get_disk_space');
  const [room] = (await call('search_files', { query: 'room' })).value;
  await call('open_file', { fileId: room.id });
  const pad = await windowNamed(/Room/);
  await call('hide_launcher');
  await call('move_window', { windowId: pad.id, layout: 'left' });
  await call('switch_to_window', { windowId: pad.id });
  await sleep(1500);
  const tool = async (name) => {
    await good(`starting ${name}`, 'start_screen_tool', { tool: name });
    const page = await pageOf('screen');
    await page.locator('canvas').first().waitFor({ timeout: 10_000 });
    await sleep(1500);
    return page;
  };
  const drag = async (page, x1, y1, x2, y2) => {
    await page.mouse.move(x1, y1);
    await page.mouse.down();
    await page.mouse.move((x1 + x2) / 2, (y1 + y2) / 2);
    await page.mouse.move(x2, y2);
    await page.mouse.up();
  };

  await part('colour picker', async () => {
    const page = await tool('color');
    await page.mouse.move(300, 400);
    await sleep(400);
    photographScreen('real_screen_color.png');
    await page.mouse.click(300, 400);
    await gone('screen');
    expect(/^#[0-9A-F]{6}$/i.test(clipboard()), 'the colour is copied', clipboard());
  });
  await part('text from the screen', async () => {
    const page = await tool('text');
    await drag(page, 4, 40, 500, 300);
    await page.getByText('Copied').waitFor({ timeout: 20_000 }).catch((err) => {
      photographScreen('real_screen_text_failed.png');
      throw err;
    });
    await shot(page, 'real_v11_text.png', { atOnce: true });
    expect(/meeting is in room 204 on Thursday/i.test(clipboard()), 'the text is copied', clipboard());
    await call('close_screen_tool');
    await gone('screen');
  });
  await part('screenshot', async () => {
    const page = await tool('screenshot');
    await drag(page, 10, 10, 500, 350);
    await page.getByRole('button', { name: 'Arrow' }).click();
    await drag(page, 420, 300, 200, 120);
    await sleep(400);
    photographScreen('real_screen_screenshot.png');
    await page.getByRole('button', { name: 'Copy', exact: true }).click();
    await sleep(2000);
    photographScreen('real_screen_copied.png');
    const size = powershell(`${FORMS} $p = [System.Windows.Forms.Clipboard]::GetImage(); "$($p.Width)x$($p.Height)"`).trim();
    expect(size === '490x340', 'the picture is copied', size);
    await call('close_screen_tool');
  });
  await call('close_screen_tool');

  await part('outfits and the week', async () => {
    await good('dressing Pip', 'set_pip_outfit', { outfit: 'aviator' });
    await main.getByRole('button', { name: 'Home', exact: true }).click();
    await main.getByRole('button', { name: 'Dress Pip' }).click();
    await sleep(700);
    await shot(main, 'real_v11_outfits.png');
    await main.keyboard.press('Escape');
    await main.getByRole('button', { name: 'My week' }).click();
    await sleep(1000);
    await shot(main, 'real_v11_week.png');
    await main.keyboard.press('Escape');
  });

  await part('installing apps', async () => {
    await fresh();
    await input.fill('install jq');
    await launcher.getByText('from winget').first().waitFor({ timeout: 60_000 }).catch(() => {});
    await shot(launcher, 'real_v11_install.png');
    const apps = await good('searching winget', 'search_installable', { words: 'jq' });
    expect(apps.some((a) => a.id === 'jqlang.jq'), 'winget finds jq', apps);
    await good('starting it', 'install_apps', { ids: ['jqlang.jq'], isUpdate: false, confirmed: true });
    const page = await pageOf('install');
    await sleep(300);
    await shot(page, 'real_v11_installing.png', { atOnce: true });
    let job;
    const seen = new Set();
    for (let i = 0; i < 600; i++) {
      job = (await call('get_install_job')).value;
      seen.add(job.percent);
      if (job.isDone) break;
      await sleep(200);
    }
    console.log('percent shown:', [...seen].join(' '));
    expect(job.isDone && !job.failed.length, 'winget installed it', job);
    await sleep(500);
    await shot(page, 'real_v11_installed.png', { atOnce: true });
    await page.getByRole('button', { name: 'Done' }).click();
    await gone('install');
    const updates = await good('asking for updates', 'list_app_updates');
    console.log('updates:', JSON.stringify(updates.slice(0, 4)));
    const other = await call('install_apps', { ids: ['Some.Other'], isUpdate: false, confirmed: true });
    expect(other.error?.code === 'INVALID_INPUT', 'only apps that were shown can be installed', other);
  });
}

let checksFailed = false;

/** Another program that takes Ctrl+Alt+Space before DeskPilot starts, as other apps do. */
const holder = spawn('powershell', ['-NoProfile', '-Command', `
  $api = Add-Type -Name Hold -Namespace Key -PassThru -MemberDefinition '[DllImport("user32.dll")] public static extern bool RegisterHotKey(IntPtr window, int id, uint modifiers, uint key);'
  "taken: $($api::RegisterHotKey([IntPtr]::Zero, 1, 3, 0x20))"
  Start-Sleep 600`], { stdio: ['ignore', 'pipe', 'inherit'] });
const taken = await new Promise((done) => {
  holder.stdout.on('data', (text) => String(text).includes('taken:') && done(String(text).trim()));
  setTimeout(() => done('no answer'), 30_000).unref();
});

/** The launcher window is open and is the one the user types in. */
const launcherInFront = () => powershell(`
  $api = Add-Type -Name Front -Namespace Pilot -PassThru -MemberDefinition '
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr FindWindow(string name, string title);
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();'
  $window = $api::FindWindow([NullString]::Value, 'DeskPilot Launcher')
  "$($api::IsWindowVisible($window) -and $api::GetForegroundWindow() -eq $window)"`).trim() === 'True';

/** Starts with the shortcut taken by another program, then gets it back. */
async function checkTakenShortcut(main) {
  const { call, expect } = toolsFor(main);
  const status = async () => (await call('get_launcher_shortcut')).value;
  expect(taken === 'taken: True', 'another program took Ctrl+Alt+Space first', taken);
  const standIn = await status();
  expect(standIn?.registered && standIn.accelerator === 'Alt+Shift+Space' && standIn.replaces === 'Ctrl+Alt+Space',
    'DeskPilot found another shortcut that works', standIn);
  await main.getByText('Press Alt+Shift+Space to open the quick launcher').waitFor({ timeout: 5000 });
  await shot(main, 'real_shortcut_taken.png');
  pressShortcut('0x12', '0x10', '0x20');
  await sleep(1200);
  expect(launcherInFront(), 'the other shortcut opens the launcher', await status());
  await call('hide_launcher');
  await call('open_launcher');
  await sleep(800);
  expect(launcherInFront(), 'the launcher opens without a shortcut', await status());
  await call('hide_launcher');

  holder.kill();
  let now;
  for (let i = 0; i < 45; i++) {
    now = await status();
    if (now?.registered && !now.replaces) break;
    await sleep(1000);
  }
  expect(now?.accelerator === 'Ctrl+Alt+Space' && !now.replaces, 'DeskPilot got Ctrl+Alt+Space back by itself', now);
  await main.getByText('Press Alt+Shift+Space to open the quick launcher').waitFor({ state: 'detached', timeout: 5000 });
  pressShortcut();
  await sleep(1200);
  expect(launcherInFront(), 'Ctrl+Alt+Space opens the launcher again', now);
  pressShortcut();
  await sleep(800);
  expect(!launcherInFront(), 'pressing it again closes the launcher', now);
}

/** The Windows setting "Animation effects". */
const setAnimations = (on) => powershell(`
  $api = Add-Type -Name Motion -Namespace Win -PassThru -MemberDefinition '[DllImport("user32.dll")] public static extern bool SystemParametersInfo(uint action, uint size, IntPtr value, uint change);'
  [void]$api::SystemParametersInfo(0x1043, 0, [IntPtr]${on ? 1 : 0}, 2)`);
// The first start runs with them off: the opening must play then too. Asked from Windows, because
// Playwright tells the page that they are on.
setAnimations(false);
const animationsAtStart = powershell(`
  $api = Add-Type -Name Motion -Namespace Win -PassThru -MemberDefinition '[DllImport("user32.dll")] public static extern bool SystemParametersInfo(uint action, uint size, out int value, uint change);'
  $on = 1
  [void]$api::SystemParametersInfo(0x1042, 0, [ref]$on, 0)
  $on`).trim();
// The installer's shortcut names DeskPilot to Windows; this copy is not installed, and without a
// name Windows shows no notifications.
powershell(`New-Item 'HKCU:\\Software\\Classes\\AppUserModelId\\com.deskpilot.app' -Force | New-ItemProperty -Name DisplayName -Value DeskPilot | Out-Null`);

// Start DeskPilot as a standard user, like a normal double-click, so the administrator
// banner does not appear just because the CI runner is elevated. `runas /trustlevel`
// keeps the caller's environment, which carries the WebView2 debugging flag.
const testLog = join(process.env.RUNNER_TEMP ?? process.env.TEMP, 'deskpilot-test.log');
// Off on a server. Without it nobody knows which app plays sound, so none is closed.
powershell('Start-Service AudioEndpointBuilder, Audiosrv');
const env = {
  ...process.env,
  WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${PORT}`,
  // For checkV15: a minute counts as an hour without use, and a battery that loses 150 % an hour.
  DESKPILOT_TEST_SPEED: '60',
  DESKPILOT_TEST_BATTERY: '150',
  DESKPILOT_TEST_LOG: testLog,
};
let child = spawn('runas', ['/trustlevel:0x20000', exe], { env, stdio: 'inherit' });

let browser;
run: try {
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
  main.on('console', (m) => {
    if (m.type() !== 'error') return;
    console.error('console error:', m.text());
    // Without the IPC protocol, pictures don't reach the backend.
    if (m.text().includes('Content Security Policy')) checksFailed = true;
  });
  {
    const { call, expect } = toolsFor(main);
    // Asked before anything is reloaded, so this is about the normal first start.
    // Windows can take a moment to show the window, and it plays only then.
    await main.waitForFunction(() => performance.getEntriesByName('opening').length > 0, null, { timeout: 10_000 }).catch(() => {});
    const first = await main.evaluate(() => ({
      played: performance.getEntriesByName('opening').length,
      type: performance.getEntriesByType('navigation')[0]?.type,
    }));
    try {
      expect(first.played === 1 && animationsAtStart === '0' && first.type !== 'reload', 'the opening plays on a first start with Windows animations off', { ...first, animationsAtStart });
    } catch (err) {
      checksFailed = true;
      console.error(err.message);
    }
    setAnimations(true);
    // Its notification is tested later, in checkV14.
    await call('set_app_update_alerts', { enabled: false });
    // These are tested in checkV15.
    await call('set_battery_alerts', { enabled: false });
    await call('set_storage_alerts', { enabled: false });
  }
  await prepare(main, 'light');
  // GitHub's Windows runners have UAC turned off, so every process is elevated even when
  // started with runas /trustlevel, and DeskPilot correctly shows its administrator warning.
  // A normal PC does not show it, so it is hidden in these captures (and the README says so).
  const hideBanner = () => main.addStyleTag({ content: '.app-elevation-banner { display: none !important; }' });
  await hideBanner();

  // Apps: wait for discovery and for real icons to be drawn.
  const appsButton = main.getByRole('button', { name: /^Apps( \d+)?$/ });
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
  const newest = { v15: checkV15, v16: checkV16 }[process.env.CAPTURE_ONLY];
  if (newest) {
    await appsButton.click();
    await main.locator('[data-testid^="app-card-"]').first().waitFor({ timeout: 60_000 });
    await newest(main).catch((err) => {
      checksFailed = true;
      console.error(err.message);
    });
    break run;
  }
  try {
    await checkTakenShortcut(main);
  } catch (err) {
    checksFailed = true;
    console.error(err.message);
    holder.kill();
  }
  try {
    await checkOpening(main);
  } catch (err) {
    checksFailed = true;
    console.error('opening stopped:', err.message);
    await main.reload().catch(() => {});
  }
  await hideBanner();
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
    // Only apps that can't be opened say so in the list.
    if (await row.first().locator('.app-row-status').count()) continue;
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
    // A new user sees the welcome tour first.
    await launcher.getByText('Hi, I’m Pip!').waitFor({ timeout: 10_000 });
    await shot(launcher, 'real_v11_tour.png');
    await launcher.getByRole('button', { name: 'Skip the tour' }).click();
    await launcher.getByText('Hi, I’m Pip!').waitFor({ state: 'detached', timeout: 5000 });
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

    // Clipboard history, PC commands and web search: first how they look, then whether they work.
    try {
      const { call } = toolsFor(launcher);
      const look = async (query, name) => {
        await input.fill(query);
        await sleep(900);
        await shot(launcher, `real_launcher_${name}.png`);
      };
      await launcher.reload();
      await input.waitFor({ timeout: 15_000 });
      await sleep(1500);
      await look('clip', 'clipboard_question');
      await call('set_clipboard_history', { enabled: true });
      for (const text of ['12 Main Street, Springfield', 'npm run tauri dev', '#FF8F6B']) {
        copyText(text);
        await sleep(700);
      }
      copyPicture();
      await sleep(1000);
      for (const text of ['https://github.com/youssefmanssouri/Deskpilot', 'Meeting moved to Thursday at 3 pm, room 204']) {
        copyText(text);
        await sleep(700);
      }
      await launcher.reload();
      await input.waitFor({ timeout: 15_000 });
      await sleep(1500);
      await look('clip', 'clipboard');
      await look('pc', 'pc_commands');
      await look('how to make pancakes', 'web');
      await look('yt cats', 'youtube');
      await launcher.reload(); // Leaves the YouTube search.
      await input.waitFor({ timeout: 15_000 });
      await sleep(1500);
      await input.fill('shut down');
      await sleep(900);
      await input.press('Enter');
      await launcher.getByRole('alertdialog').waitFor({ timeout: 5000 });
      await sleep(400);
      await shot(launcher, 'real_launcher_pc_question.png');
      await launcher.keyboard.press('Enter'); // Cancel has the focus.
      await launcher.getByRole('alertdialog').waitFor({ state: 'detached', timeout: 5000 });
      console.log('check passed: Enter on the question cancels');

      await main.getByRole('button', { name: 'Home', exact: true }).click();
      await main.getByRole('button', { name: 'Settings', exact: true }).click();
      await main.locator('#settings-tools').evaluate((el) => el.closest('section').scrollIntoView({ block: 'start' }));
      await sleep(800);
      await shot(main, 'real_settings_tools.png');

    } catch (err) {
      checksFailed = true;
      console.error(err.message);
    }
    try {
      await toolsFor(launcher).call('set_clipboard_history', { enabled: false });
      await checkLauncherTools(launcher);
      await checkQuickTools(browser, launcher);
    } catch (err) {
      checksFailed = true;
      console.error(err.message);
    }
    try {
      await showQuickTools(launcher, input);
      await main.getByRole('button', { name: 'Home', exact: true }).click();
      await main.getByRole('button', { name: 'Settings', exact: true }).click();
      await main.getByRole('button', { name: 'Edit work' }).click();
      await main.locator('#settings-workspace-list').evaluate((el) => el.closest('section').scrollIntoView({ block: 'start' }));
      await sleep(800);
      await shot(main, 'real_settings_workspace.png');
    } catch (err) {
      checksFailed = true;
      console.error(err.message);
    }
    await checkV11(browser, main, launcher, input).catch((err) => {
      checksFailed = true;
      console.error(err.message);
    });
    await launcher.reload();
    await input.waitFor({ timeout: 15_000 });
    await sleep(1500);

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
    checksFailed = true;
    console.error('launcher screenshots stopped:', err.message);
  }

  await checkV14(main).catch((err) => {
    checksFailed = true;
    console.error(err.message);
  });

  await checkV15(main).catch((err) => {
    checksFailed = true;
    console.error(err.message);
  });
  await checkV16(main).catch((err) => {
    checksFailed = true;
    console.error(err.message);
  });

  // Last, because nothing can be seen on a locked screen.
  const locked = await toolsFor(main).call('run_pc_command', { commandId: 'lock', confirmed: false });
  if (locked.error) {
    checksFailed = true;
    console.error(`CHECK FAILED: locking the PC: ${JSON.stringify(locked)}`);
  } else {
    console.log('check passed: locking the PC');
  }
} finally {
  await browser?.close().catch(() => {});
  child.kill();
  try {
    execFileSync('taskkill', ['/F', '/IM', 'deskpilot.exe'], { stdio: 'ignore' });
  } catch {}
}
if (checksFailed) process.exit(1);
