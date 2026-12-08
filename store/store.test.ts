// The Chrome Web Store texts and images (store/) against what they describe. The name and summary are the mainnet
// manifest's (the store reads them from the zip, so a listing that says otherwise is wrong); the "Good to know" tips and
// the True sentence are the extension's, word for word; every manifest permission has its justification; no store text
// uses the words the project keeps out of public text; and the images are the sizes the store takes
// (developer.chrome.com/docs/webstore/images, read 8 Dec 2026: screenshots 1280 x 800, small promo tile 440 x 280,
// marquee 1400 x 560, store icon 128 x 128 with the art in the middle 96 x 96 and 16 transparent pixels on every side).
import { readdirSync, readFileSync } from "node:fs";
import { inflateSync } from "node:zlib";
import { afterEach, expect, it, vi } from "vitest";
import { MAINNET_LIMITS, TRUE_SENTENCE } from "../extension/lib/words";

const read = (name: string) => readFileSync(new URL(name, import.meta.url), "utf8");
const listing = read("listing.md");
const permissions = read("permissions.md");
/** The text block under a heading: the first ```text fence in the section "## <heading>" or "### <heading>", before the next heading. */
const block = (md: string, heading: string) => {
  const at = md.search(new RegExp(`^#{2,3} ${heading}$`, "m"));
  if (at < 0) return null;
  const section = md.slice(at).replace(/^.*\n/, "");
  const end = section.search(/^#{2,3} /m);
  return /```text\n([\s\S]*?)\n```/.exec(end < 0 ? section : section.slice(0, end))?.[1] ?? null;
};

type Manifest = { name: string; description: string; permissions: string[]; host_permissions?: unknown; content_scripts?: unknown };
async function mainnetManifest(): Promise<Manifest> {
  vi.stubEnv("WXT_NETWORK", "mainnet");
  vi.stubEnv("WXT_MAINNET_RPC", "");
  vi.stubEnv("WXT_PRACTICE_RPC", "");
  vi.resetModules();
  return ((await import("../extension/wxt.config")).default as { manifest: Manifest }).manifest;
}
afterEach(() => void vi.unstubAllEnvs());

it("the listing's name and summary are the mainnet manifest's name and description, and the summary fits the store's 132 characters", async () => {
  const manifest = await mainnetManifest();
  expect(block(listing, "Name")).toBe(manifest.name);
  expect(block(listing, "Summary")).toBe(manifest.description);
  expect(manifest.description.length).toBeLessThanOrEqual(132);
});

it("the description gives the mainnet \"Good to know\" tips and the True sentence word for word, and the single purpose is the one chosen", () => {
  const description = block(listing, "Description") ?? "";
  for (const [i, tip] of MAINNET_LIMITS.entries()) expect(description).toContain(`${i + 1}. ${tip}`);
  expect(description).toContain(TRUE_SENTENCE);
  expect(block(listing, "Single purpose \\(Privacy tab\\)")).toBe("A Solana wallet with a quantum-resistant vault");
  expect(block(permissions, "Single purpose")).toBe("A Solana wallet with a quantum-resistant vault");
});

it("every permission in the mainnet manifest has its justification, and the manifest asks for no host access", async () => {
  const manifest = await mainnetManifest();
  expect(manifest.permissions.length).toBeGreaterThan(0);
  for (const permission of manifest.permissions) expect(block(permissions, permission)?.length ?? 0, permission).toBeGreaterThan(100);
  expect(manifest.host_permissions).toBeUndefined();
  expect(manifest.content_scripts).toBeUndefined();
});

it("no store text has an audit word, a cap, an overclaim, the name spelled 2048-bit, or another wallet's name", () => {
  const banned = [
    /audit/i,
    /\bcap(s|ped)?\b/i,
    /quantum[- ]?(safe|proof)/i,
    /2048-bit/i,
    /\b(phantom|solflare|backpack|metamask|trust ?wallet|exodus|coinbase|ledger|glow|okx|rabby|brave wallet)\b/i,
  ];
  for (const name of ["listing.md", "permissions.md", "README.md"]) {
    const text = read(name);
    for (const re of banned) expect(re.exec(text)?.[0], `${name}: ${re}`).toBeUndefined();
  }
});

/** A PNG's width, height and colour type (2: RGB, 6: RGBA), from its header. */
const header = (png: Buffer) => ({ width: png.readUInt32BE(16), height: png.readUInt32BE(20), colour: png[25] });
/** The alpha of every pixel of an 8-bit RGBA PNG that is not interlaced. */
function alphas(png: Buffer): number[][] {
  const { width, height } = header(png);
  const idat: Buffer[] = [];
  for (let at = 8; at < png.length; ) {
    const length = png.readUInt32BE(at);
    if (png.toString("latin1", at + 4, at + 8) === "IDAT") idat.push(png.subarray(at + 8, at + 8 + length));
    at += 12 + length;
  }
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * 4;
  const rows: Buffer[] = [];
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)]!;
    const row = Buffer.from(raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)));
    const up = rows[y - 1] ?? Buffer.alloc(stride);
    for (let i = 0; i < stride; i++) {
      const a = i >= 4 ? row[i - 4]! : 0, b = up[i]!, c = i >= 4 ? up[i - 4]! : 0;
      const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
      const add = [0, a, b, (a + b) >> 1, pa <= pb && pa <= pc ? a : pb <= pc ? b : c][filter]!;
      row[i] = (row[i]! + add) & 0xff;
    }
    rows.push(row);
  }
  return rows.map((row) => Array.from({ length: width }, (_, x) => row[x * 4 + 3]!));
}

it("the images are the sizes the store takes: 3 to 5 screenshots and two promo tiles with no alpha, and the icon's art inside a 16 px transparent border", () => {
  const image = (name: string) => readFileSync(new URL(`images/${name}`, import.meta.url));
  const names = readdirSync(new URL("images/", import.meta.url));
  const shots = names.filter((n) => /^screenshot-\d-[\w-]+\.png$/.test(n));
  expect(shots.length).toBeGreaterThanOrEqual(3);
  expect(shots.length).toBeLessThanOrEqual(5);
  for (const name of shots) expect(header(image(name)), name).toEqual({ width: 1280, height: 800, colour: 2 });
  expect(header(image("small-promo-440x280.png"))).toEqual({ width: 440, height: 280, colour: 2 });
  expect(header(image("marquee-1400x560.png"))).toEqual({ width: 1400, height: 560, colour: 2 });
  const icon = image("store-icon-128.png");
  expect(header(icon)).toEqual({ width: 128, height: 128, colour: 6 });
  const a = alphas(icon);
  const border = a.flatMap((row, y) => row.filter((_, x) => x < 16 || y < 16 || x >= 112 || y >= 112));
  expect(border.filter((v) => v !== 0)).toEqual([]);
  // The art reaches the 96 x 96 box on all four sides (it is not drawn smaller).
  expect([a[16]!.some((v) => v > 0), a[111]!.some((v) => v > 0), a.some((r) => r[16]! > 0), a.some((r) => r[111]! > 0)]).toEqual([true, true, true, true]);
});
