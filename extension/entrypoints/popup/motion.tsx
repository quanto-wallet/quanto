// Micro-animations. CSS does the rest (style.css); these three need numbers or text changing over time.
// Durations follow design/tokens.css (--dur-slow 320ms; the machine ticks in 8 steps); under
// prefers-reduced-motion they show the end value at once.
import { useEffect, useRef, useState } from "react";
import { formatSol } from "../../lib/sol";

const SLOW = 320;
const STEPS = 8;
const reduced = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

// What each readout last showed, so a value that changed while another screen was open still animates.
const lastShown = new Map<string, number | string>();
function useLastShown<T extends number | string>(id: string, value: T, initial: T): T {
  const [from] = useState(() => (lastShown.get(id) as T | undefined) ?? initial);
  useEffect(() => void lastShown.set(id, value), [id, value]);
  return from;
}

/** A balance that counts to its new value (the human side: soft ease-out). */
export function Amount({ id, lamports }: { id: string; lamports: number }) {
  const from = useLastShown(id, lamports, 0);
  const [shown, setShown] = useState(() => (reduced() ? lamports : from));
  const current = useRef(shown);
  useEffect(() => {
    const start = current.current;
    if (reduced() || start === lamports) {
      setShown((current.current = lamports));
      return;
    }
    const t0 = performance.now();
    let raf = 0;
    const frame = (t: number) => {
      const p = Math.min(1, (t - t0) / SLOW);
      setShown((current.current = p === 1 ? lamports : start + (lamports - start) * (1 - (1 - p) ** 3)));
      if (p < 1) raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, [lamports]);
  return (
    <span className="amount" data-testid={`${id}-balance`} data-lamports={lamports}>
      {formatSol(shown)}
      <small> SOL</small>
    </span>
  );
}

/** Hex that ticks into place like a machine: 8 steps, settling left to right. */
export function Ticker({ id, text }: { id: string; text: string }) {
  const from = useLastShown(id, text, text);
  const [shown, setShown] = useState(from);
  useEffect(() => {
    if (reduced()) return setShown(text);
    let step = 0;
    const timer = setInterval(() => {
      step++;
      const settled = Math.round((text.length * step) / STEPS);
      const noise = Array.from(text.slice(settled), () => "0123456789abcdef"[(Math.random() * 16) | 0]).join("");
      setShown(step >= STEPS ? text : text.slice(0, settled) + noise);
      if (step >= STEPS) clearInterval(timer);
    }, SLOW / STEPS);
    return () => clearInterval(timer);
  }, [text]);
  return <span className="mono">{shown}</span>;
}

/** The vault's one-time keys: spent, live (its root is the one on chain), next. When a spend moves the
 *  live key on, the old one burns out in machine steps and the next slides in. */
export function KeyChain({ live }: { live: number }) {
  const from = useLastShown("vault-key", live, live);
  const moved = from < live;
  return (
    <div className="chain" aria-hidden="true">
      {[live - 2, live - 1, live, live + 1]
        .filter((n) => n >= 0)
        .map((n) => {
          const kind = n < live ? "spent" : n === live ? "live" : "next";
          const motion = moved && n === live - 1 ? " burn" : moved && n >= live ? " arrive" : "";
          return (
            <span key={n} className={`key ${kind}${motion}`}>
              k{n}
            </span>
          );
        })}
    </div>
  );
}
