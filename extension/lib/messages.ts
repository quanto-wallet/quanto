// What the popup may ask the background worker, and what comes back. Amounts are lamports.
export type Request =
  /** poll: a screen that shows a secret (the recovery phrase screen, Settings) checking every 5 seconds that the wallet is still open,
   *  so the secret leaves the screen when it locks; it also keeps Chrome from stopping the worker, and it is not a person (auto-lock). */
  | { type: "status"; poll?: boolean }
  /** A new wallet: new words, sealed under this password at once; the reply is what the recovery phrase screen shows. */
  | { type: "create"; password: string }
  | { type: "restore"; words: string; password: string }
  /** Settings: the recovery phrase or the Wallet account's private key, only for the right password. */
  | { type: "reveal"; what: "phrase" | "privateKey"; password: string }
  /** Home's "Back up your recovery phrase": the recovery phrase screen again, while a new wallet's phrase is not backed up yet and the
   *  wallet is unlocked (locked: "Locked", the password first). */
  | { type: "backup" }
  /** The person ticked "I saved my recovery phrase" and pressed Continue: the "not backed up yet" mark goes. */
  | { type: "backedUp" }
  /** The popup is copying a secret: the worker clears the clipboard 60 s later (lib/clipboard.ts). */
  | { type: "copied" }
  | { type: "unlock"; password: string }
  | { type: "lock" }
  /** poll: the Home screen's 5-second refresh, which does not count as a person using the wallet (auto-lock). */
  | { type: "home"; poll?: boolean }
  | { type: "deposit"; lamports: string }
  | { type: "send"; to: string; lamports: string }
  | { type: "sendAll"; to: string }
  /** A plain SOL transfer from the Wallet, signed by its ordinary key (not the vault). */
  | { type: "walletSend"; to: string; lamports: string }
  /** Send once more exactly the signed vault send the chain refused (it is never sent again on its own). */
  | { type: "retry" }
  /** What a send would do, as the worker decodes and checks it; nothing is signed. The popup's review screen shows it. */
  | { type: "review"; kind: Review["kind"]; to: string; lamports?: string }
  | { type: "activity" }
  | { type: "limits" };

/** What a new wallet shows once, on its recovery phrase screen, and the popup holds only while that screen is open. */
export interface Created {
  words: string[];
  /** The Wallet account's private key in base58 (lib/payer.ts privateKey), the form Phantom and other Solana wallets import. */
  privateKey: string;
}

export interface Status {
  phase: "empty" | "locked" | "unlocked";
  practice: boolean;
  rpc: string;
}

export interface Home {
  /** A new wallet whose recovery phrase is not backed up yet: from create until "I saved my recovery phrase" is ticked (home's line). */
  backupDue: boolean;
  wallet: {
    address: string;
    lamports: number;
    /** Send's Max from the Wallet: the balance less the network fee and, while a vault is open, less the fee reserve the vault's sends
     *  need (lib/wallet.ts feeReserve); with no vault open it may empty the Wallet. */
    maxSend: number;
    /** Deposit's Max: the balance less the fee reserve, and less the vault account's rent when this deposit opens a vault. */
    maxDeposit: number;
  };
  vault: {
    /** none: never opened; open: on chain at this device's key; closed: sent all (its address and keys are never used again; the next
     *  deposit opens the next vault); elsewhere: on chain at another key */
    state: "none" | "open" | "closed" | "elsewhere";
    /** Which vault of these words on this network: 0, then 1 after the first closes, and so on. */
    number: number;
    /** Only while the vault is open at our key; never after close. */
    address: string | null;
    lamports: number;
    /** Most the vault can send and stay open: balance minus the rent-exempt minimum, minus a waiting withdraw that goes out first. */
    sendable: number;
    rent: number;
    /** The live one-time key: the root on chain is this key's. */
    key: number;
    /** This key already signed a send that has not landed; the next vault action sends it first, same signature. */
    waiting: boolean;
    /** The chain refused that waiting send (its error); it is not sent again on its own. */
    refused: string | null;
    /** The live key's root (the one on chain). */
    root: string;
  };
}

/** The review before every signature (audit M4): the popup signs only after the person confirms exactly this. */
export interface Review {
  kind: "send" | "sendAll" | "walletSend";
  /** The receiver as the worker decoded it. */
  to: string;
  /** Exactly what the receiver gets, lamports (Send all: the vault's whole balance now, less a waiting send that goes first). */
  lamports: string;
  /** The network fee for this send, lamports, all of it paid by the Wallet (feePayer). */
  fee: number;
  feePayer: string;
  /** The one-time key that signs, or null: the Wallet's ordinary key signs (a Wallet send). */
  key: number | null;
  /** A signed vault send that has not landed goes out first with its same signature: its key, or null. */
  waitingKey: number | null;
  /** Warnings about the receiver, shown above Confirm (a receiver the chain would refuse is refused before the review). */
  warnings: string[];
}

export interface ActivityRow {
  signature: string;
  label: string;
  time: number | null;
  ok: boolean;
  url: string;
}

export interface Limits {
  immutable: boolean;
  program: string;
}

export type Reply<T> = { ok: true; value: T } | { ok: false; error: string };
