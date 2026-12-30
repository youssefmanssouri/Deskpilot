// Writes src/launcher/emoji.json from the "emojibase-data" package (MIT, see NOTICES.md):
//   npm pack emojibase-data && tar xzf emojibase-data-*.tgz
//   node scripts/build-emoji.mjs package
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const folder = process.argv[2];
const read = (language) => JSON.parse(readFileSync(join(folder, language, 'data.json'), 'utf8'));
const french = new Map(read('fr').map((e) => [e.hexcode, e]));
const COMPONENTS = 2;
const FLAGS = 9;
// Windows draws no country flags, only these.
const OTHER_FLAGS = ['🏁', '🚩', '🎌', '🏴', '🏳️', '🏳️‍🌈', '🏳️‍⚧️', '🏴‍☠️'];

const entries = read('en')
  .filter((e) => e.group !== undefined && e.group !== COMPONENTS)
  .filter((e) => e.group !== FLAGS || OTHER_FLAGS.includes(e.emoji))
  // Keycaps such as 1️⃣ contain ordinary digits.
  .filter((e) => !/[0-9#*]/.test(e.emoji))
  .sort((a, b) => a.order - b.order)
  .map((e) => {
    const fr = french.get(e.hexcode);
    const words = (entry) => (entry.tags ?? []).join(' ');
    // Windows 10 has every emoji up to version 12.
    const recent = e.version > 12;
    return [e.emoji, e.label, words(e), fr.label, words(fr), ...(recent ? [1] : [])];
  });
writeFileSync(new URL('../src/launcher/emoji.json', import.meta.url), `[\n${entries.map((e) => JSON.stringify(e)).join(',\n')}\n]\n`);
console.log(`${entries.length} emoji`);
