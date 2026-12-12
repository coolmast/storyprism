// Mechanical UI rules from docs/ui-style-guide.md. Run: npm run ui-rules --workspace web
//  1. No hard-coded colours (hex, rgb(), rgba(), hsl()) in web/src outside theme.css.
//     A line that really needs one (a shadow, a backdrop) carries "ui-rules-ok" in a comment.
//  2. Every i18n key exists in en, de and da.
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const root = new URL("../src", import.meta.url).pathname;
const problems = [];

const walk = (dir) =>
  readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });

const COLOUR = /(?<![&\w])#[0-9a-fA-F]{3,8}\b|\b(?:rgba?|hsla?)\(/;
for (const file of walk(root).filter((f) => /\.(css|jsx?)$/.test(f))) {
  if (file.endsWith("theme.css")) continue;
  readFileSync(file, "utf8").split("\n").forEach((line, i) => {
    if (COLOUR.test(line) && !line.includes("ui-rules-ok") && !/^\s*(\/\/|\/\*|\*)/.test(line))
      problems.push(`${relative(root, file)}:${i + 1}: hard-coded colour, use a token from theme.css: ${line.trim()}`);
  });
}

const src = readFileSync(join(root, "i18n.jsx"), "utf8").split("\n");
const keys = { en: new Set(), de: new Set(), da: new Set() };
let lang = null;
for (const line of src) {
  const m = /^  (en|de|da): \{/.exec(line);
  if (m) lang = m[1];
  else if (/^  \},/.test(line)) lang = null;
  else if (lang) {
    const k = /^    ([A-Za-z0-9_]+):/.exec(line);
    if (k) keys[lang].add(k[1]);
  }
}
for (const l of Object.keys(keys))
  for (const k of keys.en)
    if (!keys[l].has(k)) problems.push(`i18n.jsx: key "${k}" is missing in "${l}"`);
for (const l of ["de", "da"])
  for (const k of keys[l]) if (!keys.en.has(k)) problems.push(`i18n.jsx: key "${k}" in "${l}" is missing in "en"`);

if (problems.length) {
  console.error(problems.join("\n") + `\n\n${problems.length} UI rule problem(s). See docs/ui-style-guide.md`);
  process.exit(1);
}
console.log(`UI rules ok (${keys.en.size} strings x 3 languages, no stray colours).`);
