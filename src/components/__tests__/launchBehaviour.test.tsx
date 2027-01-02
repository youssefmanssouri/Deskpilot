// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, act } from '@testing-library/react';
import * as tauriCore from '@tauri-apps/api/core';
import { ApplicationCatalog } from '../ApplicationCatalog';
import { canLaunch } from '../launchPolicy';
import { describeLaunchError } from '../launchErrorDescription';
import { shortenPathMiddle } from '../formatPath';
import type { ApplicationDto } from '../../lib/ipc';

// The answers below are in the order of the requests they are about. Open windows have their own test.
vi.mock('../../lib/openApps', async (original) => ({
  ...(await original<typeof import('../../lib/openApps')>()),
  useOpenApps: () => ({ openApps: new Map(), look: () => {} }),
}));
vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(),
}));

// These tests answer calls in order, so the ones for sizes and updates must stay out of the way.
vi.mock('../useAppFacts', () => {
  const facts = { details: new Map(), screenTime: null, updates: new Map(), otherUpdates: [], updatingId: null, uninstallingId: null, uninstalled: null };
  return { useAppFacts: () => facts };
});

const apps: ApplicationDto[] = [
  {
    id: 'app_00000000000000000000000000000011',
    displayName: 'Legacy Utility',
    publisher: 'Acme Corp',
    sources: ['Registry (HKLM 32-bit)'],
    availability: 'Unverified',
    isInstalled: true,
  },
  {
    id: 'app_00000000000000000000000000000012',
    displayName: 'Visual Studio Code',
    publisher: 'Microsoft Corporation',
    version: '1.95.0',
    sources: ['Registry (HKCU User)'],
    availability: 'Available',
    isInstalled: true,
  },
];

const launchCalls = () =>
  vi.mocked(tauriCore.invoke).mock.calls.filter(([cmd]) => cmd === 'launch_application');

describe('launch policy', () => {
  it('allows only applications the backend would open', () => {
    expect(canLaunch({ availability: 'Available' })).toBe(true);
    expect(canLaunch({ availability: 'Unverified' })).toBe(false);
    expect(canLaunch({ availability: 'IncompleteMetadata' })).toBe(false);
    expect(canLaunch({ availability: 'MissingTarget' })).toBe(false);
  });
});

describe('describeLaunchError', () => {
  it('maps each sanitized error category to its own guidance', () => {
    expect(describeLaunchError('PERMISSION_DENIED').title).toMatch(/blocked/i);
    expect(describeLaunchError('NOT_FOUND').title).toMatch(/could not be found/i);
    expect(describeLaunchError('UNAVAILABLE').title).toMatch(/could not be found/i);
    expect(describeLaunchError('INVALID_INPUT').title).toMatch(/cannot be launched safely/i);
  });

  it('falls back to a generic message for unknown or missing codes', () => {
    expect(describeLaunchError('OPERATION_FAILED').title).toBe('Windows could not start this app');
    expect(describeLaunchError(undefined).title).toBe('Windows could not start this app');
  });
});

describe('shortenPathMiddle', () => {
  it('keeps the drive and the last two segments of a long path', () => {
    expect(
      shortenPathMiddle('C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe')
    ).toBe('C:\\…\\Application\\chrome.exe');
  });

  it('leaves short paths unchanged', () => {
    expect(shortenPathMiddle('C:\\Windows\\explorer.exe')).toBe('C:\\Windows\\explorer.exe');
    expect(shortenPathMiddle('C:\\Programs\\VSCode\\Code.exe')).toBe(
      'C:\\Programs\\VSCode\\Code.exe'
    );
  });
});

describe('ApplicationCatalog launch behaviour', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it('does not launch an unverified selection on Enter, and never falls back to another app', () => {
    render(<ApplicationCatalog initialApplications={apps} autoDiscover={false} />);
    const search = screen.getByRole('searchbox', { name: /search applications/i });

    // First (selected) app is Unverified; a verified app is also in the list.
    fireEvent.keyDown(search, { key: 'Enter' });

    expect(launchCalls()).toHaveLength(0);
    expect(screen.getByText(/found no program to open for it/i)).toBeDefined();
  });

  it('does not launch an unverified app when Enter is pressed on its focused card', () => {
    render(<ApplicationCatalog initialApplications={apps} autoDiscover={false} />);
    const card = screen.getByTestId(`app-card-${apps[0].id}`);

    fireEvent.keyDown(card, { key: 'Enter' });

    expect(launchCalls()).toHaveLength(0);
  });

  it('does not offer to open an app the backend would refuse', () => {
    render(<ApplicationCatalog initialApplications={apps} autoDiscover={false} />);
    const open = screen.getByRole('button', { name: `Open ${apps[0].displayName}` });
    expect((open as HTMLButtonElement).disabled).toBe(true);
  });

  it('shows the failure reason inline, keeps it visible, and retries from the panel', async () => {
    vi.useFakeTimers();
    vi.mocked(tauriCore.invoke).mockRejectedValueOnce({
      code: 'PERMISSION_DENIED',
      message: 'Access to execute target binary was denied by the operating system.',
    });
    render(<ApplicationCatalog initialApplications={apps} autoDiscover={false} />);

    // Select the verified app and launch it with Enter.
    const search = screen.getByRole('searchbox', { name: /search applications/i });
    fireEvent.change(search, { target: { value: 'visual' } });
    await act(async () => {
      fireEvent.keyDown(search, { key: 'Enter' });
    });

    const panel = screen.getByTestId('launch-error-panel');
    expect(panel.getAttribute('role')).toBe('alert');
    expect(panel.textContent).toContain('Windows or DeskPilot blocked this launch');
    expect(panel.textContent).toContain('denied by the operating system');

    // The explanation must not disappear on its own.
    act(() => {
      vi.advanceTimersByTime(10_000);
    });
    expect(screen.getByTestId('launch-error-panel')).toBeDefined();

    // "Try again" launches the same application again.
    vi.mocked(tauriCore.invoke).mockResolvedValueOnce({
      applicationId: apps[1].id,
      processId: 5151,
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /try opening visual studio code again/i }));
    });
    expect(launchCalls()).toHaveLength(2);
    expect(launchCalls()[1][1]).toEqual({ applicationId: apps[1].id });
    expect(screen.queryByTestId('launch-error-panel')).toBeNull();
  });
});
