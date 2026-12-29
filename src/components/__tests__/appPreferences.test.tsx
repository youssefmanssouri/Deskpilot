// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, act, within } from '@testing-library/react';
import * as tauriCore from '@tauri-apps/api/core';
import { useState } from 'react';
import { ApplicationCatalog, type CatalogView } from '../ApplicationCatalog';
import type { AppPreferenceDto, ApplicationDto } from '../../lib/ipc';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));

const id = (n: number) => `app_${n.toString(16).padStart(32, '0')}`;
const app = (n: number, displayName: string, availability: ApplicationDto['availability'] = 'Available'): ApplicationDto => ({
  id: id(n),
  displayName,
  publisher: 'Contoso',
  sources: ['Start Menu (User)'],
  availability,
  isInstalled: true,
});
const pref = (n: number, displayName: string, choice: Partial<AppPreferenceDto>): AppPreferenceDto => ({
  applicationId: id(n),
  displayName,
  pinned: false,
  hidden: false,
  alias: null,
  ...choice,
});

const apps = [app(1, 'Alpha'), app(2, 'Beta'), app(3, 'Gamma', 'MissingTarget')];
const calls = (cmd: string) => vi.mocked(tauriCore.invoke).mock.calls.filter(([c]) => c === cmd);

function backend(preferences: AppPreferenceDto[], overrides: Record<string, () => unknown> = {}) {
  vi.mocked(tauriCore.invoke).mockImplementation(async (cmd: string) => {
    if (overrides[cmd]) return overrides[cmd]();
    if (cmd === 'discover_applications')
      return { applications: apps, scannedSources: [], partialFailures: [], totalDiscovered: apps.length };
    if (cmd === 'get_app_preferences') return preferences;
    if (cmd === 'get_launch_history')
      return [{ applicationId: id(2), displayName: 'Beta', launchedAtMs: 1, launchCount: 1 }];
    return undefined;
  });
}

function Harness({ start }: { start: CatalogView }) {
  const [view, setView] = useState<CatalogView>(start);
  return <ApplicationCatalog activeView={view} onViewChange={setView} />;
}

const rowNames = () =>
  within(screen.getByRole('listbox', { name: 'Apps' }))
    .getAllByRole('option')
    .map((r) => r.querySelector('.app-card-title')?.textContent);
const click = (name: string | RegExp) => act(async () => void fireEvent.click(screen.getByRole('button', { name })));

describe('pins, hidden apps and aliases', () => {
  beforeEach(() => vi.resetAllMocks());
  afterEach(() => cleanup());

  it('Home shows pins in order and can unpin one that is no longer installed', async () => {
    backend([pref(9, 'Old App', { pinned: true }), pref(1, 'Alpha', { pinned: true, alias: 'al' })], {
      set_app_pinned: () => [pref(1, 'Alpha', { pinned: true, alias: 'al' })],
    });
    render(<Harness start="home" />);
    const region = await screen.findByRole('region', { name: 'Pinned apps' });
    expect(await within(region).findByText('No longer found')).toBeDefined();
    expect(within(region).getByText('Alias: al')).toBeDefined();
    expect(within(region).getAllByRole('listitem')[0].textContent).toContain('Old App');

    await click('Unpin Old App');
    expect(calls('set_app_pinned')[0][1]).toEqual({ applicationId: id(9), pinned: false });
    expect(screen.queryByText('Old App')).toBeNull();
  });

  it('hidden apps leave Home, the list and search, and can be shown again', async () => {
    const hidden = [pref(2, 'Beta', { hidden: true }), pref(3, 'Gamma', { hidden: true })];
    backend(hidden, { set_app_hidden: () => [hidden[1]] });
    render(<Harness start="home" />);
    expect(await screen.findByText('Nothing needs attention.')).toBeDefined();
    expect(screen.queryByText('Beta')).toBeNull();

    await click(/^1\s*Ready/);
    await click(/^All/);
    expect(rowNames()).toEqual(['Alpha']);
    await click(/^Hidden/);
    expect(rowNames()).toEqual(['Beta', 'Gamma']);
    await click('Show again');
    expect(calls('set_app_hidden')[0][1]).toEqual({ applicationId: id(2), hidden: false });
    expect(rowNames()).toEqual(['Gamma']);
  });

  it('saves an alias, finds the app by it, and explains a rejected one', async () => {
    let reject = true;
    backend([], {
      set_app_alias: () => {
        if (reject) throw { code: 'INVALID_INPUT', message: '"x" is already the alias of Beta.' };
        return [pref(1, 'Alpha', { alias: 'zz' })];
      },
    });
    render(<Harness start="applications" />);
    await screen.findByLabelText('Search alias');
    const field = () => screen.getByLabelText('Search alias') as HTMLInputElement;

    fireEvent.change(field(), { target: { value: 'x' } });
    await click('Save alias');
    expect(screen.getByRole('alert').textContent).toContain('already the alias of Beta');

    reject = false;
    fireEvent.change(field(), { target: { value: ' ZZ ' } });
    await click('Save alias');
    expect(calls('set_app_alias')[1][1]).toEqual({ applicationId: id(1), alias: 'ZZ' });
    expect(field().value).toBe('zz');
    expect(screen.queryByRole('alert')).toBeNull();

    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'zz' } });
    expect(rowNames()).toEqual(['Alpha']);
  });

  it('offers no pin or alias for an app that cannot be opened', async () => {
    backend([]);
    render(<Harness start="applications" />);
    fireEvent.click(await screen.findByText('Gamma'));
    expect(screen.queryByRole('button', { name: 'Pin to Home' })).toBeNull();
    expect(screen.queryByLabelText('Search alias')).toBeNull();
    expect(screen.getByRole('button', { name: 'Hide' })).toBeDefined();
  });
});
