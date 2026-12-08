import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import markUrl from "../../../design/mark.svg";
import { call } from "../../lib/api";
import { NAME } from "../../lib/cluster";
import type { ActivityRow, Created, Home, Limits, Review, Status } from "../../lib/messages";
import { cluster } from "../../lib/network";
import { MIN_PASSWORD, passwordHint } from "../../lib/password";
import { exactSol, formatSol, toLamports } from "../../lib/sol";
import { LABEL, LIMITS, STATUS_LINE, TRUE_SENTENCE } from "../../lib/words";
import { Amount, KeyChain, Ticker } from "./motion";

type Screen =
  | { name: "loading" }
  | { name: "welcome" }
  | { name: "password" }
  /** again: from home's "Back up your recovery phrase", not straight after create. */
  | { name: "phrase"; created: Created; again?: boolean }
  | { name: "restore" }
  | { name: "unlock" }
  | { name: "home" }
  | { name: "deposit" }
  | { name: "send"; from: "wallet" | "vault" }
  | { name: "receive"; which: "wallet" | "vault" }
  | { name: "activity" }
  | { name: "settings" };

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const short = (a: string) => `${a.slice(0, 4)}…${a.slice(-4)}`;
const field = (f: FormData, name: string) => String(f.get(name) ?? "");
const Network = cluster.name[0]!.toUpperCase() + cluster.name.slice(1);
const mainnet = cluster.name === "mainnet";

/** A form's busy flag and error line. */
function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function run(fn: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }
  return { busy, error, run, setError };
}

export function App() {
  const [screen, setScreen] = useState<Screen>({ name: "loading" });
  const [status, setStatus] = useState<Status | null>(null);
  const [home, setHome] = useState<Home | null>(null);
  const [limitsOpen, setLimitsOpen] = useState(false);
  const [fault, setFault] = useState<string | null>(null);

  // The wallet locked (Lock, auto-lock after 15 minutes idle, or a restarted worker): back to the password. Whatever screen was open goes,
  // with any secret on it (the recovery phrase, the private key).
  const locked = useCallback(() => {
    setHome(null);
    setStatus((s) => s && { ...s, phase: "locked" });
    setScreen({ name: "unlock" });
  }, []);
  const refresh = useCallback(async (poll = false) => {
    try {
      setHome(await call<Home>({ type: "home", poll }));
      setFault(null);
    } catch (e) {
      if (errorText(e) !== "Locked") return setFault(errorText(e));
      locked();
    }
  }, [locked]);
  const goHome = useCallback(async () => {
    await refresh();
    setScreen({ name: "home" });
  }, [refresh]);

  useEffect(() => {
    call<Status>({ type: "status" }).then(
      (s) => {
        setStatus(s);
        if (s.phase === "unlocked") void goHome();
        else setScreen(s.phase === "empty" ? { name: "welcome" } : { name: "unlock" });
      },
      (e) => setFault(errorText(e)),
    );
  }, [goHome]);

  // While Home is open, keep balances live (a faucet or another sender can change them).
  useEffect(() => {
    if (screen.name !== "home") return;
    const timer = setInterval(() => refresh(true), 5000); // a poll: not a person, so it does not hold off the auto-lock
    return () => clearInterval(timer);
  }, [screen.name, refresh]);

  const unlocked = ["home", "deposit", "send", "receive", "activity", "settings"].includes(screen.name);
  const back = (unlocked && screen.name !== "home") || (screen.name === "phrase" && screen.again) ? () => setScreen({ name: "home" }) : undefined;
  const lock = async () => {
    await call({ type: "lock" });
    locked();
  };
  // Home's "Back up your recovery phrase": the phrase screen again (locked meanwhile: the password first).
  const backup = async () => {
    try {
      setScreen({ name: "phrase", created: await call<Created>({ type: "backup" }), again: true });
    } catch (e) {
      if (errorText(e) === "Locked") locked();
      else setFault(errorText(e));
    }
  };
  // "I saved my recovery phrase", then Continue: the reminder goes.
  const backedUp = async () => {
    await call({ type: "backedUp" });
    await goHome();
  };
  const closeLimits = useCallback(() => setLimitsOpen(false), []);

  let body: ReactNode = null;
  let title: string | null = null;
  switch (screen.name) {
    case "loading":
      body = <section className="screen" />;
      break;
    case "welcome":
      body = <Welcome onCreate={() => setScreen({ name: "password" })} onRestore={() => setScreen({ name: "restore" })} onLimits={() => setLimitsOpen(true)} />;
      break;
    case "password":
      title = "New wallet · 1 of 2";
      body = (
        <NewPassword
          onCreated={(created) => {
            setStatus((s) => s && { ...s, phase: "unlocked" });
            setScreen({ name: "phrase", created });
          }}
          onBack={() => setScreen({ name: "welcome" })}
        />
      );
      break;
    case "phrase":
      title = screen.again ? "Back up your recovery phrase" : "New wallet · 2 of 2";
      body = <Phrase created={screen.created} onDone={backedUp} onLocked={locked} />;
      break;
    case "restore":
      title = "Restore";
      body = <Restore onRestored={goHome} onBack={() => setScreen(status?.phase === "locked" ? { name: "unlock" } : { name: "welcome" })} />;
      break;
    case "unlock":
      body = <Unlock onUnlocked={goHome} onRestore={() => setScreen({ name: "restore" })} />;
      break;
    case "home":
      body = home && (
        <HomeScreen
          home={home}
          onBackup={backup}
          go={setScreen}
          onRetried={async () => {
            await call({ type: "retry" });
            await refresh();
          }}
        />
      );
      break;
    case "deposit":
      title = "Deposit to vault";
      body = home && <Deposit home={home} onDone={goHome} />;
      break;
    case "send":
      title = screen.from === "wallet" ? "Send from wallet" : "Send from vault";
      body = home && <Send home={home} from={screen.from} onDone={goHome} />;
      break;
    case "receive":
      title = screen.which === "wallet" ? "Receive to wallet" : "Receive to vault";
      body = home && <Receive home={home} which={screen.which} />;
      break;
    case "activity":
      title = "Activity";
      body = <Activity />;
      break;
    case "settings":
      title = "Settings";
      body = <Settings onLocked={locked} />;
      break;
  }

  return (
    <div
      className={`app${unlocked ? " with-nav" : ""}${["loading", "welcome", "unlock"].includes(screen.name) ? " hero" : ""}${cluster.banner ? " beta" : ""}`}
    >
      <header className="bar">
        {back ? (
          <button className="back" onClick={back} aria-label="Back">
            <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true">
              <path d="M11 3 5 9l6 6" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
        ) : (
          <img src={markUrl} width="24" height="24" alt="" />
        )}
        {title ? <span className="title">{title}</span> : <Wordmark />}
        {status && <span className="net">{status.practice ? `practice · local${mainnet ? " · mainnet rules" : ""}` : cluster.name}</span>}
      </header>
      {cluster.banner && (
        <p className="beta-banner" data-testid="beta-banner">
          {cluster.banner}
        </p>
      )}

      <main key={screen.name === "receive" ? `receive-${screen.which}` : screen.name} className="screen-wrap">
        {body}
      </main>

      {fault && (
        <p className="toast" role="alert" onClick={() => setFault(null)}>
          {fault}
        </p>
      )}

      {unlocked && (
        <nav className="tabs">
          <button aria-current={screen.name === "home" ? "page" : undefined} onClick={goHome}>
            Home
          </button>
          <button aria-current={screen.name === "activity" ? "page" : undefined} onClick={() => setScreen({ name: "activity" })}>
            Activity
          </button>
          <button onClick={() => setLimitsOpen(true)}>Limits</button>
          <button aria-current={screen.name === "settings" ? "page" : undefined} onClick={() => setScreen({ name: "settings" })}>
            Settings
          </button>
          <button onClick={lock}>Lock</button>
        </nav>
      )}

      {limitsOpen && <LimitsSheet onClose={closeLimits} />}
    </div>
  );
}

function Wordmark() {
  return (
    <span className="wordmark">{NAME}</span>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="field">
      <span>{label}</span>
      {children}
    </label>
  );
}

function ErrorLine({ error }: { error: string | null }) {
  return error ? (
    <p className="error" role="alert">
      {error}
    </p>
  ) : null;
}

/** The first screen: plain words only (the technical label is in the limits sheet behind "What it does not protect"). */
function Welcome({ onCreate, onRestore, onLimits }: { onCreate: () => void; onRestore: () => void; onLimits: () => void }) {
  return (
    <section className="screen center">
      <img className="hero-mark" src={markUrl} width="80" height="80" alt="" />
      <div className="card hero">
        <h1>
          <Wordmark />
        </h1>
        <p className="lede">A Solana wallet with extra protection for your savings.</p>
        <p className="sub" data-testid="status-line">
          {STATUS_LINE}
        </p>
        <button className="btn primary block" onClick={onCreate}>
          Create a new wallet
        </button>
        <button className="btn soft block" onClick={onRestore}>
          I already have a wallet
        </button>
        <button className="link" onClick={onLimits}>
          What it does not protect
        </button>
      </div>
    </section>
  );
}

/** Mainnet only, on the recovery phrase and restore screens. */
function MainnetWords() {
  return mainnet ? (
    <p className="warn" data-testid="mainnet-words">
      Never use a recovery phrase that was ever used on devnet (the test network). Mainnet needs a phrase that has never been anywhere else.
    </p>
  ) : null;
}

/** The one-time keys behind this wallet: the same phrase in this wallet on two devices at once can lose funds (DECISION.md limit 5). */
function OneDevice() {
  return (
    <p className="warn" data-testid="one-device">
      Use this phrase in {NAME} on one device at a time. Two devices at once can lose funds.
    </p>
  );
}

function PasswordFields() {
  const [typed, setTyped] = useState("");
  return (
    <>
      <Field label={`Password (at least ${MIN_PASSWORD} characters)`}>
        <input type="password" name="password" minLength={MIN_PASSWORD} required autoComplete="new-password" onInput={(e) => setTyped(e.currentTarget.value)} />
      </Field>
      <p className="hint" data-testid="password-hint">
        {passwordHint(typed)}
      </p>
      <Field label="Repeat password">
        <input type="password" name="repeat" required autoComplete="new-password" />
      </Field>
    </>
  );
}

function password(f: FormData): string {
  const p = field(f, "password");
  if (p !== field(f, "repeat")) throw new Error("The two passwords differ");
  return p;
}

/** Create, step 1: the password. The worker makes the wallet and seals it at once; the next screen shows its recovery phrase. */
function NewPassword({ onCreated, onBack }: { onCreated: (c: Created) => void; onBack: () => void }) {
  const { busy, error, run } = useAction();
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    void run(async () => onCreated(await call<Created>({ type: "create", password: password(f) })));
  };
  return (
    <section className="screen">
      <form className="card" onSubmit={submit}>
        <h2>Set a password</h2>
        <p className="note">It unlocks the wallet on this device only. It cannot bring back your recovery phrase.</p>
        <PasswordFields />
        <ErrorLine error={error} />
        <button className="btn primary block" disabled={busy}>
          {busy ? "Creating…" : "Continue"}
        </button>
        <button type="button" className="link" disabled={busy} onClick={onBack}>
          Back
        </button>
      </form>
    </section>
  );
}

function WordGrid({ words }: { words: string[] }) {
  return (
    <ol className="words" data-testid="seed-words">
      {words.map((w, i) => (
        <li key={i}>
          <span className="n">{String(i + 1).padStart(2, "0")}</span>
          <span className="w">{w}</span>
        </li>
      ))}
    </ol>
  );
}

/** Copy buttons for secrets. The worker is told first, so the clipboard is cleared 60 s later even if the popup has closed
 *  (lib/clipboard.ts). */
function CopySecrets({ secrets, children }: { secrets: [label: string, secret: string][]; children: ReactNode }) {
  const [copied, setCopied] = useState(false);
  const { error, run } = useAction();
  const copy = (secret: string) =>
    run(async () => {
      await call({ type: "copied" });
      await navigator.clipboard.writeText(secret);
      setCopied(true);
    });
  return (
    <>
      {secrets.map(([label, secret]) => (
        <button key={label} className="btn soft block" onClick={() => copy(secret)}>
          {label}
        </button>
      ))}
      <p className="hint" role={copied ? "status" : undefined}>
        {copied && "Copied. After 60 seconds the clipboard is cleared, even if you copied something else since. "}
        {children} Clipboard history apps may keep a copy.
      </p>
      <ErrorLine error={error} />
    </>
  );
}

/** While a secret is on screen: every 5 s, ask the worker whether the wallet is still open. A poll, not a person, so the 15-minute
 *  auto-lock still comes; it also keeps Chrome from stopping the worker (it stops one after 30 s
 *  without a message), and the open wallet with it, while 24 words are written down. Locked: onLocked takes the secret off the screen. */
function useLockWatch(on: boolean, onLocked: () => void) {
  useEffect(() => {
    if (!on) return;
    const timer = setInterval(() => void call<Status>({ type: "status", poll: true }).then((s) => s.phase !== "unlocked" && onLocked(), () => {}), 5_000);
    return () => clearInterval(timer);
  }, [on, onLocked]);
}

/** Create, step 2: the recovery phrase, shown once here and again in Settings behind the password. Until "I saved my recovery phrase" is
 *  ticked, home shows a line that brings this screen back (the popup can close before the tick). */
function Phrase({ created, onDone, onLocked }: { created: Created; onDone: () => Promise<void>; onLocked: () => void }) {
  const [saved, setSaved] = useState(false);
  const { busy, error, run } = useAction();
  useLockWatch(true, onLocked);
  return (
    <section className="screen">
      <div className="card">
        <h2>Your recovery phrase</h2>
        <p className="note">
          Write these 24 words down in order and keep them offline: they are the only way back into this wallet. Anyone who has them, or
          the private key, can take your money. Never share them.
        </p>
        <OneDevice />
        <MainnetWords />
        <WordGrid words={created.words} />
        <CopySecrets
          secrets={[
            ["Copy recovery phrase", created.words.join(" ")],
            ["Copy private key", created.privateKey],
          ]}
        >
          The private key opens this wallet's main account in Phantom or any Solana wallet.
        </CopySecrets>
        <label className="check">
          <input type="checkbox" checked={saved} onChange={(e) => setSaved(e.currentTarget.checked)} />
          <span>I saved my recovery phrase</span>
        </label>
        <ErrorLine error={error} />
        <button className="btn primary block" disabled={!saved || busy} onClick={() => run(onDone)}>
          Continue
        </button>
      </div>
    </section>
  );
}

function Restore({ onRestored, onBack }: { onRestored: () => Promise<void>; onBack: () => void }) {
  const { busy, error, run } = useAction();
  const [count, setCount] = useState(0);
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    void run(async () => {
      await call({ type: "restore", words: field(f, "words"), password: password(f) });
      await onRestored();
    });
  };
  return (
    <section className="screen">
      <form className="card" onSubmit={submit}>
        <h2>Restore with your recovery phrase</h2>
        <MainnetWords />
        <OneDevice />
        <p className="warn" data-testid="restore-in-flight">
          If money is on its way out of this wallet, sent from this or another device, wait until it has arrived before restoring.
        </p>
        <Field label={`Paste your recovery phrase · ${count} of 24 words`}>
          <textarea
            name="words"
            rows={4}
            required
            spellCheck={false}
            autoComplete="off"
            autoCapitalize="off"
            onInput={(e) => setCount(e.currentTarget.value.trim().split(/\s+/).filter(Boolean).length)}
          />
        </Field>
        <PasswordFields />
        <ErrorLine error={error} />
        <button className="btn primary block" disabled={busy}>
          {busy ? "Restoring…" : "Restore"}
        </button>
        <button type="button" className="link" onClick={onBack}>
          Back
        </button>
      </form>
    </section>
  );
}

function Unlock({ onUnlocked, onRestore }: { onUnlocked: () => Promise<void>; onRestore: () => void }) {
  const { busy, error, run } = useAction();
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    void run(async () => {
      await call({ type: "unlock", password: field(f, "password") });
      await onUnlocked();
    });
  };
  return (
    <section className="screen center">
      <img className="hero-mark" src={markUrl} width="80" height="80" alt="" />
      <form className="card hero" onSubmit={submit}>
        <h1>Welcome back</h1>
        <Field label="Password">
          <input type="password" name="password" required autoFocus autoComplete="current-password" />
        </Field>
        <ErrorLine error={error} />
        <button className="btn primary block" disabled={busy}>
          {busy ? "Unlocking…" : "Unlock"}
        </button>
        <button type="button" className="link" onClick={onRestore}>
          Forgot it? Restore with your recovery phrase
        </button>
      </form>
    </section>
  );
}

function HomeScreen({ home, onBackup, go, onRetried }: { home: Home; onBackup: () => Promise<void>; go: (s: Screen) => void; onRetried: () => Promise<void> }) {
  const { backupDue, wallet, vault } = home;
  const { busy, error, run } = useAction();
  return (
    <section className="screen">
      {backupDue && (
        <button className="warn" data-testid="backup-due" onClick={() => void onBackup()}>
          Back up your recovery phrase
        </button>
      )}
      <article className="card lift" data-testid="wallet-card">
        <header className="card-head">
          <h2>Wallet</h2>
          <span className="tag">pays fees · ordinary key</span>
        </header>
        <Amount id="wallet" lamports={wallet.lamports} />
        <p className="addr mono">{short(wallet.address)}</p>
        <div className="row">
          <button className="btn soft" onClick={() => go({ name: "send", from: "wallet" })}>
            Send
          </button>
          <button className="btn soft" onClick={() => go({ name: "receive", which: "wallet" })}>
            Receive
          </button>
          {cluster.name === "devnet" && (
            <a className="btn ghost" href="https://faucet.solana.com" target="_blank" rel="noreferrer">
              Get {cluster.name} SOL ↗
            </a>
          )}
        </div>
      </article>

      <article className={`card lift vault ${vault.state}`} data-testid="vault-card" data-state={vault.state}>
        <header className="card-head">
          <h2>Vault</h2>
          <span className="tag">one-time keys</span>
        </header>
        {vault.state === "open" && (
          <>
            <Amount id="vault" lamports={vault.lamports} />
            <KeyChain key={vault.key} live={vault.key} />
            <p className="machine" data-testid="vault-key" data-key={vault.key}>
              key {vault.key} of 2³² · root <Ticker id="root" text={vault.root.slice(0, 8)} />…
            </p>
            {vault.waiting && !vault.refused && (
              <p className="warn" data-testid="vault-waiting">
                Key {vault.key} signed a send that has not landed yet. Your next vault action sends it first, with the same signature.
              </p>
            )}
            {vault.refused && (
              <div className="warn" data-testid="vault-refused">
                <p>
                  Key {vault.key}'s signed send was refused on chain: {vault.refused}. Only that exact send can ever go out with key {vault.key}, so
                  nothing new is signed and it is not sent again on its own.
                </p>
                <ErrorLine error={error} />
                <button className="btn soft" disabled={busy} onClick={() => run(onRetried)}>
                  {busy ? "Sending…" : "Send that same send again"}
                </button>
              </div>
            )}
            <div className="row">
              <button className="btn primary" onClick={() => go({ name: "deposit" })}>
                Deposit
              </button>
              <button className="btn soft" onClick={() => go({ name: "send", from: "vault" })}>
                Send
              </button>
              <button className="btn soft" onClick={() => go({ name: "receive", which: "vault" })}>
                Receive
              </button>
            </div>
          </>
        )}
        {vault.state === "none" && (
          <>
            <p className="note">No vault yet. Your first deposit opens it; key 0 signs that once.</p>
            <div className="row">
              <button className="btn primary" onClick={() => go({ name: "deposit" })}>
                Deposit
              </button>
            </div>
          </>
        )}
        {vault.state === "closed" && (
          <>
            <p className="note" data-testid="vault-closed">
              Closed for good: everything above its rent was sent out, and its address and keys are never used again. Your next deposit opens a
              new vault (vault {vault.number + 1}) at a new address.
            </p>
            <div className="row">
              <button className="btn primary" onClick={() => go({ name: "deposit" })}>
                Deposit
              </button>
            </div>
          </>
        )}
        {vault.state === "elsewhere" && (
          <p className="note">
            The vault on chain is at a different key than this device knows, so nothing is signed here. Use this recovery phrase on one
            device only.
          </p>
        )}
      </article>
    </section>
  );
}

function Deposit({ home, onDone }: { home: Home; onDone: () => Promise<void> }) {
  const { busy, error, run } = useAction();
  const opening = home.vault.state === "none" || home.vault.state === "closed"; // after Close, the next vault opens
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    void run(async () => {
      const lamports = toLamports(field(f, "amount"));
      await call({ type: "deposit", lamports: lamports.toString() });
      await onDone();
    });
  };
  return (
    <section className="screen">
      <form className="card" onSubmit={submit}>
        <p className="note">
          From your Wallet ({formatSol(home.wallet.lamports)} SOL) into the vault.
          {opening &&
            ` This deposit opens ${home.vault.state === "closed" ? "a new vault at a new address" : "the vault"}: key 0 signs once, and the vault holds ${exactSol(home.vault.rent)} SOL of rent for good.`}
        </p>
        <Field label="Amount (SOL)">
          <input name="amount" inputMode="decimal" required autoComplete="off" placeholder="0.5" />
        </Field>
        <ErrorLine error={error} />
        <button className="btn primary block" disabled={busy}>
          {busy ? (opening ? "Opening the vault…" : "Depositing…") : "Deposit"}
        </button>
      </form>
    </section>
  );
}

/** The one send screen: from the vault (a one-time key signs) or, from the Wallet card, a plain transfer its ordinary key signs.
 *  The form only asks the worker for a review (audit M4); nothing is signed until the person presses Confirm on it. */
function Send({ home, from, onDone }: { home: Home; from: "wallet" | "vault"; onDone: () => Promise<void> }) {
  const { busy, error, run, setError } = useAction();
  const [all, setAll] = useState(false);
  const [review, setReview] = useState<Review | null>(null);
  const wallet = from === "wallet";
  const { key, sendable, rent, waiting } = home.vault;
  const signer = waiting ? key + 1 : key; // a waiting send goes out first with its own key
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    void run(async () => {
      const to = field(f, "to");
      if (all) return setReview(await call<Review>({ type: "review", kind: "sendAll", to }));
      const amount = toLamports(field(f, "amount"));
      if (!wallet && amount > BigInt(sendable)) throw new Error(`The vault can send up to ${exactSol(sendable)} SOL and stay open; use Send all to empty it`);
      setReview(await call<Review>({ type: "review", kind: wallet ? "walletSend" : "send", to, lamports: amount.toString() }));
    });
  };
  // Confirm sends exactly what the review showed: the receiver as the worker decoded it and the worker's amount.
  const confirm = (r: Review) =>
    run(async () => {
      if (r.kind === "sendAll") await call({ type: "sendAll", to: r.to });
      else await call({ type: r.kind, to: r.to, lamports: r.lamports });
      await onDone();
    });
  if (!wallet && home.vault.state !== "open") return <section className="screen" />;
  return (
    <section className="screen">
      <form className="card" onSubmit={submit} hidden={!!review}>
        {wallet ? (
          <p className="note">
            From your Wallet ({formatSol(home.wallet.lamports)} SOL). Its ordinary key signs this send, and the network fee comes out of the
            Wallet too.
          </p>
        ) : (
          <p className="note">
            {waiting && `First, key ${key}'s waiting send goes out with its same signature. `}
            One-time key {signer} signs this send, once. Key {signer + 1} takes over after it.
          </p>
        )}
        <Field label="To (Solana address)">
          <textarea name="to" rows={2} required autoComplete="off" spellCheck={false} />
        </Field>
        {!all && (
          <>
            <Field label="Amount (SOL)">
              <input name="amount" inputMode="decimal" required autoComplete="off" placeholder="0.1" />
            </Field>
            {!wallet && (
              <p className="hint">
                Up to {exactSol(sendable)} SOL. The vault keeps {exactSol(rent)} SOL of rent while it is open.
              </p>
            )}
          </>
        )}
        {!wallet && (
          <label className="check">
            <input type="checkbox" checked={all} onChange={(e) => setAll(e.currentTarget.checked)} />
            <span>Send all ({exactSol(sendable)} SOL) and close the vault</span>
          </label>
        )}
        {all && (
          <p className="warn">
            Closing is for good: this vault's address and keys are never used again, and its {exactSol(rent)} SOL of rent stays in the closed
            account. A later deposit opens a new vault at a new address.
          </p>
        )}
        {!review && <ErrorLine error={error} />}
        <button className="btn primary block" disabled={busy}>
          {busy ? "Checking…" : "Review"}
        </button>
      </form>
      {review && (
        <ReviewCard
          review={review}
          busy={busy}
          error={error}
          onConfirm={() => confirm(review)}
          onEdit={() => {
            setError(null);
            setReview(null);
          }}
        />
      )}
    </section>
  );
}

/** Everything a signature will commit to, as the worker decoded it. Nothing is signed until Confirm. */
function ReviewCard({ review, busy, error, onConfirm, onEdit }: { review: Review; busy: boolean; error: string | null; onConfirm: () => void; onEdit: () => void }) {
  const { kind, to, lamports, fee, feePayer, key, waitingKey, warnings } = review;
  return (
    <div className="card" data-testid="review">
      <h2>Review: nothing is signed yet</h2>
      <dl className="facts">
        <dt>To</dt>
        <dd className="addr-full mono" data-testid="review-to" data-address={to}>
          {to.match(/.{1,4}/g)!.map((g, i) => (
            <span key={i}>{g}</span>
          ))}
        </dd>
        <dt>Amount</dt>
        <dd data-testid="review-amount" data-lamports={lamports}>
          {exactSol(BigInt(lamports))} SOL{kind === "sendAll" && ", everything above the vault's rent; it closes for good"}
        </dd>
        <dt>Network fee</dt>
        <dd data-testid="review-fee" data-lamports={fee}>
          {exactSol(fee)} SOL, paid by the Wallet <span className="mono">{short(feePayer)}</span>
        </dd>
        <dt>Signed by</dt>
        <dd data-testid="review-key" data-key={key ?? "wallet"}>
          {key === null ? "The Wallet's ordinary key" : `One-time key ${key}, once. Key ${key + 1} takes over after it.`}
        </dd>
      </dl>
      {waitingKey !== null && (
        <p className="warn" data-testid="review-waiting">
          First, key {waitingKey}'s waiting send goes out with its same signature.
        </p>
      )}
      {/* Warnings about the receiver (a reserved, executable or program-owned receiver is refused before this screen). */}
      <div className="review-warnings" data-testid="review-warnings">
        {warnings.map((w) => (
          <p className="warn" key={w}>
            {w}
          </p>
        ))}
      </div>
      <ErrorLine error={error} />
      <button className="btn primary block" disabled={busy} onClick={onConfirm}>
        {busy ? (key === null ? "Sending…" : `Signing with key ${key}…`) : "Confirm"}
      </button>
      <button type="button" className="link" disabled={busy} onClick={onEdit}>
        Back to edit
      </button>
    </div>
  );
}

function Receive({ home, which }: { home: Home; which: "wallet" | "vault" }) {
  const [copied, setCopied] = useState(false);
  // The vault's address is shown only while its root on chain is ours (the worker gives none otherwise).
  const address = which === "wallet" ? home.wallet.address : home.vault.address;
  if (!address) return <section className="screen" />;
  const copy = async () => {
    await navigator.clipboard.writeText(address);
    setCopied(true);
  };
  return (
    <section className="screen">
      <div className="card receive">
        <p className="addr-full mono" data-testid="receive-address">
          {address.match(/.{1,4}/g)!.map((g, i) => (
            <span key={i}>{g}</span>
          ))}
        </p>
        <button className="btn primary block" onClick={copy}>
          {copied ? "Copied" : "Copy address"}
        </button>
        <p className="note">
          {which === "wallet"
            ? `${Network} SOL only. This ordinary account pays the fees for every vault action.`
            : `${Network} SOL only. The address stays the same; the one-time key inside it changes with every send.`}
        </p>
      </div>
    </section>
  );
}

function Activity() {
  const [rows, setRows] = useState<ActivityRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    call<ActivityRow[]>({ type: "activity" }).then(setRows, (e) => setError(errorText(e)));
  }, []);
  return (
    <section className="screen">
      <div className="card">
        <ErrorLine error={error} />
        {rows?.length === 0 && <p className="note">No transactions yet.</p>}
        {!rows && !error && <p className="note">Reading the chain…</p>}
        <ul className="activity">
          {rows?.map((r) => (
            <li key={r.signature}>
              <div>
                <strong>{r.label}</strong>
                <span className="sub">
                  {r.time ? new Date(r.time * 1000).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) : "pending"} · {r.ok ? "confirmed" : "failed"}
                </span>
              </div>
              <a className="mono" href={r.url} target="_blank" rel="noreferrer" title="Open in Solana Explorer">
                {r.signature.slice(0, 6)}…↗
              </a>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}

/** Settings: the recovery phrase and the Wallet account's private key, each only after the password (the worker checks it), each with
 *  Copy. The secret lives in this screen's state only: Hide, leaving the screen, or the wallet locking drops it. */
function Settings({ onLocked }: { onLocked: () => void }) {
  const [what, setWhat] = useState<"phrase" | "privateKey" | null>(null);
  const [secret, setSecret] = useState<string | null>(null);
  const { busy, error, run, setError } = useAction();
  useLockWatch(secret !== null, onLocked);
  const close = () => {
    setWhat(null);
    setSecret(null);
    setError(null);
  };
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    void run(async () => setSecret(await call<string>({ type: "reveal", what: what!, password: field(f, "password") })));
  };
  const name = what === "phrase" ? "recovery phrase" : "private key";
  return (
    <section className="screen">
      {!what && (
        <div className="card">
          <h2>Your recovery phrase and private key</h2>
          <p className="note">
            The recovery phrase restores this whole wallet. The private key opens its main account in Phantom or any Solana wallet. Anyone
            who has either can take your money.
          </p>
          <button className="btn soft block" onClick={() => setWhat("phrase")}>
            Show recovery phrase
          </button>
          <button className="btn soft block" onClick={() => setWhat("privateKey")}>
            Show private key
          </button>
        </div>
      )}
      {what && !secret && (
        <form className="card" onSubmit={submit}>
          <h2>Show your {name}</h2>
          <Field label="Password">
            <input type="password" name="password" required autoFocus autoComplete="current-password" />
          </Field>
          <ErrorLine error={error} />
          <button className="btn primary block" disabled={busy}>
            {busy ? "Checking…" : "Show"}
          </button>
          <button type="button" className="link" disabled={busy} onClick={close}>
            Cancel
          </button>
        </form>
      )}
      {what && secret && (
        <div className="card">
          <h2>Your {name}</h2>
          <p className="warn">Anyone who has it can take your money. Never share it.</p>
          {what === "phrase" ? (
            <>
              <OneDevice />
              <WordGrid words={secret.split(" ")} />
            </>
          ) : (
            <p className="secret-key mono" data-testid="private-key">
              {secret}
            </p>
          )}
          <CopySecrets secrets={[[what === "phrase" ? "Copy recovery phrase" : "Copy private key", secret]]}>
            Closing the browser within the 60 seconds stops the clear.
          </CopySecrets>
          <button className="btn primary block" onClick={close}>
            Hide
          </button>
        </div>
      )}
    </section>
  );
}

function LimitsSheet({ onClose }: { onClose: () => void }) {
  const [limits, setLimits] = useState<Limits | null>(null);
  const sheet = useRef<HTMLDivElement>(null);
  useEffect(() => {
    sheet.current?.focus({ preventScroll: true });
    call<Limits>({ type: "limits" }).then(setLimits, () => setLimits({ immutable: false, program: "" }));
    const esc = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    addEventListener("keydown", esc);
    return () => removeEventListener("keydown", esc);
  }, [onClose]);
  return (
    <div className="sheet-back" onClick={onClose}>
      <div ref={sheet} tabIndex={-1} className="sheet" role="dialog" aria-modal="true" aria-labelledby="limits-title" onClick={(e) => e.stopPropagation()}>
        <h2 id="limits-title">What this is</h2>
        <p className="label-line">{LABEL}</p>
        {limits?.immutable && (
          <p className="true" data-testid="true-sentence">
            {TRUE_SENTENCE}
            <span className="sub mono">checked on chain: program {short(limits.program)} has no upgrade authority</span>
          </p>
        )}
        {limits && !limits.immutable && (
          <p className="sub">The protection sentence shows only once the chain confirms our program copy can no longer be changed.</p>
        )}
        <h3>Not protected</h3>
        <ol className="limits">
          {LIMITS.map((l, i) => (
            <li key={l}>
              {l}
              {i === 2 && limits?.immutable && (
                <span className="sub" data-testid="limit-3-note">
                  Not for our own {cluster.name} copy, which this wallet uses: its upgrade key was removed for good (checked on chain above).
                </span>
              )}
            </li>
          ))}
        </ol>
        <div className="sheet-foot">
          <button className="btn soft block" onClick={onClose}>
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
