// The extension shows DECISION.md section 2's honest words exactly; this reads DECISION.md itself.
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { LABEL, LIMITS, TRUE_SENTENCE } from "../lib/words";

const decision = readFileSync(new URL("../../DECISION.md", import.meta.url), "utf8");
const section2 = decision.slice(decision.indexOf("## 2."), decision.indexOf("## 3."));
const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();

it("label, the True sentence and the 6 limits are DECISION.md section 2, word for word", () => {
  expect(LABEL).toBe(/\*\*Label:\*\* "([^"]+)"/.exec(section2)?.[1]);
  expect(TRUE_SENTENCE).toBe(oneLine(/\*\*True:\*\* "([^"]+)"/s.exec(section2)?.[1] ?? ""));
  const box = section2.slice(section2.indexOf("**Not protected"));
  const items = [...box.matchAll(/^\d\. ([\s\S]+?)(?=^\d\. |\n\n|$(?![\s\S]))/gm)].map((m) => oneLine(m[1]!));
  expect(items).toHaveLength(6);
  expect(LIMITS).toEqual(items);
});
