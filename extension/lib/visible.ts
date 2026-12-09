// Home's balance refresh (entrypoints/popup/App.tsx, which is also the web wallet's): every `ms` while the page is visible, nothing
// while it is hidden (document.visibilityState "hidden": the web wallet in a background tab or a minimised window), so a page nobody
// sees does not keep asking the RPC; when it is shown again, `fn` once at once and every `ms` from then. The extension's popup is
// visible whenever it is open (Chrome closes it when it loses the focus), so there it is every `ms`, as before.
// An extension wallet page left on Home in a hidden tab may lock after about 30 s, because Home's refresh no longer keeps Chrome's background worker (which holds the unlocked words in memory only) awake: the safe direction; the action popup is unaffected.

/** Runs `fn` every `ms` while the page is visible (see above); the returned function stops it. */
export function everyWhileVisible(fn: () => void, ms: number): () => void {
  let timer: ReturnType<typeof setInterval> | undefined;
  const run = () => (timer = setInterval(fn, ms));
  const pause = () => {
    clearInterval(timer);
    timer = undefined;
  };
  const changed = () => {
    if (document.visibilityState === "hidden") pause();
    else if (timer === undefined) {
      fn();
      run();
    }
  };
  document.addEventListener("visibilitychange", changed);
  if (document.visibilityState !== "hidden") run();
  return () => {
    pause();
    document.removeEventListener("visibilitychange", changed);
  };
}
