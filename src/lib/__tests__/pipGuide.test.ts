import { describe, expect, it } from 'vitest';
import { FIRST_QUESTIONS, GUIDE, searchGuide } from '../pipGuide';

describe('Pip’s guide', () => {
  it('has every text in both languages and every id once', () => {
    expect(new Set(GUIDE.map((t) => t.id)).size).toBe(GUIDE.length);
    for (const t of GUIDE) for (const text of [t.question, t.answer, ...(t.steps ?? [])]) expect(text.every((s) => s.trim()), t.id).toBe(true);
    for (const id of FIRST_QUESTIONS) expect(GUIDE.some((t) => t.id === id)).toBe(true);
  });

  it('answers its own questions', () => {
    for (const t of GUIDE) for (const q of t.question) expect(searchGuide(q)[0]?.id, q).toBe(t.id);
  });

  it.each([
    ['how can i clean my disk', 'free-space'],
    ['my laptop is so slow', 'slow-pc'],
    ['is there a virus on my computer', 'virus-check'],
    ['dark mode', 'theme'],
    ['the shortcut is not working', 'shortcut'],
    ['how to uninstal a program', 'uninstall-app'],
    ['remove deskpilot', 'remove-deskpilot'],
    ['do you spy on me', 'privacy'],
    ['will you close my apps automatically', 'close-unused'],
    ['where is what I copied', 'clipboard'],
    ['mon pc rame', 'slow-pc'],
    ['comment nettoyer mon disque', 'free-space'],
    ['mode sombre', 'theme'],
    ['mon fichier est infecté', 'virus-check'],
    ['changer la langue en francais', 'language'],
    ['desinstaler une application', 'uninstall-app'],
  ])('understands “%s”', (question, id) => {
    expect(searchGuide(question)[0]?.id).toBe(id);
  });

  it.each(['what is the weather in paris', 'write me a poem about cats', 'the', '', '???', 'recette de couscous'])('does not guess for “%s”', (question) => {
    expect(searchGuide(question)).toEqual([]);
  });
});
