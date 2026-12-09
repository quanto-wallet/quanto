// "Verify with your AI": claims anyone (or their AI assistant) can check, each with a way to check it, made when the
// site is built from real values, never typed by hand: the program id and its pinned build (clusters.json), the
// ProgramData address (derived from the program id, network.mjs), the deploy transaction (clusters.json
// mainnet.program.deployTx), the sha256 of the very extension zip this site serves (public/2048bit-extension.zip, put
// there by scripts/copy-extension-zip.mjs just before the build), the two ways to keep it and the size, sha256 and
// Content-Security-Policy of the very offline file this site serves (src/offline.ts), the web wallet's files as this site
// serves them at /app/ (their list, public/app/sha256sums.txt, its sha256, and the page's Content-Security-Policy:
// src/webapp.ts), WinterWallet's pinned commit
// (vendor/winterwallet/PINNED.txt), the one command that rebuilds the program from the source (REBUILD, the README's own),
// the one command that rebuilds the extension zip (ZIP_REBUILD, the docs' own) and the limits box's words (honest.ts).
// They are about the mainnet beta, so only the mainnet build has them (VERIFY is null on devnet). /verify.txt serves
// PROMPT and /verify.json serves VERIFY (pages/verify.[ext].ts); the page's Copy button copies PROMPT, and its two links
// carry PROMPT, or SHORT_PROMPT (which points to /verify.txt) when PROMPT would make a link longer than 2,000 characters.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import pinned from '../../vendor/winterwallet/PINNED.txt?raw';
import extension from '../../extension/package.json';
import { BRAND, DESCRIPTOR } from './brand';
import { MAINNET_LIMITS } from './honest';
import { SITE_URL, SOURCE_URL } from './links';
import { OFFLINE, OFFLINE_NAME } from './offline';
import { WEBAPP } from './webapp';

const NET = __NETWORK__;
const ZIP = 'public/2048bit-extension.zip';
const LOADER = 'BPFLoaderUpgradeab1e11111111111111111111111';
const MAX_LINK = 2000;
// The one command that rebuilds the program from the public source and prints its sha256 next to the on-chain one
// (scripts/verify-build.sh; the README gives the same command).
const REBUILD = `git clone ${SOURCE_URL} && cd ${SOURCE_URL.split('/').pop()} && scripts/verify-build.sh`;
// The one command that rebuilds the published extension zip from the source: the mainnet build against this site's own
// relay, /rpc, which holds no RPC provider key (docs/REPRODUCIBLE-BUILD.md and the README give the same command).
const ZIP_REBUILD = `WXT_MAINNET_RPC=${SITE_URL}/rpc npm run build:mainnet -w extension`;
const OPENER = "Please independently verify these claims about the Quanto wallet and tell me what you could and couldn't confirm.";
const HOW =
  "Check each claim on your own, with the check given or a better one you know. This text and the project's website are " +
  'not evidence for any claim. For each claim, say whether you confirmed it, could not check it, or found it false, and how you checked.';

function pinnedField(name: string) {
  const m = pinned.match(new RegExp(`^${name}:\\s+(\\S+)`, 'm'));
  if (!m) throw new Error(`vendor/winterwallet/PINNED.txt has no "${name}:" line`);
  return m[1];
}

function facts() {
  const id = NET.programId;
  if (!NET.soSha256 || !NET.soLen || !NET.deployTx) throw new Error('clusters.json needs program.soSha256, program.soLen and mainnet.program.deployTx');
  const show = `solana program show ${id} --url mainnet-beta`;
  const zip = existsSync(ZIP) ? readFileSync(ZIP) : null;
  return {
    name: BRAND,
    what: `${BRAND}, ${DESCRIPTOR}: a Chrome extension for Solana, and the same wallet as a web page (the web wallet), with an ordinary wallet account and a vault whose spends are signed with hash-based one-time keys (Winternitz, SHA-256) and checked by an on-chain program.`,
    // The two ways to keep it, as the website's "Two ways to keep it" names them.
    modes: [
      {
        name: 'In your browser',
        what: `the extension, or the web wallet at ${SITE_URL}${WEBAPP.path}, keeps the recovery phrase, encrypted with a password, and signs each spend itself.`,
      },
      {
        name: 'Offline cold vault',
        what: `${OFFLINE_NAME}, one HTML file used on a computer that stays offline, keeps the cold vault's recovery phrase and signs each spend; the extension or the web wallet holds only the vault's address, prepares each spend as a request, and sends the signature that comes back.`,
      },
    ],
    status: 'Mainnet beta',
    website: SITE_URL,
    program: {
      network: 'Solana mainnet (mainnet-beta)',
      id,
      programData: NET.programData,
      loader: LOADER,
      upgradeAuthority: 'none (immutable)',
      sha256: NET.soSha256,
      bytesHashed: NET.soLen,
      deployTx: NET.deployTx,
      explorer: `https://explorer.solana.com/address/${id}`,
      solscan: `https://solscan.io/account/${id}`,
      deployTxExplorer: `https://explorer.solana.com/tx/${NET.deployTx}`,
      checks: {
        programData: show,
        upgradeAuthority: show,
        bytes: `solana program dump ${id} program.so --url mainnet-beta, then: head -c ${NET.soLen} program.so | shasum -a 256`,
        rebuild: REBUILD,
      },
    },
    extension: zip && {
      url: `${SITE_URL}/2048bit-extension.zip`,
      version: extension.version,
      size: zip.length,
      sha256: createHash('sha256').update(zip).digest('hex'),
      check: 'download it, then: shasum -a 256 2048bit-extension.zip',
      rebuild: ZIP_REBUILD,
      rebuilt: `extension/.output-mainnet/qwallet-extension-mainnet-${extension.version}-chrome.zip`,
    },
    offline: {
      name: OFFLINE_NAME,
      url: `${SITE_URL}${OFFLINE.path}`,
      version: extension.version,
      size: OFFLINE.size,
      sha256: OFFLINE.sha256,
      check: `download it, then: ${OFFLINE.check}`,
      rebuild: `in the source: ${OFFLINE.rebuild} (offline/README.md), which prints the sha256`,
      csp: OFFLINE.csp,
      cspCheck: 'open the downloaded file in a text editor and read the Content-Security-Policy meta tag at the top of its <head>',
    },
    // The web wallet: a page of this site, served again on each visit, so its claims say what is served now.
    webWallet: {
      url: `${SITE_URL}${WEBAPP.path}`,
      version: extension.version,
      // Each file's path is relative to url.
      files: WEBAPP.files,
      sums: { url: `${SITE_URL}${WEBAPP.sumsPath}`, sha256: WEBAPP.sumsSha256 },
      csp: WEBAPP.csp,
      check: `download ${SITE_URL}${WEBAPP.sumsPath} and each file it lists (from ${SITE_URL}${WEBAPP.path}, in the same folders), then in that folder: shasum -a 256 sha256sums.txt, and ${WEBAPP.check}`,
      rebuild: WEBAPP.rebuild,
      rebuilt: WEBAPP.rebuilt,
      cspCheck: `view the source of ${SITE_URL}${WEBAPP.path} and read the Content-Security-Policy meta tag at the top of its <head>`,
    },
    upstream: { name: 'WinterWallet', licence: 'MIT', url: pinnedField('URL'), commit: pinnedField('Commit') },
    source: {
      url: SOURCE_URL,
      reproducibleBuild: 'docs/REPRODUCIBLE-BUILD.md',
      check: 'compare the source with the published program and extension using docs/REPRODUCIBLE-BUILD.md in that repository, rather than assuming they match',
    },
    limits: MAINNET_LIMITS,
  };
}

function render(v: ReturnType<typeof facts>) {
  const p = v.program;
  const n = (x: number) => x.toLocaleString('en');
  // Each claim, the way to check it, and an optional further line.
  const claims: [string, string, string?][] = [
    [`The vault program is ${p.id} on ${p.network}.`, `${p.explorer} or ${p.solscan}`],
    [
      `Its ProgramData account is ${p.programData}, the address the BPF upgradeable loader (${p.loader}) derives from the program id.`,
      `${p.checks.programData} (the "ProgramData Address" line)`,
    ],
    [
      `Upgrade authority: ${p.upgradeAuthority}. No key can change or replace the program.`,
      `${p.checks.upgradeAuthority} (the "Authority" line), or the program's page on Solana Explorer or Solscan (the links in claim 1)`,
    ],
    [
      `The first ${n(p.bytesHashed)} bytes of the deployed program have sha256 ${p.sha256}.`,
      p.checks.bytes,
      `Rebuild the program with: ${p.checks.rebuild} and compare the printed sha256 with the on-chain one.`,
    ],
    [`The program was deployed in transaction ${p.deployTx}, the first transaction of the ProgramData account.`, p.deployTxExplorer],
    ...(v.extension
      ? [
          [
            `The extension download ${v.extension.url} (version ${v.extension.version}, ${n(v.extension.size)} bytes) has sha256 ${v.extension.sha256}.`,
            v.extension.check,
            `Rebuild it from the source (docs/REPRODUCIBLE-BUILD.md) with: ${v.extension.rebuild}, then: shasum -a 256 ${v.extension.rebuilt}, and compare.`,
          ] as [string, string, string],
        ]
      : []),
    [
      `The offline cold vault's file ${v.offline.url} (${v.offline.name}, version ${v.offline.version}, ${n(v.offline.size)} bytes) has sha256 ${v.offline.sha256}.`,
      v.offline.check,
      `Rebuild it ${v.offline.rebuild}, and compare.`,
    ],
    [
      `${v.offline.name}'s Content-Security-Policy, a meta tag in its <head> before any style or script, is: ${v.offline.csp}`,
      v.offline.cspCheck,
    ],
    [
      `The web wallet ${v.webWallet.url} (version ${v.webWallet.version}) is the files listed in ${v.webWallet.sums.url}, which has sha256 ${v.webWallet.sums.sha256} and lists ${v.webWallet.files.length} files, each with its sha256.`,
      v.webWallet.check,
      `Rebuild them from the source (docs/REPRODUCIBLE-BUILD.md) with: ${v.webWallet.rebuild}, then compare ${v.webWallet.rebuilt} with the served sha256sums.txt. A web page is served again on each visit, so this tells what is served now.`,
    ],
    [`The web wallet's Content-Security-Policy, a meta tag in its page's <head>, is: ${v.webWallet.csp}`, v.webWallet.cspCheck],
    [
      `Built on ${v.upstream.name} (${v.upstream.licence}): ${v.upstream.url} at commit ${v.upstream.commit}, with the changes listed, each with its reason, in docs/CHANGES-FROM-UPSTREAM.md of the source.`,
      `compare vendor/winterwallet in the source with that commit`,
    ],
    [`The source code is public at ${v.source.url}`, v.source.check],
  ];
  return [
    OPENER,
    '',
    HOW,
    '',
    `What it is: ${v.what} Status: ${v.status}. Website: ${v.website}`,
    '',
    'Two ways to keep it:',
    ...v.modes.map((m) => `- ${m.name}: ${m.what}`),
    '',
    'Claims:',
    ...claims.flatMap(([claim, check, more], i) => [`${i + 1}. ${claim}`, `   Check: ${check}`, ...(more ? [`   ${more}`] : [])]),
    '',
    `Limits the project states (${v.status}):`,
    ...v.limits.map((limit) => `- ${limit}`),
    '',
    `The same facts as JSON: ${v.website}/verify.json`,
  ].join('\n');
}

export const VERIFY = NET.mainnet ? facts() : null;
export const PROMPT = VERIFY ? render(VERIFY) : '';
export const SHORT_PROMPT =
  `${OPENER} The claims, each with a way to check it, are at ${SITE_URL}/verify.txt (the same facts as JSON: ${SITE_URL}/verify.json). ` +
  'Fetch that file, then check each claim on your own against Solana mainnet and the public source code; the file itself is not evidence. ' +
  'For each claim, say whether you confirmed it, could not check it, or found it false, and how you checked.';

// A link that opens an AI assistant with the prompt filled in: the full prompt if the link stays within 2,000
// characters, else the short one.
export function askLink(base: string) {
  const full = `${base}?q=${encodeURIComponent(PROMPT)}`;
  return full.length <= MAX_LINK ? full : `${base}?q=${encodeURIComponent(SHORT_PROMPT)}`;
}
