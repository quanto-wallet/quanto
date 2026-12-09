// Protects the web wallet's clipboard clear (web/src/clipboard.ts): 60 seconds after a Copy of a secret the page writes an empty text
// to the clipboard; a browser lets a page write the clipboard only while it has the focus (Chrome refuses writeText with "Document is
// not focused", https://w3c.github.io/clipboard-apis/ and Chrome's async clipboard docs), so a refused clear is done at the page's next
// focus, once; a second Copy starts the 60 seconds again. The stand-in clipboard behaves that way: it holds text and refuses a write
// while the page is not focused. The page never reads the clipboard.
// Firefox and Safari also refuse a write unless the user is acting in the page ("Firefox & Safari: Writing requires transient
// activation", MDN, Clipboard API, Security considerations, read 8 Dec 2026; the events that give it: the HTML standard's
// activation-triggering events, keydown, mousedown, pointerdown, pointerup and touchend). The stand-in does that too when
// `gestureOnly` is set: a write is allowed only while a click, tap or key press is being handled.
import { afterEach, beforeEach, expect, it, vi } from "vitest";

let focused = true;
let gestureOnly = false;
let inGesture = false;
let text = "";
const reads = vi.fn();
const page = new EventTarget();
const clipboard = {
  async writeText(t: string) {
    if (!focused) throw new DOMException("Document is not focused.", "NotAllowedError");
    if (gestureOnly && !inGesture) throw new DOMException("Clipboard write is not allowed.", "NotAllowedError");
    text = t;
  },
  readText: reads,
};
/** The user clicks, taps or types in the page: `type` is handled with the user's activation. */
const act = (type: string) => {
  inGesture = true;
  try {
    page.dispatchEvent(new Event(type));
  } finally {
    inGesture = false;
  }
};
const copy = async (secret: string) => {
  const { clearLater } = await import("../src/clipboard");
  await clearLater();
  // The Copy button's click.
  inGesture = true;
  try {
    await clipboard.writeText(secret);
  } finally {
    inGesture = false;
  }
};
const focus = () => {
  focused = true;
  page.dispatchEvent(new Event("focus"));
};

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers();
  vi.stubGlobal("window", page);
  vi.stubGlobal("navigator", { clipboard });
  focused = true;
  gestureOnly = false;
  inGesture = false;
  text = "";
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  expect(reads).not.toHaveBeenCalled();
});

it("the page in front: the clipboard is empty 60 s after the copy, not before", async () => {
  await copy("secret words");
  await vi.advanceTimersByTimeAsync(59_999);
  expect(text).toBe("secret words");
  await vi.advanceTimersByTimeAsync(1);
  expect(text).toBe("");
});

it("the page not in front at 60 s: the browser refuses, and the clipboard is emptied when the page gets the focus again, once", async () => {
  await copy("secret words");
  focused = false;
  await vi.advanceTimersByTimeAsync(60_000);
  expect(text).toBe("secret words");
  focus();
  await vi.advanceTimersByTimeAsync(0);
  expect(text).toBe("");
  // Once: something copied later is not cleared by a later focus.
  text = "copied later";
  focus();
  await vi.advanceTimersByTimeAsync(0);
  expect(text).toBe("copied later");
});

it("a second copy starts the 60 s again", async () => {
  await copy("first secret");
  await vi.advanceTimersByTimeAsync(40_000);
  await copy("second secret");
  await vi.advanceTimersByTimeAsync(59_999);
  expect(text).toBe("second secret");
  await vi.advanceTimersByTimeAsync(1);
  expect(text).toBe("");
});

it.each(["keydown", "pointerdown", "pointerup", "touchend"])(
  "Firefox and Safari (a write only while the user acts in the page): the clear at 60 s and at the focus are refused, and the next %s in the page empties the clipboard, once",
  async (gesture) => {
    gestureOnly = true;
    await copy("secret words");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(text).toBe("secret words");
    focus();
    await vi.advanceTimersByTimeAsync(0);
    expect(text).toBe("secret words");
    act(gesture);
    await vi.advanceTimersByTimeAsync(0);
    expect(text).toBe("");
    // Once: something copied later is not cleared by a later click or key press.
    text = "copied later";
    act("keydown");
    act("pointerdown");
    await vi.advanceTimersByTimeAsync(0);
    expect(text).toBe("copied later");
  },
);
