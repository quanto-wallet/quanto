// Behaviour: every text colour in tokens.css stays readable (WCAG AA) on the backgrounds it is meant for,
// and reduced motion turns every motion duration off. Reads the real tokens.css.
import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';

const css = readFileSync(new URL('../tokens.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const [base, reduced = ''] = css.split('@media (prefers-reduced-motion: reduce)');
const props = (s: string) => Object.fromEntries([...s.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]));
const t = props(base);

// WCAG 2.2 relative luminance and contrast ratio: https://www.w3.org/TR/WCAG22/#dfn-relative-luminance
type RGB = number[];
const rgb = (name: string): RGB => [1, 3, 5].map((i) => parseInt(t[name].slice(i, i + 2), 16));
const lum = (c: RGB) => {
  const [r, g, b] = c.map((v) => (v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const ratio = (a: RGB, b: RGB) => {
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};
const alpha = Number(t['--frost'].match(/\/\s*([\d.]+)\s*\)/)![1]);
const frostOver = (bg: RGB) => bg.map((v) => 255 * alpha + v * (1 - alpha));

const AA_TEXT = 4.5; // WCAG 2.2 SC 1.4.3
const pairs: [string, string, RGB][] = [
  ['--ink', 'lavender', rgb('--lavender')],
  ['--ink-soft', 'lavender', rgb('--lavender')],
  ['--violet', 'lavender', rgb('--lavender')],
  ['--ink', 'frost over lavender', frostOver(rgb('--lavender'))],
  ['--ink-soft', 'frost over lavender', frostOver(rgb('--lavender'))],
  ['--violet', 'frost over lavender', frostOver(rgb('--lavender'))],
  ['--ink', 'frost over slate', frostOver(rgb('--slate'))],
  ['--ink-soft', 'frost over slate', frostOver(rgb('--slate'))],
  ['--violet', 'frost over slate', frostOver(rgb('--slate'))],
  ['--ink', 'violet-mist', rgb('--violet-mist')],
  ['--on-slate', 'slate', rgb('--slate')],
  ['--on-slate-soft', 'slate', rgb('--slate')],
  ['--violet-soft', 'slate', rgb('--slate')],
  ['--on-violet', 'violet', rgb('--violet')],
];

test.each(pairs)('%s text on %s meets WCAG AA (4.5:1)', (fg, _name, bg) => {
  expect(ratio(rgb(fg), bg)).toBeGreaterThanOrEqual(AA_TEXT);
});

test('motion durations stay micro (120-320 ms) and reduced motion sets every one to 0ms', () => {
  const durs = Object.keys(t).filter((k) => k.startsWith('--dur-'));
  expect(durs.length).toBeGreaterThan(0);
  const off = props(reduced);
  for (const k of durs) {
    expect(parseFloat(t[k]), k).toBeGreaterThanOrEqual(120);
    expect(parseFloat(t[k]), k).toBeLessThanOrEqual(320);
    expect(off[k], `${k} under prefers-reduced-motion`).toBe('0ms');
  }
});
