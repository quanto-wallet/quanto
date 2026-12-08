// Quanto Offline: the offline side of the cold vault, for a computer that stays offline. The recovery phrase stays here, sealed with
// a password in this browser's storage (src/store.ts). The file shows the vault's address and its setup code, and signs the spends
// that Quanto on an online device prepares, each once and only after the person has checked it. It never connects to anything: its
// CSP allows no connection (offline/build.mjs), and offline/e2e counts every request (none). Signing is core/src/cold.ts; the
// one-time rule's record of every signature made here is in this browser's storage, and nothing is signed when that storage does not
// work. The phrase and the password work as in the extension (extension/lib/seal.ts, password.ts; create and restore as in
// extension/lib/wallet.ts).
import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import { generate } from "lean-qr";
import { findPosition, generateMnemonic, root, sign, verify } from "qwallet-signer";
import {
  coldInitialize,
  coldJson,
  coldSign,
  coldStoreKey,
  coldText,
  coldVault,
  loadKeys,
  parseColdRequest,
  type ColdRequest,
  type ColdResponse,
  type Network,
  type WasmSigner,
} from "qwallet-core";
import clusters from "../../clusters.json" with { type: "json" };
import markUrl from "../../design/mark.svg";
import { NAME } from "../../extension/lib/cluster";
import { MIN_PASSWORD, passwordHint, passwordRefusal } from "../../extension/lib/password";
import { seal, unseal, type Sealed } from "../../extension/lib/seal";
import { exactSol } from "../../extension/lib/sol";
import { NETWORK, SEALED, STORAGE_REFUSED, pageStorage, storageRefusal } from "./store";

type NetworkName = "mainnet" | "devnet";
type Net = Network & { title: string };
/** The two networks (clusters.json). One phrase has separate keys on each (their keyWallet), so a vault on each. */
const NETWORKS: Record<NetworkName, Net> = {
  mainnet: { ...clusters.mainnet, title: "Mainnet beta" },
  devnet: { ...clusters.devnet, title: "Devnet" },
};
const TITLE = `${NAME} Offline`;
const signer: WasmSigner = { root, sign, findPosition, verify };

type Phase =
  | { name: "refused"; why: string }
  | { name: "welcome" }
  | { name: "create" }
  | { name: "phrase"; words: string }
  | { name: "restore"; back: "welcome" | "unlock" }
  | { name: "unlock" }
  | { name: "vault"; words: string };

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const field = (f: FormData, name: string) => String(f.get(name) ?? "");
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

/** Signing and the setup code, one at a time, across every tab of this file: two at once must never both sign with one key. */
const oneAtATime = <T,>(fn: () => Promise<T>): Promise<T> => (navigator.locks ? navigator.locks.request("quanto-offline-sign", fn) : fn());

/** The storage must work before anything is signed: the signature's record is kept there first (core's signOnce). */
function storageOk() {
  if (storageRefusal()) throw new Error(STORAGE_REFUSED);
}

/** 24 new words, as the extension makes them. */
const newPhrase = () => generateMnemonic(crypto.getRandomValues(new Uint8Array(32)));

/** The typed words, as the extension reads them: 24 words that pass BIP-39's check. */
function typedPhrase(input: string): string {
  const words = input.trim().toLowerCase().split(/\s+/).join(" ");
  if (words.split(" ").length !== 24) throw new Error("Enter all 24 words");
  try {
    root(words, NETWORKS.mainnet.keyWallet, 0, 0);
  } catch {
    throw new Error("This is not a valid recovery phrase: a word is wrong or out of order");
  }
  return words;
}

/** Seal the words with the password and keep them in this browser's storage. */
async function keep(words: string, password: string) {
  const weak = passwordRefusal(password);
  if (weak) throw new Error(weak);
  storageOk();
  await pageStorage.set(SEALED, await seal(words, password));
}

function download(name: string, text: string) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type: "application/json" }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
}

export function App() {
  const [phase, setPhase] = useState<Phase>(() => {
    const why = storageRefusal();
    if (why) return { name: "refused", why };
    return localStorage.getItem(SEALED) ? { name: "unlock" } : { name: "welcome" };
  });
  return (
    <div className="page">
      <header className="bar">
        <img src={markUrl} width="24" height="24" alt="" />
        <span className="wordmark">{TITLE}</span>
        {phase.name === "vault" && (
          <span className="bar-end">
            <button className="icon-btn" onClick={() => setPhase({ name: "unlock" })} aria-label="Lock" title="Lock">
              <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true">
                <rect x="3.5" y="8" width="11" height="8" rx="2" fill="none" stroke="currentColor" strokeWidth="1.6" />
                <path d="M6 8V5.8a3 3 0 0 1 6 0V8" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
              </svg>
            </button>
          </span>
        )}
      </header>
      <main>
        {phase.name === "refused" && <Refused why={phase.why} />}
        {phase.name === "welcome" && <Welcome onCreate={() => setPhase({ name: "create" })} onRestore={() => setPhase({ name: "restore", back: "welcome" })} />}
        {phase.name === "create" && <NewPassword onCreated={(words) => setPhase({ name: "phrase", words })} onBack={() => setPhase({ name: "welcome" })} />}
        {phase.name === "phrase" && <Phrase words={phase.words} onDone={() => setPhase({ name: "vault", words: phase.words })} />}
        {phase.name === "restore" && <Restore onRestored={(words) => setPhase({ name: "vault", words })} onBack={() => setPhase(phase.back === "unlock" ? { name: "unlock" } : { name: "welcome" })} />}
        {phase.name === "unlock" && <Unlock onUnlocked={(words) => setPhase({ name: "vault", words })} onRestore={() => setPhase({ name: "restore", back: "unlock" })} />}
        {phase.name === "vault" && <VaultScreen words={phase.words} />}
      </main>
      <footer className="foot" data-testid="browser-note">
        <p>
          Use this file in Chrome or Chromium, in a normal window, on a computer that stays offline. Chrome keeps this file's records (your
          sealed phrase and every signature it made) for every copy of the file on this computer; other browsers may keep a separate record
          for each copy.
        </p>
        <p className="mono">
          {TITLE} {__QUANTO_VERSION__}
        </p>
      </footer>
    </div>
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

function Refused({ why }: { why: string }) {
  return (
    <section className="screen">
      <div className="card">
        <h2>This file cannot sign here</h2>
        <p className="error" role="alert" data-testid="storage-refused">
          {why}
        </p>
      </div>
    </section>
  );
}

function Welcome({ onCreate, onRestore }: { onCreate: () => void; onRestore: () => void }) {
  return (
    <section className="screen center">
      <img className="hero-mark" src={markUrl} width="80" height="80" alt="" />
      <div className="card hero">
        <h1>{TITLE}</h1>
        <p className="lede">
          Keeps the recovery phrase of your quantum-resistant Solana vault on a computer that stays offline. It signs spends and never
          connects to anything.
        </p>
        <button className="btn primary block" onClick={onCreate}>
          Create a new recovery phrase
        </button>
        <button className="btn soft block" onClick={onRestore}>
          I already have a recovery phrase
        </button>
      </div>
    </section>
  );
}

/** The one-time keys behind the vault: the same phrase signing in two places can lose funds (DECISION.md section 2). */
function OneDevice() {
  return (
    <p className="warn" data-testid="one-device">
      Use this phrase in one place at a time. Before you sign with it on another computer, send every spend you signed here.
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

/** Create, step 1: the password. The new words are sealed and kept before they are shown. */
function NewPassword({ onCreated, onBack }: { onCreated: (words: string) => void; onBack: () => void }) {
  const { busy, error, run } = useAction();
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    void run(async () => {
      const p = password(f);
      // The phrase on screen must be the one kept: a phrase already here is never replaced by a second create (as in the extension).
      if (await pageStorage.get(SEALED)) throw new Error("This browser already has a recovery phrase");
      const words = newPhrase();
      await keep(words, p);
      onCreated(words);
    });
  };
  return (
    <section className="screen">
      <form className="card" onSubmit={submit}>
        <h2>Set a password</h2>
        <p className="note">It unlocks this file on this computer only. It cannot bring back your recovery phrase.</p>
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

/** Create, step 2: the recovery phrase, shown once. */
function Phrase({ words, onDone }: { words: string; onDone: () => void }) {
  const [saved, setSaved] = useState(false);
  return (
    <section className="screen">
      <div className="card">
        <h2>Your recovery phrase</h2>
        <p className="note">
          Write these 24 words down in order and keep them offline: they are the only way back into your vault. Anyone who has them can take
          your money. Never type them on a computer that goes online.
        </p>
        <OneDevice />
        <WordGrid words={words.split(" ")} />
        <label className="check">
          <input type="checkbox" checked={saved} onChange={(e) => setSaved(e.currentTarget.checked)} />
          <span>I wrote down my recovery phrase</span>
        </label>
        <button className="btn primary block" disabled={!saved} onClick={onDone}>
          Continue
        </button>
      </div>
    </section>
  );
}

function Restore({ onRestored, onBack }: { onRestored: (words: string) => void; onBack: () => void }) {
  const { busy, error, run } = useAction();
  const [count, setCount] = useState(0);
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    void run(async () => {
      const words = typedPhrase(field(f, "words"));
      await keep(words, password(f));
      onRestored(words);
    });
  };
  return (
    <section className="screen">
      <form className="card" onSubmit={submit}>
        <h2>Restore with your recovery phrase</h2>
        <OneDevice />
        <Field label={`Type your recovery phrase · ${count} of 24 words`}>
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

function Unlock({ onUnlocked, onRestore }: { onUnlocked: (words: string) => void; onRestore: () => void }) {
  const { busy, error, run } = useAction();
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    void run(async () => {
      const sealed = (await pageStorage.get(SEALED)) as Sealed | null;
      if (!sealed) throw new Error("No recovery phrase in this browser");
      onUnlocked(await unseal(sealed, field(f, "password")));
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

/** A QR code of `text`, drawn on a canvas (lean-qr, inside this file). */
function QrCode({ text, label, dense, testid }: { text: string; label: string; dense?: boolean; testid: string }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    generate(text).toCanvas(canvas.current!, { on: [30, 36, 51, 255], off: [255, 255, 255, 255], pad: 4 });
  }, [text]);
  return <canvas ref={canvas} className={dense ? "qr dense" : "qr"} data-testid={testid} role="img" aria-label={label} />;
}

function CopyButton({ text, label }: { text: string; label: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      className="btn soft"
      onClick={() =>
        void navigator.clipboard.writeText(text).then(
          () => setCopied(true),
          () => {},
        )
      }
    >
      {copied ? "Copied" : label}
    </button>
  );
}

/** A signature for the online side: the text, a .json file and a QR code. */
function Output({ response, fileName, testid, qrLabel }: { response: ColdResponse; fileName: string; testid: string; qrLabel: string }) {
  const text = coldText(response);
  return (
    <div className="output" data-testid={testid}>
      <textarea className="mono" readOnly rows={5} value={text} data-testid={`${testid}-text`} aria-label={qrLabel.replace("QR code of", "Text of")} />
      <div className="row">
        <CopyButton text={text} label="Copy" />
        <button className="btn soft" data-testid={`${testid}-download`} onClick={() => download(fileName, coldJson(response))}>
          Download file
        </button>
      </div>
      <QrCode text={text} label={qrLabel} dense testid={`${testid}-qr`} />
    </div>
  );
}

/** Every signature this browser made with these words, by network: the one-time rule's records (no secret in them). */
async function signingLog(words: string) {
  const vaults = [];
  for (const network of Object.values(NETWORKS)) {
    const o = { network, signer, mnemonic: words };
    const record = await pageStorage.get(coldStoreKey(o));
    if (record) vaults.push({ network: network.name, ...coldVault(o), record });
  }
  return `${JSON.stringify({ format: "quanto-signing-log", version: 1, vaults }, null, 2)}\n`;
}

function VaultScreen({ words }: { words: string }) {
  const [net, setNet] = useState<NetworkName>(() => (localStorage.getItem(NETWORK) === "devnet" ? "devnet" : "mainnet"));
  const [view, setView] = useState<"home" | "sign">("home");
  const [setup, setSetup] = useState<ColdResponse | null>(null);
  const { busy, error, run } = useAction();
  const network = NETWORKS[net];
  const vault = useMemo(() => coldVault({ network, signer, mnemonic: words }), [network, words]);
  const pick = (n: NetworkName) => {
    localStorage.setItem(NETWORK, n);
    setNet(n);
    setSetup(null);
  };
  const showSetup = () =>
    run(async () => {
      storageOk();
      setSetup(await oneAtATime(() => coldInitialize({ network, signer, mnemonic: words, storage: pageStorage })));
    });
  const exportLog = () => run(async () => download("quanto-signing-log.json", await signingLog(words)));

  if (view === "sign") return <SignSpend words={words} onBack={() => setView("home")} />;
  return (
    <section className="screen">
      <div className="card vault" data-testid="vault">
        <fieldset className="switch" data-testid="network">
          <legend>Network</legend>
          {(["mainnet", "devnet"] as const).map((n) => (
            <label key={n} className={net === n ? "on" : undefined}>
              <input type="radio" name="network" value={n} checked={net === n} onChange={() => pick(n)} />
              {NETWORKS[n].title}
            </label>
          ))}
        </fieldset>
        <h2>Your cold vault</h2>
        <div className="qr-box">
          <QrCode text={vault.address} label="QR code of the vault's address" testid="vault-qr" />
          <p className="addr-full mono" data-testid="vault-address" data-address={vault.address}>
            {groups(vault.address)}
          </p>
        </div>
        <CopyButton text={vault.address} label="Copy address" />
        <p className="note">Deposits go to this address once the vault is set up. {network.title} SOL only.</p>
      </div>
      <div className="card" data-testid="setup">
        <h2>Set it up once</h2>
        <p className="note">
          Before the first deposit: in Quanto on your online device, choose "Add a cold vault" and paste this setup code. The Wallet
          there pays the network fee.
        </p>
        {setup ? (
          <Output response={setup} fileName={`quanto-setup-${vault.address.slice(0, 8)}.json`} testid="setup-code" qrLabel="QR code of the setup code" />
        ) : (
          <button className="btn soft block" disabled={busy} onClick={() => void showSetup()}>
            Show setup code
          </button>
        )}
      </div>
      <div className="card">
        <h2>Sign a spend</h2>
        <p className="note">Quanto on your online device prepares each spend from this vault as a request. Paste it or open its file here, check it, then sign.</p>
        <button className="btn primary block" onClick={() => setView("sign")}>
          Sign a spend
        </button>
        <button className="btn soft block" disabled={busy} onClick={() => void exportLog()}>
          Export signing log
        </button>
        <p className="hint">The signing log lists every signature this browser made with this phrase (no secret in it).</p>
        <ErrorLine error={error} />
      </div>
    </section>
  );
}

/** The spend in plain words: what the signature lets the online side do, and who pays its fee. */
function SpendWords({ request: r }: { request: ColdRequest }) {
  const to = <span className="mono">{r.spend.receiver}</span>;
  const fee = <span className="mono">{r.feePayer}</span>;
  return (
    <p className="spend" data-testid="spend-words">
      {r.spend.kind === "withdraw" ? (
        <>
          Send <strong>{exactSol(BigInt(r.spend.lamports))} SOL</strong> to {to}
        </>
      ) : (
        <>
          Send <strong>everything in the vault</strong> to {to} and close the vault
        </>
      )}{" "}
      (fee paid by {fee})
    </p>
  );
}

/** The network of a request: one of the two, with its own program; any other is refused before anything is shown. */
function networkOf(r: ColdRequest): Net {
  const n = Object.values(NETWORKS).find((x) => x.name === r.network && x.programId === r.programId);
  if (!n) throw new Error(`This request is for ${r.network} (program ${r.programId}), which this file does not sign for. Nothing is signed.`);
  return n;
}

function SignSpend({ words, onBack }: { words: string; onBack: () => void }) {
  const [text, setText] = useState("");
  const [checked, setChecked] = useState<{ request: ColdRequest; network: Net } | null>(null);
  const [signed, setSigned] = useState<{ response: ColdResponse; again: boolean } | null>(null);
  const { busy, error, run, setError } = useAction();

  const check = (input: string) =>
    run(async () => {
      setChecked(null);
      const request = parseColdRequest(input);
      const network = networkOf(request);
      const ours = coldVault({ network, signer, mnemonic: words });
      if (request.vaultId !== ours.vaultId) {
        throw new Error(`This request is for the vault ${request.vault}, not for this phrase's vault ${ours.address} on ${network.title}. Nothing is signed.`);
      }
      setChecked({ request, network });
    });
  const open = (file: File | undefined) => {
    if (!file) return;
    void file.text().then(
      (t) => {
        setText(t);
        void check(t);
      },
      (e) => setError(errorText(e)),
    );
  };
  const confirm = (c: { request: ColdRequest; network: Net }) =>
    run(async () => {
      storageOk();
      const o = { network: c.network, signer, mnemonic: words, storage: pageStorage };
      const response = await oneAtATime(async () => {
        const before = await loadKeys(pageStorage, coldStoreKey(o));
        const response = await coldSign(o, c.request);
        return { response, again: before.signed?.[response.position]?.signature === response.signature };
      });
      setSigned(response);
    });

  if (signed) {
    const { response, again } = signed;
    return (
      <section className="screen">
        <div className="card" data-testid="signed">
          <h2>Signed</h2>
          {again && (
            <p className="note" data-testid="signed-again">
              This spend was signed here before: this is its same signature.
            </p>
          )}
          <p className="note">
            Give this to Quanto on your online device (Import signature): it sends the spend. Send it before you sign anything with this phrase
            on another computer.
          </p>
          <Output response={response} fileName={`quanto-signed-key-${response.position}.json`} testid="response" qrLabel="QR code of the signature" />
          <button className="btn primary block" onClick={onBack}>
            Done
          </button>
        </div>
      </section>
    );
  }
  return (
    <section className="screen">
      {!checked ? (
        <form
          className="card"
          onSubmit={(e) => {
            e.preventDefault();
            void check(text);
          }}
        >
          <h2>Sign a spend</h2>
          <Field label="Paste the request">
            <textarea name="request" rows={6} required spellCheck={false} autoComplete="off" value={text} onChange={(e) => setText(e.currentTarget.value)} />
          </Field>
          <label className="btn soft block file">
            Open a request file
            <input type="file" accept=".json,application/json,text/plain" data-testid="request-file" onChange={(e) => open(e.currentTarget.files?.[0])} />
          </label>
          <ErrorLine error={error} />
          <button className="btn primary block" disabled={busy}>
            Check the request
          </button>
          <button type="button" className="link" onClick={onBack}>
            Back
          </button>
        </form>
      ) : (
        <div className="card" data-testid="review">
          <h2>Check before you sign</h2>
          <SpendWords request={checked.request} />
          <dl className="facts">
            <dt>Network</dt>
            <dd data-testid="review-network">{checked.network.title}</dd>
            <dt>From</dt>
            <dd className="mono" data-testid="review-vault">
              {checked.request.vault}
            </dd>
          </dl>
          <p className="warn">Compare the address with where you mean to send it, character by character. Once signed, this spend can go out as it is.</p>
          <ErrorLine error={error} />
          <button className="btn primary block" disabled={busy} data-testid="sign" onClick={() => void confirm(checked)}>
            {busy ? "Signing…" : "Sign"}
          </button>
          <button
            type="button"
            className="link"
            disabled={busy}
            onClick={() => {
              setChecked(null);
              setError(null);
            }}
          >
            Cancel
          </button>
        </div>
      )}
    </section>
  );
}
