// /verify.txt (the verification prompt, word for word what the page's Copy button copies) and /verify.json (the same
// facts as data), made at build time by src/verify.ts. Mainnet build only: the devnet build has neither.
import { PROMPT, VERIFY } from '../verify';

export function getStaticPaths() {
  return VERIFY ? [{ params: { ext: 'txt' } }, { params: { ext: 'json' } }] : [];
}

export const GET = ({ params }: { params: { ext: string } }) =>
  params.ext === 'txt'
    ? new Response(`${PROMPT}\n`, { headers: { 'content-type': 'text/plain; charset=utf-8' } })
    : new Response(`${JSON.stringify(VERIFY, null, 2)}\n`, { headers: { 'content-type': 'application/json' } });
