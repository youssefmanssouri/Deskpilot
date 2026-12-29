import { describe, it, expect } from 'vitest';
import {
  countLaunches,
  foldText,
  fuzzySpan,
  matchApplication,
  MatchTier,
  nameWords,
  rankApplications,
} from '../appSearch';
import type { ApplicationDto } from '../../lib/ipc';

const app = (id: string, displayName: string, publisher?: string | null): ApplicationDto => ({
  id,
  displayName,
  publisher: publisher ?? undefined,
  sources: ['Start Menu (Common)'],
  availability: 'Available',
  isInstalled: true,
});

// Realistic catalog, in the backend's name order.
const catalog: ApplicationDto[] = [
  app('calc', 'Calculator', null),
  app('code', 'Visual Studio Code', 'Microsoft Corporation'),
  app('vs', 'Visual Studio 2022', 'Microsoft Corporation'),
  app('chrome', 'Google Chrome', 'Google LLC'),
  app('firefox', 'Mozilla Firefox', 'Mozilla'),
  app('notepad', 'Notepad', null),
  app('npp', 'Notepad++', 'Notepad++ Team'),
  app('obs', 'OBS Studio', 'OBS Project'),
  app('paint', 'Paint', null),
  app('pwsh', 'PowerShell 7', 'Microsoft Corporation'),
  app('settings', 'Settings', null),
  app('terminal', 'Terminal', null),
  app('word', 'Word', 'Microsoft Corporation'),
  app('excel', 'Excel', 'Microsoft Corporation'),
  app('ps', 'Adobe Photoshop 2025', 'Adobe'),
  app('teams', 'Microsoft Teams', 'Microsoft Corporation'),
  app('cafe', 'Café Manager', 'Ünïcode Labs'),
  app('vlc', 'VLC media player', 'VideoLAN'),
];

const ids = (query: string, counts?: Map<string, number>) =>
  rankApplications(catalog, query, counts).map((a) => a.id);

describe('text helpers', () => {
  it('folds case and accents', () => {
    expect(foldText('Café ÜBER')).toBe('cafe uber');
  });

  it('splits words on spaces, punctuation and camelCase', () => {
    expect(nameWords('Visual Studio Code')).toEqual(['visual', 'studio', 'code']);
    expect(nameWords('PowerShell 7')).toEqual(['power', 'shell', '7']);
    expect(nameWords('Notepad++')).toEqual(['notepad']);
  });

  it('finds the tightest in-order window', () => {
    expect(fuzzySpan('visualstudiocode', 'vsc')).toBe(13);
    expect(fuzzySpan('calculator', 'clc')).toBe(4);
    expect(fuzzySpan('paint', 'xyz')).toBeNull();
  });
});

describe('rankApplications golden cases', () => {
  it('ranks exact, then prefix, then word prefix', () => {
    expect(ids('notepad')).toEqual(['notepad', 'npp']);
    expect(ids('studio')).toEqual(['code', 'vs', 'obs']);
    expect(ids('code')[0]).toBe('code');
  });

  it('matches acronyms', () => {
    expect(ids('vsc')[0]).toBe('code');
    expect(ids('vs')).toEqual(['code', 'vs']); // both acronym matches: input order
  });

  it('matches camelCase words and accents', () => {
    expect(ids('shell')).toEqual(['pwsh']);
    expect(ids('cafe')).toEqual(['cafe']);
    expect(ids('UNICODE')).toEqual(['cafe']); // publisher, accent-folded
  });

  it('uses fuzzy matching only for 3+ letters and tight spans', () => {
    expect(ids('clc')).toEqual(['calc']);
    expect(ids('tml')).toEqual(['terminal']);
    // Two letters never fuzzy-match: "tr" is not a prefix, word prefix, acronym or substring.
    expect(ids('tr')).toEqual([]);
    // Letters spread too far apart are rejected instead of returning noise.
    expect(ids('vpr')).toEqual([]);
  });

  it('uses fuzzy matches only when nothing matches directly (real runner catalog cases)', () => {
    const real: ApplicationDto[] = [
      app('fe', 'File Explorer'),
      app('ff', 'Firefox'),
      app('vsto', 'Microsoft Visual Studio 2010 Tools for Office Runtime (x64)', 'Microsoft Corporation'),
      app('wdf', 'Windows Defender Firewall with Advanced Security'),
      app('fonts', 'vs_CoreEditorFonts', 'Microsoft Corporation'),
    ];
    // "fire": direct matches exist, so the scattered-letter matches are dropped.
    expect(rankApplications(real, 'fire').map((a) => a.id)).toEqual(['ff', 'wdf']);
    // "vsc": no direct match on this catalog, so the fuzzy fallback still answers,
    // tightest span first.
    expect(rankApplications(real, 'vsc').map((a) => a.id)[0]).toBe('fonts');
  });

  it('never lets a fuzzy match outrank a name match', () => {
    const r = ids('pai');
    expect(r[0]).toBe('paint');
  });

  it('puts publisher matches after every name match', () => {
    const r = ids('microsoft');
    expect(r[0]).toBe('teams'); // name prefix
    expect(r.slice(1)).toEqual(['code', 'vs', 'pwsh', 'word', 'excel']); // publisher, input order
  });

  it('returns nothing for unrelated text and everything for an empty query', () => {
    expect(ids('zzzz')).toEqual([]);
    expect(rankApplications(catalog, '   ')).toBe(catalog);
  });

  it('breaks ties by launch count, then by input order, without crossing tiers', () => {
    const counts = countLaunches([
      { applicationId: 'word', launchCount: 1 },
      { applicationId: 'excel', launchCount: 2 },
    ]);
    // Within the publisher tier Excel (2 launches) comes before Word (1) before the rest.
    expect(ids('microsoft', counts)).toEqual(['teams', 'excel', 'word', 'code', 'vs', 'pwsh']);
    // A frequently launched fuzzy match still stays below a prefix match.
    expect(ids('not', new Map([['npp', 99]]))).toEqual(['npp', 'notepad']);
  });

  it('puts an exact alias first, even above an exact name, and an alias prefix with name prefixes', () => {
    const aliases = new Map([['ps', 'word'], ['pwsh', 'psh']]);
    const search = (q: string) => rankApplications(catalog, q, undefined, aliases).map((a) => a.id);
    expect(search('word').slice(0, 2)).toEqual(['ps', 'word']);
    expect(search('PSH')).toEqual(['pwsh']);
    expect(search('ps')).toEqual(['pwsh']);
  });

  it('is stable and does not mutate its input', () => {
    const copy = [...catalog];
    expect(ids('o')).toEqual(ids('o'));
    expect(catalog).toEqual(copy);
  });

  it('reports the tier of a match', () => {
    expect(matchApplication(catalog[1], 'vsc')?.tier).toBe(MatchTier.Acronym);
    expect(matchApplication(catalog[0], 'clc')?.tier).toBe(MatchTier.Fuzzy);
  });
});

describe('search performance', () => {
  it('ranks 500 apps for 100 queries well within one frame per query', () => {
    const big: ApplicationDto[] = Array.from({ length: 500 }, (_, i) =>
      app(`a${i}`, `${['Visual', 'Google', 'Adobe', 'Microsoft', 'Open'][i % 5]} App ${i} Studio`, 'Vendor')
    );
    const queries = Array.from({ length: 100 }, (_, i) => ['vis', 'gas', 'studio', 'app 4', 'osa'][i % 5]);
    const start = performance.now();
    for (const q of queries) rankApplications(big, q);
    const perQuery = (performance.now() - start) / queries.length;
    // Generous bound for slow CI machines; typical is well under 1 ms.
    expect(perQuery).toBeLessThan(16);
  });
});
