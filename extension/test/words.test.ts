// The extension shows DECISION.md section 2's honest words exactly; this reads DECISION.md itself.
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { LABEL, LIMITS, LIMITS_TITLE, MAINNET_LIMITS, TRUE_SENTENCE } from "../lib/words";

const decision = readFileSync(new URL("../../DECISION.md", import.meta.url), "utf8");
const section2 = decision.slice(decision.indexOf("## 2."), decision.indexOf("## 3."));
const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();
const box = section2.slice(section2.indexOf("**Good to know"));
const items = [...box.matchAll(/^\d\. ([\s\S]+?)(?=^\d\. |\n\n|$(?![\s\S]))/gm)].map((m) => oneLine(m[1]!));
/** The two lines that left the limits box on both networks (8 Dec 2026). */
const GONE = ["This is real SOL", "Solana's network itself"];

it("label, the True sentence and the 5 limits are DECISION.md section 2, word for word", () => {
  expect(LABEL).toBe(/\*\*Label:\*\* "([^"]+)"/.exec(section2)?.[1]);
  expect(TRUE_SENTENCE).toBe(oneLine(/\*\*True:\*\* "([^"]+)"/s.exec(section2)?.[1] ?? ""));
  expect(items).toHaveLength(5);
  expect(LIMITS).toEqual(items);
});

it("mainnet's limits box is the limits DECISION.md section 2 names for mainnet (1, 2, 4 and 5), in order; neither box has the two removed lines", () => {
  const named = /mainnet shows ([\d, and]+):/.exec(box)?.[1];
  expect(named).toBe("1, 2, 4 and 5");
  const numbers = named!.split(/, | and /).map(Number);
  expect(MAINNET_LIMITS).toEqual(numbers.map((n) => items[n - 1]));
  for (const line of [...LIMITS, ...MAINNET_LIMITS]) for (const gone of GONE) expect(line).not.toContain(gone);
});

it("the box's heading is DECISION.md section 2's, \"Good to know\" (it was \"Not protected\")", () => {
  expect(/^\*\*(.+?) - shown/m.exec(box)?.[1]).toBe("Good to know");
  expect(LIMITS_TITLE).toBe("Good to know");
});
