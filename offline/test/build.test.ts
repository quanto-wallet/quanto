// The offline file's build (offline/build.mjs): the same code gives the same bytes (so anyone can rebuild it and compare its sha256
// with the published one), and the agreed CSP comes first in <head>, before any script or style can run. That nothing is fetched
// is offline/e2e's test (the file in Chromium, every request counted).
import { expect, it } from "vitest";
import { buildOffline } from "../build.mjs";

/** The CSP agreed for the file (the v0.1.4 plan, part B), word for word. */
const AGREED = "default-src 'none'; script-src 'unsafe-inline' 'wasm-unsafe-eval'; style-src 'unsafe-inline'; img-src data:";

it("two builds give the same bytes", async () => {
  const [a, b] = [await buildOffline(), await buildOffline()];
  expect(a.sha256).toMatch(/^[0-9a-f]{64}$/);
  expect(b.sha256).toBe(a.sha256);
  expect(b.html === a.html).toBe(true);
}, 120_000);

it("the agreed CSP is a meta tag before every style and script; the file names no other file and holds no audit word", async () => {
  const { html } = await buildOffline();
  const head = html.slice(0, html.indexOf("</head>"));
  const csp = [...head.matchAll(/<meta http-equiv="Content-Security-Policy" content="([^"]*)">/g)];
  expect(csp.map((m) => m[1])).toEqual([AGREED]);
  const at = csp[0]!.index!;
  expect(at).toBeLessThan(html.indexOf("<style"));
  expect(at).toBeLessThan(html.indexOf("<script"));
  // The page around the inline style's and script's own text: no tag that loads another file.
  const styleOpen = html.indexOf("<style>") + "<style>".length;
  const styleClose = html.indexOf("</style>");
  const scriptOpen = html.indexOf("<script>", styleClose) + "<script>".length;
  const scriptClose = html.lastIndexOf("</script>");
  const page = html.slice(0, styleOpen) + html.slice(styleClose, scriptOpen) + html.slice(scriptClose);
  expect(page).toContain("<div id=\"root\"></div>");
  expect(page).not.toMatch(/<(link|iframe|object|embed|base|img)\b|\bsrc=|\bhref=/i);
  expect(html).not.toMatch(/audit/i);
}, 120_000);
