// Protects Home's balance refresh (extension/lib/visible.ts, run by the popup's Home in entrypoints/popup/App.tsx, which is also the
// web wallet's): every 5 s while the page is visible, as it always was; nothing while the page is hidden (the web wallet in a
// background tab or a minimised window), so a page nobody sees does not keep asking the public RPC; once at once when it is shown
// again, then every 5 s. The stand-in document behaves as the HTML standard's page visibility says: document.visibilityState is
// "visible" or "hidden", and a "visibilitychange" event fires at the document when it changes. The extension's popup is visible
// whenever it is open (it closes when it loses the focus), so it only ever sees the visible case.
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const S = 1_000;
/** This test's page (a new one for each test, so one that fails leaves nothing running for the next). */
let page: EventTarget & { visibilityState: DocumentVisibilityState };
const show = (state: DocumentVisibilityState) => {
  page.visibilityState = state;
  page.dispatchEvent(new Event("visibilitychange"));
};
const refreshes = vi.fn();
const start = async () => (await import("../lib/visible")).everyWhileVisible(refreshes, 5 * S);

beforeEach(() => {
  vi.useFakeTimers();
  page = Object.assign(new EventTarget(), { visibilityState: "visible" as DocumentVisibilityState });
  vi.stubGlobal("document", page);
  refreshes.mockClear();
});
afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("visible: a refresh every 5 s, the first 5 s after Home opens (12 in a minute), as the popup always did", async () => {
  const stop = await start();
  await vi.advanceTimersByTimeAsync(4_999);
  expect(refreshes).toHaveBeenCalledTimes(0);
  await vi.advanceTimersByTimeAsync(1);
  expect(refreshes).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(55 * S);
  expect(refreshes).toHaveBeenCalledTimes(12);
  stop();
});

it("hidden: no refresh for a whole minute (the old timer made 12); shown again: one refresh at once, then every 5 s", async () => {
  const stop = await start();
  await vi.advanceTimersByTimeAsync(7 * S);
  expect(refreshes).toHaveBeenCalledTimes(1);
  show("hidden");
  await vi.advanceTimersByTimeAsync(60 * S);
  expect(refreshes).toHaveBeenCalledTimes(1);
  show("visible");
  expect(refreshes).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(4_999);
  expect(refreshes).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(1);
  expect(refreshes).toHaveBeenCalledTimes(3);
  stop();
});

it("Home opened while the page is hidden: no refresh until it is shown, then one at once", async () => {
  page.visibilityState = "hidden";
  const stop = await start();
  await vi.advanceTimersByTimeAsync(30 * S);
  expect(refreshes).toHaveBeenCalledTimes(0);
  show("visible");
  expect(refreshes).toHaveBeenCalledTimes(1);
  stop();
});

it("Home closed: no refresh after it, even when the page is hidden and shown again", async () => {
  const stop = await start();
  await vi.advanceTimersByTimeAsync(5 * S);
  expect(refreshes).toHaveBeenCalledTimes(1);
  stop();
  show("hidden");
  show("visible");
  await vi.advanceTimersByTimeAsync(30 * S);
  expect(refreshes).toHaveBeenCalledTimes(1);
});
