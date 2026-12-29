// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { FR, FR_KEYWORDS } from '../fr';
import { applyLanguage, localizeQuantity, t, translateMessage } from '../i18n';
import { SETTINGS_PAGES, matchSettingsPages } from '../../launcher/settingsPages';

const sources = import.meta.glob<string>(['/src/**/*.{ts,tsx}', '!/src/**/__tests__/**', '!/src/lib/**'], {
  query: '?raw',
  import: 'default',
  eager: true,
});

/** Every literal text passed to t(...), plus the `label: '…'` texts translated where they are shown. */
function interfaceTexts(): string[] {
  const found = new Set<string>();
  for (const code of Object.values(sources)) {
    for (const [, quoted] of code.matchAll(/(?:\bt\(\s*|\blabel: )('(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*")/g)) {
      found.add(quoted.slice(1, -1).replace(/\\(.)/g, '$1'));
    }
  }
  return [...found];
}

const holes = (text: string) => [...new Set(text.match(/\{\d\}/g) ?? [])].sort();

afterEach(() => applyLanguage('en'));

describe('French interface', () => {
  it('has a translation for every text in the interface', () => {
    const texts = interfaceTexts();
    expect(texts.length).toBeGreaterThan(300);
    expect(texts.filter((text) => !(text in FR))).toEqual([]);
  });

  it('keeps every value of the English text', () => {
    for (const [english, french] of Object.entries(FR)) {
      expect(holes(french), english).toEqual(holes(english));
    }
  });

  it('fills in values, and falls back to English for unknown texts', () => {
    expect(t('Open {0}', 'Firefox')).toBe('Open Firefox');
    applyLanguage('fr');
    expect(t('Open {0}', 'Firefox')).toBe('Ouvrir Firefox');
    expect(t('Something new')).toBe('Something new');
  });

  it('translates finished backend messages, with their values', () => {
    const taken = 'Ctrl+K is already used by another app or reserved by Windows. Your shortcut is still Ctrl+Alt+Space.';
    expect(translateMessage(taken)).toBe(taken);
    applyLanguage('fr');
    expect(translateMessage(taken)).toBe(
      'Ctrl+K est déjà utilisé par une autre application ou réservé par Windows. Votre raccourci reste Ctrl+Alt+Space.'
    );
    expect(translateMessage('This window has been closed.')).toBe('Cette fenêtre a été fermée.');
    expect(translateMessage('Totally unknown.')).toBe('Totally unknown.');
  });

  it('writes numbers and units the French way', () => {
    expect(localizeQuantity('1.5 GB')).toBe('1.5 GB');
    applyLanguage('fr');
    expect(localizeQuantity('1.5 GB')).toBe('1,5 Go');
    expect(localizeQuantity('12 B')).toBe('12 o');
    expect(localizeQuantity('12.5%')).toBe('12,5\u00a0%');
    expect(localizeQuantity('12.5 %')).toBe('12,5 %');
  });

  it('finds Windows pages by French words, with or without accents, and still by English ones', () => {
    applyLanguage('fr');
    const first = (query: string) => matchSettingsPages(query)[0]?.id;
    expect(first('réseau')).toBe('network');
    expect(first('reseau')).toBe('network');
    expect(first('mot de passe')).toBe('sign-in');
    expect(first('bluetooth')).toBe('bluetooth');
    expect(first('sound')).toBe('sound');
    expect(SETTINGS_PAGES.filter((p) => !(p.id in FR_KEYWORDS))).toEqual([]);
  });
});
