// Protects the tests' own reads of a public Solana RPC (scripts/rpc-read.ts), both ways they are made: the web e2e's chain reads (a
// web3.js Connection whose fetch is readFetch, as web/e2e/web.e2e.ts makes it) and the site tests' rpc() (site/tests/chain.ts).
// A local fake RPC answers the way a busy public one does: HTTP 429 with a JSON-RPC error 429 in its body (api.devnet.solana.com on
// 8 Dec 2026: {"code": 429, "message":"Connection rate limits exceeded"}), a server error, an answer that never comes, a dropped
// connection, a Retry-After header (RFC 9110 section 10.2.3, in seconds). Expected: those are waited out and the right answer comes
// back; a wrong answer comes back as it came, so the caller's check of it fails; a JSON-RPC error that is not a rate limit fails
// at once; a send goes once; an RPC that stays busy fails within the read's time limit, naming the method and the last status.
// The time limits here are short (FAST: 1 s a read; 3 s where a Retry-After of 2 s must fit) so the file runs in seconds; the tests
// use the defaults.
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { Connection, PublicKey } from "@solana/web3.js";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { rpc } from "../../site/tests/chain";
import { readFetch, type Patience } from "../rpc-read";

const FAST: Patience = { tryMs: 200, readMs: 1_000, firstWaitMs: 10 };
const KEY = new PublicKey("11111111111111111111111111111112");
/** What the fake chain holds for KEY. */
const BALANCE = 1_234_567;

type Answer = { status?: number; headers?: Record<string, string>; result?: unknown; error?: { code: number; message: string } } | "no answer" | "dropped";
const balance = (lamports: number): Answer => ({ result: { context: { slot: 1 }, value: lamports } });
/** The public devnet RPC's refusal, as it came on 8 Dec 2026. */
const busy = (headers?: Record<string, string>): Answer => ({ status: 429, headers, error: { code: 429, message: "Connection rate limits exceeded" } });
const serverError = (status: number): Answer => ({ status, error: { code: -32000, message: "upstream" } });

/** The fake's next answers, in order; the last one is given again for every later request. */
let answers: Answer[] = [];
/** Each request the fake got: its JSON-RPC method and when. */
let seen: { method: string; at: number }[] = [];
let server: Server;
let url = "";

beforeAll(async () => {
  server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const call = JSON.parse(body) as { id: unknown; method: string };
      seen.push({ method: call.method, at: Date.now() });
      const a = answers.length > 1 ? answers.shift()! : answers[0]!;
      if (a === "no answer") return;
      if (a === "dropped") return void req.socket.destroy();
      res.writeHead(a.status ?? 200, { "content-type": "application/json", ...a.headers });
      res.end(JSON.stringify({ jsonrpc: "2.0", id: call.id, ...(a.error ? { error: a.error } : { result: a.result }) }));
    });
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => {
  server.closeAllConnections();
  server.close();
});
beforeEach(() => {
  answers = [];
  seen = [];
});

/** The web e2e's Connection (web/e2e/web.e2e.ts), with these time limits. */
const connection = (p: Patience) => new Connection(url, { commitment: "confirmed", fetch: (input, init) => readFetch(input, init, p) });
/** KEY's balance, and a send, each way the tests reach the chain. */
const ways: [string, (p?: Patience) => Promise<number>, () => Promise<unknown>][] = [
  ["the web e2e's Connection", (p = FAST) => connection(p).getBalance(KEY), () => connection(FAST).sendRawTransaction(Buffer.alloc(64))],
  [
    "the site tests' rpc()",
    async (p = FAST) => (await rpc(url, "getBalance", [KEY.toBase58()], p)).value,
    () => rpc(url, "sendTransaction", [Buffer.alloc(64).toString("base64"), { encoding: "base64" }], FAST),
  ],
];

describe.each(ways)("%s", (_name, read, send) => {
  it("five 429s in a row, then the right answer: the right answer, from the 6th request", { timeout: 10_000 }, async () => {
    answers = [busy(), busy(), busy(), busy(), busy(), balance(BALANCE)];
    expect(await read()).toBe(BALANCE);
    expect(seen.length).toBe(6);
  });

  it("a server error (503, then 502), no answer within a try's time limit, a dropped connection, then the right answer: the right answer, from the 5th request", { timeout: 10_000 }, async () => {
    answers = [serverError(503), serverError(502), "no answer", "dropped", balance(BALANCE)];
    expect(await read()).toBe(BALANCE);
    expect(seen.length).toBe(5);
  });

  it("a 429 with Retry-After: 2: the next request comes no sooner than 2 s later, and the right answer comes back", { timeout: 10_000 }, async () => {
    answers = [busy({ "retry-after": "2" }), balance(BALANCE)];
    expect(await read({ ...FAST, readMs: 3_000 })).toBe(BALANCE);
    expect(seen.length).toBe(2);
    expect(seen[1]!.at - seen[0]!.at).toBeGreaterThanOrEqual(2_000);
  });

  it("a wrong answer after a 429 comes back as it came, so a check of the right value fails", { timeout: 10_000 }, async () => {
    answers = [busy(), balance(BALANCE + 1)];
    await expect(read().then((lamports) => expect(lamports).toBe(BALANCE))).rejects.toThrow(`expected ${BALANCE + 1} to be ${BALANCE}`);
    expect(seen.length).toBe(2);
  });

  it("a JSON-RPC error that is not a rate limit fails at once: one request, the RPC's message", { timeout: 10_000 }, async () => {
    answers = [{ error: { code: -32602, message: "Invalid param: WrongSize" } }];
    await expect(read()).rejects.toThrow("Invalid param: WrongSize");
    expect(seen.length).toBe(1);
  });

  it("a send is not a read: sendTransaction answered 503 is not asked again", { timeout: 10_000 }, async () => {
    answers = [serverError(503)];
    await expect(send()).rejects.toThrow();
    expect(seen.map((s) => s.method)).toEqual(["sendTransaction"]);
  });

  it("429 every time: it fails within the read's time limit, naming the method and HTTP 429, after asking more than once", { timeout: 10_000 }, async () => {
    answers = [busy()];
    const t0 = Date.now();
    await expect(read()).rejects.toThrow(/getBalance: HTTP 429/);
    expect(Date.now() - t0).toBeLessThanOrEqual(FAST.readMs! + 500);
    expect(seen.length).toBeGreaterThan(1);
  });

  it("no answer every time: it fails within the read's time limit, naming the method and that no answer came", { timeout: 10_000 }, async () => {
    answers = ["no answer"];
    const t0 = Date.now();
    await expect(read()).rejects.toThrow(/getBalance: no answer within/);
    expect(Date.now() - t0).toBeLessThanOrEqual(FAST.readMs! + 500);
    expect(seen.length).toBeGreaterThan(1);
  });
});
