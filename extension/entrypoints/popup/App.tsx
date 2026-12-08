import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode, type RefObject } from "react";
import { generate } from "lean-qr";
import { browser } from "wxt/browser";
import markUrl from "../../../design/mark.svg";
import { call } from "../../lib/api";
import { NAME } from "../../lib/cluster";
import type { ActivityRow, ColdCheck, ColdPrepared, ColdSent, Created, Home, Limits, Review, Status } from "../../lib/messages";
import { cluster } from "../../lib/network";
import { MIN_PASSWORD, passwordHint } from "../../lib/password";
import { exactSol, formatSol, toLamports } from "../../lib/sol";
import { LABEL, LIMITS, LIMITS_TITLE, SHOWN_LIMITS, STATUS_LINE, TRUE_SENTENCE } from "../../lib/words";
import { Amount, KeyChain, Ticker } from "./motion";

type From = "wallet" | "vault";
/** Where a deposit goes: the Vault, or the cold vault. */
type Into = "vault" | "cold";
type Screen =
  | { name: "loading" }
  | { name: "welcome" }
  | { name: "password" }
  /** again: from home's "Back up your recovery phrase", not straight after create. */
  | { name: "phrase"; created: Created; again?: boolean }
  | { name: "restore" }
  | { name: "unlock" }
  | { name: "home" }
  | { name: "deposit"; to?: Into }
  /** from: where the From switch starts (the Wallet unless the caller says otherwise). */
  | { name: "send"; from?: From }
  | { name: "receive" }
  | { name: "activity" }
  | { name: "settings" }
  // The cold vault: add it (its setup code), prepare a spend for Quanto Offline to sign, import the signature that comes back.
  | { name: "coldAdd" }
  | { name: "coldSpend" }
  | { name: "coldImport" };
/** The sheets over a screen: the limits, and the Details behind each home row (the technical words stay there, off the main screens). */
type Sheet = "limits" | "wallet" | "vault" | "cold";
/** The wallet opened in a tab at Import signature (a popup closes when a file dialog takes the focus, so the file is chosen there). */
const IMPORT_TAB = "#import-signature";

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const short = (a: string) => `${a.slice(0, 4)}…${a.slice(-4)}`;
const field = (f: FormData, name: string) => String(f.get(name) ?? "");
const Network = cluster.name[0]!.toUpperCase() + cluster.name.slice(1);
const mainnet = cluster.name === "mainnet";
/** An address in groups of four, easy to compare by eye. */
const groups = (a: string) => a.match(/.{1,4}/g)!.map((g, i) => <span key={i}>{g}</span>);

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
  // The screen now, for work that finishes later (goHome's refresh): it must not move a person who has gone elsewhere meanwhile.
  const screenNow = useRef(screen);
  screenNow.current = screen;
  const [status, setStatus] = useState<Status | null>(null);
  const [home, setHome] = useState<Home | null>(null);
  const [sheet, setSheet] = useState<Sheet | null>(null);
  const [fault, setFault] = useState<string | null>(null);
  // Opened in a tab to choose a signature file: the first screen after home is read is Import signature.
  const toImport = useRef(location.hash === IMPORT_TAB);

  // The wallet locked (Lock, auto-lock after 15 minutes idle, or a restarted worker): back to the password. Whatever screen was open goes,
  // with any secret on it (the recovery phrase, the private key).
  const locked = useCallback(() => {
    setHome(null);
    setSheet(null);
    setStatus((s) => s && { ...s, phase: "locked" });
    setScreen({ name: "unlock" });
  }, []);
  /** Reads home again; false when the wallet turned out locked (the password screen is then showing). */
  const refresh = useCallback(async (poll = false): Promise<boolean> => {
    try {
      setHome(await call<Home>({ type: "home", poll }));
      setFault(null);
    } catch (e) {
      if (errorText(e) === "Locked") {
        locked();
        return false;
      }
      setFault(errorText(e));
    }
    return true;
  }, [locked]);
  const goHome = useCallback(async () => {
    const from = screenNow.current;
    // A tab opened during a slow refresh stays, and so does the password screen: only the screen that asked for Home is replaced.
    if (!(await refresh()) || screenNow.current !== from) return;
    if (toImport.current) {
      toImport.current = false;
      history.replaceState(null, "", location.pathname);
      return setScreen({ name: "coldImport" });
    }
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

  const unlocked = ["home", "deposit", "send", "receive", "activity", "settings", "coldAdd", "coldSpend", "coldImport"].includes(screen.name);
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
  const closeSheet = useCallback(() => setSheet(null), []);

  let body: ReactNode = null;
  let title: string | null = null;
  switch (screen.name) {
    case "loading":
      body = <section className="screen" />;
      break;
    case "welcome":
      body = <Welcome onCreate={() => setScreen({ name: "password" })} onRestore={() => setScreen({ name: "restore" })} onLimits={() => setSheet("limits")} />;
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
          onDetails={setSheet}
          onRetried={async () => {
            await call({ type: "retry" });
            await refresh();
          }}
        />
      );
      break;
    case "deposit":
      title = screen.to === "cold" && home?.cold?.state === "open" ? "Deposit to your cold vault" : "Deposit to your Vault";
      body = home && <Deposit home={home} to={screen.to ?? "vault"} onTo={(to) => setScreen({ name: "deposit", to })} onDone={goHome} />;
      break;
    case "send":
      title = "Send";
      body = home && <Send home={home} start={screen.from ?? "wallet"} onDone={goHome} />;
      break;
    case "receive":
      title = "Receive";
      body = home && <Receive home={home} />;
      break;
    case "activity":
      title = "Activity";
      body = <Activity />;
      break;
    case "settings":
      title = "Settings";
      body = <Settings onLocked={locked} onLimits={() => setSheet("limits")} />;
      break;
    case "coldAdd":
      title = "Add a cold vault";
      body = <ColdAdd onDone={goHome} />;
      break;
    case "coldSpend":
      title = "Prepare spend";
      body = home?.cold && <ColdSpend cold={home.cold} onImport={() => setScreen({ name: "coldImport" })} />;
      break;
    case "coldImport":
      title = "Import signature";
      body = <ColdImport onDone={goHome} />;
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
        <span className="bar-end">
          {/* The network pill on home only, so the titles of the other screens stay on one line. */}
          {status && screen.name === "home" && <span className="net">{status.practice ? `practice · local${mainnet ? " · mainnet rules" : ""}` : cluster.name}</span>}
          {unlocked && (
            <button className="icon-btn" onClick={lock} aria-label="Lock" title="Lock">
              <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true">
                <rect x="3.5" y="8" width="11" height="8" rx="2" fill="none" stroke="currentColor" strokeWidth="1.6" />
                <path d="M6 8V5.8a3 3 0 0 1 6 0V8" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
              </svg>
            </button>
          )}
        </span>
      </header>
      {cluster.banner && (
        <p className="beta-banner" data-testid="beta-banner">
          {cluster.banner}
        </p>
      )}

      <main key={screen.name} className="screen-wrap">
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
          <button aria-current={screen.name === "settings" ? "page" : undefined} onClick={() => setScreen({ name: "settings" })}>
            Settings
          </button>
        </nav>
      )}

      {sheet === "limits" && <LimitsSheet onClose={closeSheet} />}
      {sheet === "wallet" && home && <WalletDetails home={home} onClose={closeSheet} />}
      {sheet === "vault" && home && <VaultDetails home={home} onClose={closeSheet} />}
      {sheet === "cold" && home?.cold && <ColdDetails cold={home.cold} onClose={closeSheet} />}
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

/** The first screen: plain words only (the technical label is in the limits sheet behind "Good to know"). */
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
          {LIMITS_TITLE}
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

/** The icons of home's three actions: drawn here, so nothing is fetched. */
const ICONS = {
  receive: "M9 3v10M4.5 8.5 9 13l4.5-4.5M4 15.5h10",
  send: "M5 13 13 5M6.5 5H13v6.5",
  deposit: "M9 2.5 3.5 4.8v4.1c0 3.3 2.3 5.7 5.5 6.6 3.2-.9 5.5-3.3 5.5-6.6V4.8L9 2.5ZM9 6v5M6.8 8.8 9 11l2.2-2.2",
};

function Action({ name, icon, primary, onClick }: { name: string; icon: keyof typeof ICONS; primary?: boolean; onClick: () => void }) {
  return (
    <button className={`action${primary ? " primary" : ""}`} onClick={onClick}>
      <span className="action-icon" aria-hidden="true">
        <svg width="20" height="20" viewBox="0 0 18 18">
          <path d={ICONS[icon]} fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </span>
      {name}
    </button>
  );
}

/** Home: the total, one row of actions, then the Wallet and the Vault. Plain words only; the technical detail of each is behind its
 *  Details sheet. */
function HomeScreen({
  home,
  onBackup,
  go,
  onDetails,
  onRetried,
}: {
  home: Home;
  onBackup: () => Promise<void>;
  go: (s: Screen) => void;
  onDetails: (s: Sheet) => void;
  onRetried: () => Promise<void>;
}) {
  const { backupDue, wallet, vault, cold } = home;
  const { busy, error, run } = useAction();
  const noVault = vault.state === "none" || vault.state === "closed";
  return (
    <section className="screen home">
      {backupDue && (
        <button className="warn" data-testid="backup-due" onClick={() => void onBackup()}>
          Back up your recovery phrase
        </button>
      )}
      {noVault && !cold && (
        // The first step for a new wallet: SOL into the Wallet, then into the Vault (or a cold vault: then no hint).
        <div className="first-run" data-testid="first-run-hint">
          {wallet.lamports === 0 ? (
            <>
              <p>Add SOL to get started</p>
              <button className="btn soft small" onClick={() => go({ name: "receive" })}>
                Receive
              </button>
            </>
          ) : (
            <>
              <p>Move SOL into your Vault to protect it</p>
              <button className="btn primary small" onClick={() => go({ name: "deposit" })}>
                Deposit
              </button>
            </>
          )}
        </div>
      )}
      <div className="card total" data-testid="total">
        <span className="sub">Total balance</span>
        <Amount id="total" lamports={wallet.lamports + vault.lamports + (cold?.lamports ?? 0)} />
        <div className="actions" data-testid="actions">
          <Action name="Receive" icon="receive" onClick={() => go({ name: "receive" })} />
          <Action name="Send" icon="send" onClick={() => go({ name: "send" })} />
          <Action name="Deposit" icon="deposit" primary onClick={() => go({ name: "deposit" })} />
        </div>
        {cluster.name === "devnet" && (
          <a className="link" href="https://faucet.solana.com" target="_blank" rel="noreferrer">
            Get {cluster.name} SOL ↗
          </a>
        )}
      </div>

      <article className="card account" data-testid="wallet-card">
        <div className="account-name">
          <h2>Wallet</h2>
          <p className="sub">For everyday use</p>
        </div>
        <div className="account-end">
          <Amount id="wallet" lamports={wallet.lamports} />
          <button className="link" onClick={() => onDetails("wallet")}>
            Details
          </button>
        </div>
      </article>

      <article className={`card account vault ${vault.state}`} data-testid="vault-card" data-state={vault.state}>
        <div className="account-name">
          <h2>Vault</h2>
          <p className="sub">Extra protection for savings</p>
        </div>
        <div className="account-end">
          {vault.state === "open" || vault.state === "elsewhere" ? (
            <Amount id="vault" lamports={vault.lamports} />
          ) : vault.state === "none" ? (
            <span className="sub">Empty. Deposit to start.</span>
          ) : (
            <span className="sub" data-testid="vault-closed">
              Closed. Your next deposit opens a new one.
            </span>
          )}
          <button className="link" onClick={() => onDetails("vault")}>
            Details
          </button>
        </div>
        {vault.state === "open" && vault.waiting && !vault.refused && (
          <p className="warn" data-testid="vault-waiting">
            A send from your Vault has not arrived yet. Your next Vault action sends it first, exactly as it was signed.
          </p>
        )}
        {vault.state === "open" && vault.refused && (
          <div className="warn" data-testid="vault-refused">
            <p>
              A send from your Vault was refused by the network: {vault.refused}. Only that exact send can go out next, so nothing new is
              signed and it is not sent again on its own.
            </p>
            <ErrorLine error={error} />
            <button className="btn soft" disabled={busy} onClick={() => run(onRetried)}>
              {busy ? "Sending…" : "Send that same send again"}
            </button>
          </div>
        )}
        {vault.state === "elsewhere" && (
          <p className="note">
            This Vault was used from another device, so this device signs nothing for it. Use your recovery phrase on one device at a time.
          </p>
        )}
      </article>

      {cold && <ColdCard cold={cold} go={go} onDetails={onDetails} />}
      {(!cold || cold.state === "closed") && (
        <button className="link" data-testid="add-cold" onClick={() => go({ name: "coldAdd" })}>
          Add a cold vault (signed on an offline computer)
        </button>
      )}
    </section>
  );
}

type Cold = NonNullable<Home["cold"]>;

/** Home's cold vault row: its balance, and while it is open Prepare spend and Import signature. This device holds no secret for it. */
function ColdCard({ cold, go, onDetails }: { cold: Cold; go: (s: Screen) => void; onDetails: (s: Sheet) => void }) {
  const open = cold.state === "open";
  return (
    <article className={`card account vault cold ${open ? "open" : "closed"}`} data-testid="cold-card" data-state={cold.state}>
      <div className="account-name">
        <h2>Cold vault</h2>
        <p className="sub">Signed on your offline computer</p>
      </div>
      <div className="account-end">
        {open ? <Amount id="cold" lamports={cold.lamports} /> : <span className="sub">{cold.state === "closed" ? "Closed." : "Not set up yet."}</span>}
        <button className="link" onClick={() => onDetails("cold")}>
          Details
        </button>
      </div>
      {open && cold.prepared && (
        <p className="note" data-testid="cold-waiting">
          A spend of {exactSol(BigInt(cold.prepared.lamports))} SOL to <span className="mono">{short(cold.prepared.to)}</span> waits for its signature
          from Quanto Offline.
        </p>
      )}
      {open && (
        <div className="row cold-actions">
          <button className="btn soft small" onClick={() => go({ name: "coldSpend" })}>
            {cold.prepared ? "Show request" : "Prepare spend"}
          </button>
          <button className="btn soft small" onClick={() => go({ name: "coldImport" })}>
            Import signature
          </button>
          <button className="btn ghost small" onClick={() => go({ name: "deposit", to: "cold" })}>
            Deposit
          </button>
        </div>
      )}
    </article>
  );
}

/** The amount field with what is available and Max. Max fills in the worker's number (it knows the fee and the fee reserve); the person
 *  still sees it and still goes through the review. */
function AmountField({ available, max, input, placeholder }: { available: number; max: number; input: RefObject<HTMLInputElement | null>; placeholder: string }) {
  return (
    <div className="field">
      <div className="field-head">
        <label htmlFor="amount">Amount (SOL)</label>
        <span data-testid="available" data-lamports={available}>
          {formatSol(available)} SOL available
        </span>
      </div>
      <div className="with-max">
        <input id="amount" name="amount" ref={input} inputMode="decimal" required autoComplete="off" placeholder={placeholder} />
        <button
          type="button"
          className="max"
          data-testid="max"
          data-lamports={max}
          disabled={max <= 0}
          onClick={() => {
            input.current!.value = exactSol(max);
            input.current!.focus();
          }}
        >
          Max
        </button>
      </div>
    </div>
  );
}

/** Deposit: from the Wallet into the Vault, or into the cold vault (the To switch, while one is open). */
function Deposit({ home, to: asked, onTo, onDone }: { home: Home; to: Into; onTo: (to: Into) => void; onDone: () => Promise<void> }) {
  const { busy, error, run, setError } = useAction();
  const amount = useRef<HTMLInputElement>(null);
  const coldOpen = home.cold?.state === "open";
  const to: Into = asked === "cold" && coldOpen ? "cold" : "vault";
  const cold = to === "cold";
  const opening = !cold && (home.vault.state === "none" || home.vault.state === "closed"); // after Close, the next vault opens
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    void run(async () => {
      const lamports = toLamports(field(f, "amount"));
      await call({ type: cold ? "coldDeposit" : "deposit", lamports: lamports.toString() });
      await onDone();
    });
  };
  return (
    <section className="screen">
      <form className="card" onSubmit={submit}>
        {coldOpen && (
          <fieldset className="switch" data-testid="deposit-to">
            <legend>To</legend>
            {(["vault", "cold"] as const).map((t) => (
              <label key={t} className={to === t ? "on" : undefined}>
                <input
                  type="radio"
                  name="to"
                  value={t}
                  checked={to === t}
                  onChange={() => {
                    onTo(t);
                    setError(null);
                  }}
                />
                {t === "vault" ? "Vault" : "Cold vault"}
              </label>
            ))}
          </fieldset>
        )}
        <p className="note">From your Wallet into your {cold ? "cold vault" : "Vault"}.</p>
        {opening && (
          <p className="note" data-testid="opening-note">
            {home.vault.state === "closed" ? "Your last Vault is closed, so this deposit opens a new one at a new address. " : "This first deposit opens your Vault. "}
            Opening it keeps {exactSol(home.vault.rent)} SOL locked in it for good.
          </p>
        )}
        <AmountField key={to} available={home.wallet.lamports} max={cold ? home.cold!.maxDeposit : home.wallet.maxDeposit} input={amount} placeholder="0.5" />
        <p className="hint">Max leaves a little SOL in your Wallet to pay your {cold ? "cold vault" : "Vault"}'s network fees.</p>
        <ErrorLine error={error} />
        <button className="btn primary block" disabled={busy}>
          {busy ? (opening ? "Opening your Vault…" : "Depositing…") : "Deposit"}
        </button>
      </form>
    </section>
  );
}

/** The one send screen: From the Wallet (a plain transfer) or from the Vault (a one-time key signs it). The form only asks the worker
 *  for a review (audit M4); nothing is signed until the person presses Confirm on it. */
function Send({ home, start, onDone }: { home: Home; start: From; onDone: () => Promise<void> }) {
  const vaultOpen = home.vault.state === "open";
  const [from, setFrom] = useState<From>(start === "vault" && vaultOpen ? "vault" : "wallet");
  const { busy, error, run, setError } = useAction();
  const [all, setAll] = useState(false);
  const [review, setReview] = useState<Review | null>(null);
  const amount = useRef<HTMLInputElement>(null);
  const wallet = from === "wallet";
  const { sendable, rent, waiting } = home.vault;
  const pick = (f: From) => {
    setFrom(f);
    setAll(false);
    setError(null);
  };
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    void run(async () => {
      const to = field(f, "to");
      if (all) return setReview(await call<Review>({ type: "review", kind: "sendAll", to }));
      const lamports = toLamports(field(f, "amount"));
      if (!wallet && lamports > BigInt(sendable)) {
        throw new Error(`Your Vault can send up to ${exactSol(sendable)} SOL and stay open; tick "Empty and close this Vault" to send everything`);
      }
      setReview(await call<Review>({ type: "review", kind: wallet ? "walletSend" : "send", to, lamports: lamports.toString() }));
    });
  };
  // Confirm sends exactly what the review showed: the receiver as the worker decoded it and the worker's amount.
  const confirm = (r: Review) =>
    run(async () => {
      if (r.kind === "sendAll") await call({ type: "sendAll", to: r.to });
      else await call({ type: r.kind, to: r.to, lamports: r.lamports });
      await onDone();
    });
  return (
    <section className="screen">
      <form className="card" onSubmit={submit} hidden={!!review}>
        <fieldset className="switch" data-testid="from">
          <legend>From</legend>
          {(["wallet", "vault"] as const).map((f) => (
            <label key={f} className={from === f ? "on" : undefined}>
              <input type="radio" name="from" value={f} checked={from === f} disabled={f === "vault" && !vaultOpen} onChange={() => pick(f)} />
              {f === "wallet" ? "Wallet" : "Vault"}
            </label>
          ))}
        </fieldset>
        {!wallet && waiting && (
          <p className="note" data-testid="send-waiting">
            First, your earlier Vault send that has not arrived yet goes out, exactly as it was signed.
          </p>
        )}
        {/* Focused on open, so a copied address goes in with Ctrl+V and no click (no clipboard permission is needed for that). */}
        <Field label="To (Solana address)">
          <textarea name="to" rows={2} required autoComplete="off" spellCheck={false} autoFocus />
        </Field>
        {!all && <AmountField key={from} available={wallet ? home.wallet.lamports : sendable} max={wallet ? home.wallet.maxSend : sendable} input={amount} placeholder="0.1" />}
        {wallet && vaultOpen && <p className="hint">Max leaves a little SOL in your Wallet to pay your Vault's network fees.</p>}
        {!wallet && !all && <p className="hint">A small {exactSol(rent)} SOL stays locked while the Vault is open.</p>}
        {!wallet && (
          <label className="check">
            <input type="checkbox" checked={all} onChange={(e) => setAll(e.currentTarget.checked)} />
            <span>Empty and close this Vault ({exactSol(sendable)} SOL)</span>
          </label>
        )}
        {all && (
          <p className="warn" data-testid="close-warning">
            Closing is for good: this Vault's address is never used again, and its {exactSol(rent)} SOL stays locked in the closed account. A
            later deposit opens a new Vault at a new address.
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

/** Everything a signature will commit to, as the worker decoded it. Nothing is signed until Confirm. Which key signs is behind Details. */
function ReviewCard({ review, busy, error, onConfirm, onEdit }: { review: Review; busy: boolean; error: string | null; onConfirm: () => void; onEdit: () => void }) {
  const { kind, to, lamports, fee, feePayer, key, waitingKey, warnings } = review;
  return (
    <div className="card" data-testid="review">
      <h2>Check before you send</h2>
      <dl className="facts">
        <dt>To</dt>
        <dd className="addr-full mono" data-testid="review-to" data-address={to}>
          {groups(to)}
        </dd>
        <dt>Amount</dt>
        <dd data-testid="review-amount" data-lamports={lamports}>
          {exactSol(BigInt(lamports))} SOL{kind === "sendAll" && ", everything your Vault can send; it closes for good"}
        </dd>
        <dt>From</dt>
        <dd>{key === null ? "Your Wallet" : "Your Vault"}</dd>
        <dt>Network fee</dt>
        <dd data-testid="review-fee" data-lamports={fee}>
          {exactSol(fee)} SOL, paid by the Wallet <span className="mono">{short(feePayer)}</span>
        </dd>
      </dl>
      {waitingKey !== null && (
        <p className="warn" data-testid="review-waiting" data-key={waitingKey}>
          First, your earlier Vault send that has not arrived yet goes out, exactly as it was signed.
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
      <details className="more">
        <summary>Details</summary>
        <dl className="facts">
          <dt>Signed by</dt>
          <dd data-testid="review-key" data-key={key ?? "wallet"}>
            {key === null ? "The Wallet's ordinary key (Ed25519)." : `One-time key ${key}, once. Key ${key + 1} takes over after it.`}
            {waitingKey !== null && ` Key ${waitingKey}'s waiting send goes out first, with its same signature.`}
          </dd>
        </dl>
      </details>
      <ErrorLine error={error} />
      <button className="btn primary block" disabled={busy} onClick={onConfirm}>
        {busy ? "Sending…" : "Confirm"}
      </button>
      <button type="button" className="link" disabled={busy} onClick={onEdit}>
        Back to edit
      </button>
    </div>
  );
}

/** A QR code of `text`, drawn on a canvas in the popup (lean-qr, bundled: nothing is fetched). The code holds the plain address, which
 *  every wallet and exchange reads. */
function QrCode({ text, label = "QR code of the address", dense = false }: { text: string; label?: string; dense?: boolean }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    generate(text).toCanvas(canvas.current!, { on: [30, 36, 51, 255], off: [255, 255, 255, 255], pad: 4 });
  }, [text]);
  return <canvas ref={canvas} className={`qr${dense ? " dense" : ""}`} data-testid="qr" role="img" aria-label={label} />;
}

/** Receive: one screen, a row each for the Wallet and the Vault, each with Copy and a QR code. */
function Receive({ home }: { home: Home }) {
  type Row = From | "cold";
  const [qr, setQr] = useState<Row | null>(null);
  const [copied, setCopied] = useState<Row | null>(null);
  // The vault's address is shown only while its root on chain is ours (the worker gives none otherwise).
  const rows: { which: Row; name: string; address: string | null; line: string }[] = [
    { which: "wallet", name: "Wallet", address: home.wallet.address, line: "Send SOL here from an exchange or another wallet." },
    {
      which: "vault",
      name: "Vault",
      address: home.vault.address,
      line: home.vault.address
        ? "Goes straight into your Vault."
        : home.vault.state === "closed"
          ? "Closed. Your next deposit opens a new one."
          : home.vault.state === "none"
            ? "Opens with your first deposit."
            : "In use from another device.",
    },
    ...(home.cold?.state === "open" ? [{ which: "cold" as const, name: "Cold vault", address: home.cold.address, line: "Goes straight into your cold vault." }] : []),
  ];
  const copy = async (which: Row, address: string) => {
    await navigator.clipboard.writeText(address);
    setCopied(which);
  };
  return (
    <section className="screen">
      <div className="card receive">
        {rows.map(({ which, name, address, line }) => (
          <div key={which} className="receive-row" data-testid={`receive-${which}`}>
            <div className="receive-head">
              <div>
                <strong>{name}</strong>
                {address && <span className="mono sub"> {short(address)}</span>}
                <p className="sub">{line}</p>
              </div>
              {address && (
                <div className="receive-buttons">
                  <button className="btn soft small" onClick={() => void copy(which, address)}>
                    {copied === which ? "Copied" : "Copy"}
                  </button>
                  <button className="btn ghost small" aria-expanded={qr === which} onClick={() => setQr(qr === which ? null : which)}>
                    QR
                  </button>
                </div>
              )}
            </div>
            {address && qr === which && (
              <div className="qr-box">
                <QrCode text={address} />
                <p className="addr-full mono" data-testid="receive-address">
                  {groups(address)}
                </p>
              </div>
            )}
          </div>
        ))}
        <p className="note">{Network} SOL only.</p>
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
 *  Copy. The secret lives in this screen's state only: Hide, leaving the screen, or the wallet locking drops it. Then the limits. */
function Settings({ onLocked, onLimits }: { onLocked: () => void; onLimits: () => void }) {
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
        <>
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
          <div className="card">
            <h2>About</h2>
            <p className="note">What the Vault protects, and a few tips.</p>
            <button className="btn soft block" onClick={onLimits}>
              {LIMITS_TITLE}
            </button>
          </div>
        </>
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

/** A sheet over the screen, with Close in reach (Escape and a click outside close it too). */
function SheetFrame({ title, testid, onClose, children }: { title: string; testid?: string; onClose: () => void; children: ReactNode }) {
  const sheet = useRef<HTMLDivElement>(null);
  useEffect(() => {
    sheet.current?.focus({ preventScroll: true });
    const esc = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    addEventListener("keydown", esc);
    return () => removeEventListener("keydown", esc);
  }, [onClose]);
  return (
    <div className="sheet-back" onClick={onClose}>
      <div
        ref={sheet}
        tabIndex={-1}
        className="sheet"
        role="dialog"
        aria-modal="true"
        aria-labelledby="sheet-title"
        data-testid={testid}
        onClick={(e) => e.stopPropagation()}
      >
        <h2 id="sheet-title">{title}</h2>
        {children}
        <div className="sheet-foot">
          <button className="btn soft block" onClick={onClose}>
            Close
          </button>
        </div>
      </div>
    </div>
  );
}

function LimitsSheet({ onClose }: { onClose: () => void }) {
  const [limits, setLimits] = useState<Limits | null>(null);
  useEffect(() => {
    call<Limits>({ type: "limits" }).then(setLimits, () => setLimits({ immutable: false, program: "" }));
  }, []);
  return (
    <SheetFrame title="What this is" onClose={onClose}>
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
      <h3>{LIMITS_TITLE}</h3>
      <ol className="limits">
        {SHOWN_LIMITS.map((l) => (
          <li key={l}>
            {l}
            {l === LIMITS[2] && limits?.immutable && (
              <span className="sub" data-testid="limit-3-note">
                Not for our own {cluster.name} copy, which this wallet uses: its upgrade key was removed for good (checked on chain above).
              </span>
            )}
          </li>
        ))}
      </ol>
    </SheetFrame>
  );
}

/** The Wallet's Details: its full address and what kind of account it is. */
function WalletDetails({ home, onClose }: { home: Home; onClose: () => void }) {
  return (
    <SheetFrame title="Wallet details" testid="wallet-details" onClose={onClose}>
      <dl className="facts">
        <dt>Address</dt>
        <dd className="addr-full mono" data-testid="wallet-address" data-address={home.wallet.address}>
          {groups(home.wallet.address)}
        </dd>
        <dt>Key</dt>
        <dd>An ordinary Solana key (Ed25519), from your recovery phrase.</dd>
        <dt>Fees</dt>
        <dd>The Wallet pays the network fee of every Vault action.</dd>
      </dl>
    </SheetFrame>
  );
}

/** The Vault's Details: what stays off the main screens: its address, the one-time keys, the live key's root, and the rent it keeps
 *  locked. */
function VaultDetails({ home, onClose }: { home: Home; onClose: () => void }) {
  const { vault } = home;
  return (
    <SheetFrame title="Vault details" testid="vault-details" onClose={onClose}>
      {vault.state === "open" && (
        <>
          <dl className="facts">
            <dt>Address</dt>
            <dd className="addr-full mono" data-testid="vault-address" data-address={vault.address}>
              {groups(vault.address!)}
            </dd>
          </dl>
          <KeyChain key={vault.key} live={vault.key} />
          <p className="machine" data-testid="vault-key" data-key={vault.key}>
            key {vault.key} of 2³² · root <Ticker id="root" text={vault.root.slice(0, 8)} />…
          </p>
          <p className="note">
            Each send from the Vault is signed once by one-time key {vault.key}; then key {vault.key + 1} takes over. The address stays the
            same. While it is open the Vault keeps {exactSol(vault.rent)} SOL of rent locked; Send can move everything above it.
          </p>
          {vault.waiting && (
            <p className="note" data-testid="vault-waiting-details">
              Key {vault.key} signed a send that has not landed yet{vault.refused ? `, and the chain refused it: ${vault.refused}` : ""}. Only that
              exact send can ever go out with key {vault.key}.
            </p>
          )}
        </>
      )}
      {vault.state === "none" && (
        <p className="note">
          Not opened yet. Your first deposit opens it: one-time key 0 signs that once, and {exactSol(vault.rent)} SOL of rent stays locked in it.
        </p>
      )}
      {vault.state === "closed" && (
        <p className="note" data-testid="vault-closed-details">
          Closed for good: everything above its rent was sent out, and its address and keys are never used again. Your next deposit opens a
          new vault (vault {vault.number + 1}) at a new address.
        </p>
      )}
      {vault.state === "elsewhere" && (
        <p className="note">
          The vault on chain is at a different key than this device knows, so nothing is signed here. Use this recovery phrase on one device
          only.
        </p>
      )}
    </SheetFrame>
  );
}

// ---------- the cold vault: its recovery phrase is only in Quanto Offline, on a computer that is never online ----------

/** Add a cold vault: paste Quanto Offline's setup code (or the address of one set up already). Continue shows the address to compare
 *  with Quanto Offline's and what setting it up costs; Set up sends it, paid by the Wallet. */
function ColdAdd({ onDone }: { onDone: () => Promise<void> }) {
  const { busy, error, run, setError } = useAction();
  const [text, setText] = useState("");
  const [check, setCheck] = useState<ColdCheck | null>(null);
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    void run(async () => {
      if (!check) return setCheck(await call<ColdCheck>({ type: "coldCheck", text }));
      await call({ type: "coldAdd", text });
      await onDone();
    });
  };
  return (
    <section className="screen">
      <form className="card" onSubmit={submit}>
        <p className="note">
          A cold vault keeps its recovery phrase on a computer that is never online, in Quanto Offline. This wallet only watches it and sends
          what you sign there. Your Wallet pays the network fees.
        </p>
        <Field label="Setup code from Quanto Offline">
          <textarea
            name="setup"
            rows={4}
            required
            spellCheck={false}
            autoComplete="off"
            autoFocus
            value={text}
            onChange={(e) => {
              setText(e.currentTarget.value);
              setCheck(null);
              setError(null);
            }}
          />
        </Field>
        <p className="hint">Set up already, on another device? Paste its address instead.</p>
        {check && (
          <div className="cold-check" data-testid="cold-check">
            <dl className="facts">
              <dt>Cold vault</dt>
              <dd className="addr-full mono" data-testid="cold-check-address" data-address={check.address}>
                {groups(check.address)}
              </dd>
            </dl>
            <p className="note">Check it is the address Quanto Offline shows.</p>
            {check.setUp ? (
              <p className="note" data-testid="cold-set-up">
                It is set up already, so adding it sends nothing.
              </p>
            ) : (
              <p className="note" data-testid="cold-setup-cost" data-lamports={check.locked} data-fee={check.fee}>
                Setting it up keeps {exactSol(check.locked)} SOL from your Wallet locked in it for good, and the network fee is {exactSol(check.fee)} SOL.
              </p>
            )}
          </div>
        )}
        <ErrorLine error={error} />
        <button className="btn primary block" disabled={busy}>
          {busy ? (check ? "Setting up…" : "Checking…") : !check ? "Continue" : check.setUp ? "Add" : "Set up"}
        </button>
      </form>
    </section>
  );
}

/** Prepare spend: to and amount; the worker checks them and makes the request (nothing is signed here). Then the request, to take to
 *  Quanto Offline: Copy, a .json file, a QR code. A request still waiting is shown again. */
function ColdSpend({ cold, onImport }: { cold: Cold; onImport: () => void }) {
  const { busy, error, run } = useAction();
  const [prepared, setPrepared] = useState<ColdPrepared | null>(cold.prepared);
  const amount = useRef<HTMLInputElement>(null);
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    void run(async () => {
      const lamports = toLamports(field(f, "amount"));
      setPrepared(await call<ColdPrepared>({ type: "coldPrepare", to: field(f, "to"), lamports: lamports.toString() }));
    });
  };
  if (prepared) return <ColdRequest prepared={prepared} onImport={onImport} onAnother={() => setPrepared(null)} />;
  return (
    <section className="screen">
      <form className="card" onSubmit={submit}>
        <p className="note">Prepare the spend here, sign it in Quanto Offline on your offline computer, then import the signature here.</p>
        <Field label="To (Solana address)">
          <textarea name="to" rows={2} required autoComplete="off" spellCheck={false} autoFocus />
        </Field>
        <AmountField available={cold.sendable} max={cold.sendable} input={amount} placeholder="0.1" />
        <p className="hint">Your Wallet pays the network fee. A small amount stays locked while the cold vault is open.</p>
        <ErrorLine error={error} />
        <button className="btn primary block" disabled={busy}>
          {busy ? "Checking…" : "Prepare spend"}
        </button>
      </form>
    </section>
  );
}

/** The request for Quanto Offline: what it asks to sign, then Copy, Download .json and the QR code. */
function ColdRequest({ prepared, onImport, onAnother }: { prepared: ColdPrepared; onImport: () => void; onAnother: () => void }) {
  const { to, lamports, fee, feePayer, text, json } = prepared;
  const [qr, setQr] = useState(false);
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    await navigator.clipboard.writeText(text);
    setCopied(true);
  };
  return (
    <section className="screen">
      <div className="card" data-testid="cold-request">
        <h2>Sign it on your offline computer</h2>
        <dl className="facts">
          <dt>To</dt>
          <dd className="addr-full mono" data-testid="cold-request-to" data-address={to}>
            {groups(to)}
          </dd>
          <dt>Amount</dt>
          <dd data-testid="cold-request-amount" data-lamports={lamports}>
            {exactSol(BigInt(lamports))} SOL
          </dd>
          <dt>From</dt>
          <dd>Your cold vault</dd>
          <dt>Network fee</dt>
          <dd data-testid="cold-request-fee" data-lamports={fee}>
            {exactSol(fee)} SOL, paid by the Wallet <span className="mono">{short(feePayer)}</span>
          </dd>
        </dl>
        <ol className="steps">
          <li>Take this request to Quanto Offline: copy it, save the file to a USB stick, or show the QR code.</li>
          <li>Check it there, and sign.</li>
          <li>Bring the signature back and import it here. It is sent at once.</li>
        </ol>
        <div className="row">
          <button className="btn soft small" onClick={() => void copy()}>
            {copied ? "Copied" : "Copy"}
          </button>
          <a className="btn soft small" href={`data:application/json;charset=utf-8,${encodeURIComponent(json)}`} download="quanto-spend-request.json">
            Download .json
          </a>
          <button className="btn ghost small" aria-expanded={qr} onClick={() => setQr(!qr)}>
            QR
          </button>
        </div>
        {qr && (
          <div className="qr-box">
            <QrCode text={text} label="QR code of the spend request" dense />
          </div>
        )}
        <button className="btn primary block" onClick={onImport}>
          Import signature
        </button>
        <button type="button" className="link" onClick={onAnother}>
          Prepare a different spend
        </button>
      </div>
    </section>
  );
}

/** Import signature: Quanto Offline's signature, pasted or from its file. The worker checks it against the request prepared here and
 *  sends it at once; then the result. */
function ColdImport({ onDone }: { onDone: () => Promise<void> }) {
  const { busy, error, run } = useAction();
  const [text, setText] = useState("");
  const [sent, setSent] = useState<ColdSent | null>(null);
  const file = useRef<HTMLInputElement>(null);
  const send = (t: string) => run(async () => setSent(await call<ColdSent>({ type: "coldImport", text: t })));
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    void send(text);
  };
  const choose = () => {
    // A popup closes when a file dialog takes the focus: the file is chosen in a tab of the wallet, at this screen.
    if (browser.extension.getViews({ type: "popup" }).includes(window)) {
      void browser.tabs.create({ url: browser.runtime.getURL(`/popup.html${IMPORT_TAB}`) });
      return window.close();
    }
    file.current!.click();
  };
  if (sent) {
    return (
      <section className="screen">
        <div className="card" data-testid="cold-sent" data-txid={sent.txid}>
          <h2>{sent.txid ? "Sent" : "Sent already"}</h2>
          <p className="note" data-testid="cold-sent-line" data-lamports={sent.lamports} data-address={sent.to}>
            {exactSol(BigInt(sent.lamports))} SOL from your cold vault to <span className="mono">{short(sent.to)}</span>.
          </p>
          {sent.url && (
            <a className="link" href={sent.url} target="_blank" rel="noreferrer">
              View on Solana Explorer ↗
            </a>
          )}
          <button className="btn primary block" onClick={() => void onDone()}>
            Done
          </button>
        </div>
      </section>
    );
  }
  return (
    <section className="screen">
      <form className="card" onSubmit={submit}>
        <p className="note">The signature Quanto Offline made for the spend you prepared here. It is checked against that spend, then sent at once.</p>
        <Field label="Signature from Quanto Offline">
          <textarea name="signature" rows={5} spellCheck={false} autoComplete="off" autoFocus value={text} onChange={(e) => setText(e.currentTarget.value)} />
        </Field>
        <input
          ref={file}
          type="file"
          accept=".json,application/json"
          hidden
          data-testid="signature-file"
          onChange={(e) => {
            const f = e.currentTarget.files?.[0];
            e.currentTarget.value = "";
            if (f) void f.text().then((t) => (setText(t), send(t)));
          }}
        />
        <ErrorLine error={error} />
        <button className="btn primary block" disabled={busy || !text.trim()}>
          {busy ? "Sending…" : "Import and send"}
        </button>
        <button type="button" className="btn soft block" disabled={busy} onClick={choose}>
          Choose the .json file
        </button>
      </form>
    </section>
  );
}

/** The cold vault's Details: its address, its root on chain, and what this device does and does not hold for it. */
function ColdDetails({ cold, onClose }: { cold: Cold; onClose: () => void }) {
  return (
    <SheetFrame title="Cold vault details" testid="cold-details" onClose={onClose}>
      <dl className="facts">
        <dt>Address</dt>
        <dd className="addr-full mono" data-testid="cold-address" data-address={cold.address}>
          {groups(cold.address)}
        </dd>
      </dl>
      {cold.state === "open" && (
        <p className="machine" data-testid="cold-root" data-root={cold.root}>
          root {cold.root.slice(0, 8)}…
        </p>
      )}
      <p className="note">
        Its recovery phrase and one-time keys are only in Quanto Offline, on your offline computer: this device holds no secret for it. It
        watches the balance, prepares each spend for Quanto Offline to sign, and sends the signature that comes back, the network fee paid by
        your Wallet. Each spend is signed once by the next one-time key; the address stays the same.
        {cold.state === "open" && ` While it is open it keeps ${exactSol(cold.rent)} SOL of rent locked.`}
      </p>
      {cold.state === "closed" && (
        <p className="note" data-testid="cold-closed-details">
          Closed for good: its address and keys are never used again.
        </p>
      )}
    </SheetFrame>
  );
}
