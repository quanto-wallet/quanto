// The tests' own read of a program's status, straight from the chain in Node (read only: getAccountInfo), written
// apart from the page's code: it decodes the raw Program account itself and hashes with node:crypto. The expected
// build is clusters.json's pin (program.soSha256 / soLen), set from the program's own build.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

export const clusters = JSON.parse(readFileSync(new URL('../../clusters.json', import.meta.url), 'utf8'));
const LOADER = 'BPFLoaderUpgradeab1e11111111111111111111111';

export function base58(bytes: Uint8Array) {
  const abc = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
  let n = BigInt('0x' + (Buffer.from(bytes).toString('hex') || '0'));
  let s = '';
  for (; n > 0n; n /= 58n) s = abc[Number(n % 58n)] + s;
  for (const b of bytes) { if (b) break; s = '1' + s; }
  return s;
}

export async function rpc(url: string, method: string, params: unknown[] = []): Promise<any> {
  for (let attempt = 1; ; attempt++) {
    const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
    const body = await res.json().catch(() => null);
    if ((res.status === 429 || body?.error?.code === 429) && attempt < 4) {
      await new Promise((r) => setTimeout(r, 1000 * attempt));
      continue;
    }
    if (!res.ok || !body || body.error) throw new Error(`${method}: ${body?.error?.message ?? `HTTP ${res.status}`}`);
    return body.result;
  }
}

export type ChainStatus = { state: 'none' | 'other' | 'upgradeable' | 'differs' | 'immutable'; programData?: string; authority?: string | null; size?: number; sha256?: string | null };

export async function chainStatus(url: string, programId: string): Promise<ChainStatus> {
  const acc = (await rpc(url, 'getAccountInfo', [programId, { encoding: 'base64' }])).value;
  if (!acc) return { state: 'none' };
  const raw = Buffer.from(acc.data[0], 'base64');
  // An upgradeable-loader Program account: u32 tag 2, then the 32-byte address of its ProgramData account.
  if (!acc.executable || acc.owner !== LOADER || raw.length < 36 || raw.readUInt32LE(0) !== 2) return { state: 'other' };
  const programData = base58(raw.subarray(4, 36));
  const pd = (await rpc(url, 'getAccountInfo', [programData, { encoding: 'base64' }])).value;
  if (!pd) return { state: 'other' };
  // ProgramData: u32 tag 3, u64 slot, Option<Pubkey> authority (1 + 32 bytes), then the program bytes.
  const data = Buffer.from(pd.data[0], 'base64');
  const authority = data[12] === 1 ? base58(data.subarray(13, 45)) : null;
  const { soLen, soSha256 } = clusters.program;
  const sha256 = Number.isInteger(soLen) && data.length >= 45 + soLen ? createHash('sha256').update(data.subarray(45, 45 + soLen)).digest('hex') : null;
  const state = authority ? 'upgradeable' : sha256 !== null && sha256 === soSha256 ? 'immutable' : 'differs';
  return { state, programData, authority, size: data.length - 45, sha256 };
}

// The panel's headline for each state (the page's words).
export const STATUS_WORDS: Record<ChainStatus['state'], string> = {
  none: 'Not deployed.',
  other: 'Not a deployed program.',
  upgradeable: 'Deployed, upgradeable.',
  differs: 'Deployed, immutable, not our build.',
  immutable: 'Deployed, immutable.',
};
