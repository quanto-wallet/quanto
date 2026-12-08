// Auto-lock (audit L2: 15 minutes idle; the 5-second Home polling is not activity). A clock in milliseconds.
import { expect, it } from "vitest";
import { idleLock } from "../lib/idle";

const MIN = 60_000;
const poll = { type: "home", poll: true } as const;

it("an open popup that only polls every 5 s locks at 15 minutes, not before", () => {
  const idle = idleLock();
  idle.start(0);
  let t = 0;
  for (; t < 15 * MIN; t += 5_000) expect(idle.expired(poll, t)).toBe(false);
  expect(t).toBe(15 * MIN);
  expect(idle.expired(poll, t)).toBe(true);
});

it("a person's action restarts the 15 minutes; the polls after it do not", () => {
  const idle = idleLock();
  idle.start(0);
  expect(idle.expired({ type: "home" }, 10 * MIN)).toBe(false); // opening Home by hand
  for (let t = 10 * MIN + 5_000; t < 25 * MIN; t += 5_000) expect(idle.expired(poll, t)).toBe(false);
  expect(idle.dueIn(24 * MIN)).toBe(MIN);
  expect(idle.expired(poll, 25 * MIN)).toBe(true);
});

it("a request after 15 quiet minutes is refused as expired even when it is a person's", () => {
  const idle = idleLock();
  idle.start(0);
  expect(idle.expired({ type: "deposit", lamports: "1" }, 15 * MIN)).toBe(true);
  expect(idle.dueIn(16 * MIN)).toBe(0);
});

it("a screen that shows a secret checks every 5 s that the wallet is still open (status, poll): that keeps the worker awake but is not a person, so the wallet still locks at 15 minutes", () => {
  const idle = idleLock();
  idle.start(0);
  const check = { type: "status", poll: true } as const;
  let t = 5_000;
  for (; t < 15 * MIN; t += 5_000) expect(idle.expired(check, t)).toBe(false);
  expect(idle.expired(check, 15 * MIN)).toBe(true);
  // Opening the popup (status without poll) is a person, as before.
  const opened = idleLock();
  opened.start(0);
  expect(opened.expired({ type: "status" }, 10 * MIN)).toBe(false);
  expect(opened.dueIn(10 * MIN)).toBe(15 * MIN);
});
