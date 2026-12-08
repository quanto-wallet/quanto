// The offscreen page that empties the clipboard (lib/clipboard.ts): the worker opens it when the 60 seconds are up; it puts an empty
// text in place of what was copied, and closes. execCommand("copy") as in Google's sample: navigator.clipboard needs a focused page,
// and an offscreen page cannot be focused. The copy event's own data is written, so the clipboard ends empty (not a space).
// The empty text reaches the browser a moment after execCommand returns: a page that closed at once lost it about 1 time in 10 (8 and
// 4 of 40 clears in a row, 7 Dec 2026), leaving the secret on the clipboard; closed a second later or not at all, none of 80 was lost.
// So the page stays a few seconds before it closes (test: e2e/wallet.e2e.ts, 40 clears in a row).
document.addEventListener(
  "copy",
  (e) => {
    e.clipboardData?.setData("text/plain", "");
    e.preventDefault();
  },
  { once: true },
);
document.execCommand("copy");
setTimeout(() => window.close(), 5_000);
