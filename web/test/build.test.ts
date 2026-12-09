// Protects the web wallet's build (web/build.mjs): reproducible (two builds into two different folders give the same bytes, so a
// rebuild from the public source can be compared with what a site serves), sha256sums.txt lists every other file with its right
// sha256 (`sha256sum -c` works inside the folder), the page has its Content-Security-Policy as the first thing after <meta charset>
// and holds no inline script or style (the policy allows neither), and no extension-only code (chrome.runtime, chrome.storage, WXT)
// is in the script: the two swapped files (api.ts, platform.ts) are the page's own.
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { buildWeb } from "../build.mjs";
import { pageCsp } from "../csp.mjs";

const temp = mkdtempSync(join(tmpdir(), "quanto-web-build-"));
const first = join(temp, "first");
const second = join(temp, "elsewhere", "second");
let built: Awaited<ReturnType<typeof buildWeb>>[];

beforeAll(async () => {
  built = [await buildWeb({ network: "devnet", outDir: first }), await buildWeb({ network: "devnet", outDir: second })];
}, 120_000);
afterAll(() => rmSync(temp, { recursive: true, force: true }));

const sha256 = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

it("two builds of the same commit and settings, into two folders, give the same files, byte for byte", () => {
  const [a, b] = built;
  expect(a!.files.length).toBeGreaterThan(3);
  expect(b!.files).toEqual(a!.files);
  for (const f of a!.files) expect(sha256(readFileSync(join(second, f.path)))).toBe(sha256(readFileSync(join(first, f.path))));
});

it("sha256sums.txt lists every other file, sorted, each with its sha256, in sha256sum's format", () => {
  const { files } = built[0]!;
  const lines = readFileSync(join(first, "sha256sums.txt"), "utf8").split("\n");
  expect(lines.pop()).toBe("");
  const others = files.filter((f) => f.path !== "sha256sums.txt");
  expect(lines).toEqual(others.map((f) => `${sha256(readFileSync(join(first, f.path)))}  ${f.path}`));
  expect(others.map((f) => f.path)).toEqual([...others.map((f) => f.path)].sort());
  expect(others.map((f) => f.path)).toContain("index.html");
  expect(others.some((f) => f.path.startsWith("assets/") && f.path.endsWith(".wasm"))).toBe(true);
});

it("index.html: the Content-Security-Policy first after <meta charset>, no inline script or style, scripts and styles only from /app/", () => {
  const html = readFileSync(join(first, "index.html"), "utf8");
  const head = html.slice(html.indexOf("<head>") + "<head>".length).trim();
  expect(head.startsWith(`<meta charset="UTF-8" />\n    <meta http-equiv="Content-Security-Policy" content="${pageCsp("https://api.devnet.solana.com")}" />`)).toBe(true);
  expect(built[0]!.csp).toBe(pageCsp("https://api.devnet.solana.com"));
  expect(html).toContain("<title>Quanto</title>");
  for (const script of html.match(/<script\b[^>]*>[\s\S]*?<\/script>/g) ?? []) expect(script).toMatch(/^<script type="module" crossorigin src="\/app\/assets\/[^"]+\.js"><\/script>$/);
  expect(html).not.toMatch(/<style|\sstyle=|\son[a-z]+=/i);
  for (const link of html.match(/<link\b[^>]*>/g) ?? []) expect(link).toMatch(/href="\/app\/assets\//);
});

it("the script holds no extension-only code: no chrome.runtime, no chrome.storage, nothing of WXT", () => {
  const js = built[0]!.files.filter((f) => f.path.endsWith(".js"));
  expect(js.length).toBe(1);
  const text = readFileSync(join(first, js[0]!.path), "utf8");
  for (const word of ["chrome.runtime", "chrome.storage", "wxt"]) expect(text).not.toContain(word);
});
