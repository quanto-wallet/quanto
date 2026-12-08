// The repository is public: no file git tracks may name the private tools, hosts or chats it was made with, or a local
// home folder. Every tracked file is read (git ls-files). A binary file (a NUL byte in its first 8,000 bytes, git's own
// rule) is searched too, except for the three-letter word, which random bytes in a picture can spell.
// The patterns are written so that this file does not hold the strings it looks for; a hit names the pattern.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const FRUIT = /ch[e]rry/gi;
const THREE_LETTERS = /\bb[r]b/gi; // any word that starts with them
const BANNED = [
  /bug[-_]?p[a]tcher/gi,
  /ai[b]ugpatch/gi,
  THREE_LETTERS,
  /84\.32\.55\.34/g,
  FRUIT,
  /nano-?g[p]t/gi,
  /\bf[a]ble/gi,
  /\bthe l[e]ad\b/gi,
  /\bthe l[a]ptop\b/gi,
  /\/home\/b[p]/g,
  /\bowner v[i]a\b/gi,
];
// The only allowed place: WinterWallet's own BIP-39 English wordlist, which has the fruit as one of its 2,048 words.
const ALLOWED = new Map([["vendor/winterwallet/core/src/wordlist.txt", [FRUIT]]]);

it("no tracked file names the private tools, hosts or chats the project was made with, or a local home path", () => {
  const files = execFileSync("git", ["-C", ROOT, "ls-files", "-z"], { encoding: "utf8" }).split("\0").filter(Boolean);
  expect(files.length).toBeGreaterThan(100);
  const hits: string[] = [];
  for (const file of files) {
    const path = ROOT + file;
    if (!existsSync(path)) continue; // tracked but deleted in this checkout: nothing to read
    const bytes = readFileSync(path);
    const binary = bytes.subarray(0, 8000).includes(0);
    const text = bytes.toString("latin1");
    for (const re of BANNED) {
      if ((binary && re === THREE_LETTERS) || ALLOWED.get(file)?.includes(re)) continue;
      for (const m of text.matchAll(re)) {
        const where = binary ? `byte ${m.index}` : `line ${text.slice(0, m.index).split("\n").length}`;
        hits.push(`${file} ${where}: ${re}: ${JSON.stringify(text.slice(Math.max(0, m.index! - 30), m.index! + m[0].length + 30))}`);
      }
    }
  }
  if (hits.length) console.log(`${hits.length} hits:\n${hits.join("\n")}`);
  expect(hits).toEqual([]);
});
