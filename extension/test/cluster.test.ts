// The build's network: devnet by default, mainnet beta with WXT_NETWORK=mainnet. Expected values are the project's decisions
// (the program ids; the labels without "unaudited" or a cap, the badge "Mainnet beta"; no deposit cap) and the
// chains' own genesis hashes (`solana genesis-hash` against api.devnet / api.mainnet-beta, read 7 Dec 2026 ~16:50 UTC).
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import clusters from "../../clusters.json" with { type: "json" };
import { assertGenesis, csp, pickCluster } from "../lib/cluster";
import { LIMITS, TRUE_SENTENCE } from "../lib/words";

const DEVNET_GENESIS = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";
const MAINNET_GENESIS = "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d";
const chainSays = (hash: string) => ({ getGenesisHash: async () => hash });

describe("cluster selection", () => {
  it("no setting: devnet, with its own label and no banner", () => {
    const c = pickCluster({});
    expect(c).toMatchObject({ name: "devnet", rpc: "https://api.devnet.solana.com", genesisHash: DEVNET_GENESIS, explorerCluster: "devnet" });
    expect(c.programId).toBe("FZQ3qZKCycJn2aFGzn2KJQPkKbH1FxPND7dRbGPi1qmf");
    expect(c.label).toBe("Quantum-resistant vault on Solana. Hash-based one-time signatures. Experimental, devnet only.");
    expect(c.banner).toBeNull();
    expect(c.practice).toBe(false);
  });

  it("WXT_NETWORK=mainnet: the mainnet entry, the mainnet label and the badge 'Mainnet beta'", () => {
    const c = pickCluster({ network: "mainnet" });
    expect(c).toMatchObject({ name: "mainnet", rpc: "https://api.mainnet-beta.solana.com", genesisHash: MAINNET_GENESIS, explorerCluster: "mainnet-beta" });
    expect(c.programId).toBe("BKrqz732uS2yjqPqu8wAQicmpXBW88e9FG5XyjvJS4gh");
    expect(c.label).toBe("Quantum-resistant vault on Solana. Hash-based one-time signatures. Mainnet beta.");
    expect(c.banner).toBe("Mainnet beta");
  });

  it("WXT_MAINNET_RPC replaces the mainnet RPC only: https, and never on a devnet build", () => {
    expect(pickCluster({ network: "mainnet", mainnetRpc: "https://rpc.example.org/k" }).rpc).toBe("https://rpc.example.org/k");
    expect(() => pickCluster({ network: "mainnet", mainnetRpc: "http://rpc.example.org" })).toThrow(/https/);
    expect(() => pickCluster({ mainnetRpc: "https://rpc.example.org" })).toThrow(/mainnet build/);
  });

  it("an unknown network or a practice RPC that is not a local validator is refused", () => {
    expect(() => pickCluster({ network: "testnet" })).toThrow(/devnet or mainnet/);
    expect(() => pickCluster({ practiceRpc: "https://api.devnet.solana.com" })).toThrow(/local validator/);
  });

  it("a practice build talks to its local validator under the chosen network's rules", () => {
    const c = pickCluster({ network: "mainnet", practiceRpc: "http://127.0.0.1:18899" });
    expect(c).toMatchObject({ practice: true, rpc: "http://127.0.0.1:18899", name: "mainnet", banner: "Mainnet beta" });
    expect(pickCluster({ practiceRpc: "http://127.0.0.1:18899" })).toMatchObject({ practice: true, name: "devnet", banner: null });
  });

  it("the words shown never claim more than they should: no 'quantum proof', no audit at all (neither 'unaudited' nor 'audited'), no review, no cap", () => {
    for (const c of [pickCluster({}), pickCluster({ network: "mainnet" })]) {
      const text = [c.label, c.banner ?? "", TRUE_SENTENCE, ...LIMITS].join(" ");
      expect(text).not.toMatch(/quantum[- ]proof|quantum-safe|NIST standard/i);
      expect(text).not.toMatch(/audit/i);
      expect(text).not.toMatch(/independent review/i); // as on the site: neither a review nor its absence is mentioned
      expect(text).not.toMatch(/\bcap(s|ped)?\b/i);
    }
  });
});

describe("the manifest's description is the network's label (what the Chrome store and chrome://extensions show)", () => {
  afterEach(() => void vi.unstubAllEnvs());
  it("devnet and mainnet: the labels, with no audit and no cap", async () => {
    for (const [network, label] of [
      ["devnet", "Quantum-resistant vault on Solana. Hash-based one-time signatures. Experimental, devnet only."],
      ["mainnet", "Quantum-resistant vault on Solana. Hash-based one-time signatures. Mainnet beta."],
    ]) {
      vi.stubEnv("WXT_NETWORK", network);
      vi.stubEnv("WXT_MAINNET_RPC", "");
      vi.stubEnv("WXT_PRACTICE_RPC", "");
      vi.resetModules();
      const config = (await import("../wxt.config")).default as { manifest: { description: string } };
      expect(config.manifest.description, network).toBe(label);
    }
  });
});

describe("the manifest Chrome and the Chrome Web Store read (developer.chrome.com: manifest description, minimum_chrome_version, icons)", () => {
  afterEach(() => void vi.unstubAllEnvs());
  it("both networks: a description of at most 132 characters, minimum_chrome_version 109 (the first Chrome with the offscreen API the clipboard clear uses), and icons 16, 32, 48 and 128 from design/icons", async () => {
    for (const network of ["devnet", "mainnet"]) {
      vi.stubEnv("WXT_NETWORK", network);
      vi.stubEnv("WXT_MAINNET_RPC", "");
      vi.stubEnv("WXT_PRACTICE_RPC", "");
      vi.resetModules();
      const config = (await import("../wxt.config")).default as { manifest: { description: string; minimum_chrome_version?: string; icons: Record<string, string> } };
      expect(config.manifest.description.length, network).toBeLessThanOrEqual(132);
      expect(config.manifest.minimum_chrome_version, network).toBe("109");
      expect(Object.keys(config.manifest.icons).sort((a, b) => Number(a) - Number(b)), network).toEqual(["16", "32", "48", "128"]);
      for (const size of [16, 32, 48, 128]) {
        // design/icons holds a real PNG of that size for each (the build copies it to the manifest's path).
        const png = readFileSync(new URL(`../../design/icons/icon-${size}.png`, import.meta.url));
        expect([png.readUInt32BE(16), png.readUInt32BE(20)], `icon-${size}.png`).toEqual([size, size]);
      }
    }
  });
});

describe("clusters.json names only files the public repository has", () => {
  it("every repository path in it (program.source and the note) is a tracked file", () => {
    const text = JSON.stringify(clusters);
    const paths = [...text.matchAll(/\b[\w.-]+(?:\/[\w.-]+)+\.(?:md|json|ts|rs|so)\b/g)].map((m) => m[0]);
    expect(paths.length, "clusters.json says where the program's changes are described").toBeGreaterThan(0);
    const tracked = new Set(execFileSync("git", ["-C", fileURLToPath(new URL("../..", import.meta.url)), "ls-files"], { encoding: "utf8" }).split("\n"));
    for (const path of paths) expect(tracked.has(path), path).toBe(true);
    expect(clusters.program.source).toMatch(/^WinterWallet 672fc678\b/);
  });
});

describe("the extension's bundle holds only the clusters.json fields its code reads (wxt.config.ts, lib/cluster.ts bundledClusters)", () => {
  it("every import of clusters.json in the build gets each network's facts and the program build, the same values as the file, and not its internal note", async () => {
    vi.resetModules();
    const config = (await import("../wxt.config")).default as { vite: () => { plugins?: { load?: (id: string) => string | null }[] } };
    const path = fileURLToPath(new URL("../../clusters.json", import.meta.url));
    const loaded = (config.vite().plugins ?? []).map((p) => p.load?.(path)).find((x) => typeof x === "string");
    expect(loaded, "what the build gives an import of clusters.json").toBeTypeOf("string");
    const bundled = JSON.parse(loaded!);
    const facts = ["rpc", "genesisHash", "programId", "explorerCluster", "label", "keyWallet"] as const;
    for (const network of ["devnet", "mainnet"] as const) {
      expect(bundled[network], network).toEqual(Object.fromEntries(facts.map((k) => [k, clusters[network][k]])));
    }
    expect(bundled.program).toEqual({ soSha256: clusters.program.soSha256, soLen: clusters.program.soLen });
    expect(Object.keys(bundled).sort()).toEqual(["devnet", "mainnet", "program"]);
    expect(loaded).not.toContain(clusters.note);
    expect(loaded).not.toMatch(/audit/i);
  });
});

describe("a mainnet build's bundle has no devnet wording", () => {
  it("in a mainnet build every import of clusters.json gets mainnet's label but not devnet's (its 'Experimental, devnet only' sentence), so no screen of the mainnet extension can show it", async () => {
    vi.resetModules();
    vi.stubEnv("WXT_NETWORK", "mainnet");
    onTestFinished(() => {
      vi.unstubAllEnvs();
    });
    const config = (await import("../wxt.config")).default as { vite: () => { plugins?: { load?: (id: string) => string | null }[] } };
    const path = fileURLToPath(new URL("../../clusters.json", import.meta.url));
    const loaded = (config.vite().plugins ?? []).map((p) => p.load?.(path)).find((x) => typeof x === "string");
    const bundled = JSON.parse(loaded!);
    expect(bundled.mainnet.label).toBe(clusters.mainnet.label);
    expect(loaded).not.toContain(clusters.devnet.label);
    expect(loaded).not.toMatch(/Experimental|devnet only/i);
  });
});

describe("genesis lock", () => {
  it("a mainnet build refuses devnet, a devnet build refuses mainnet; each accepts its own chain", async () => {
    const mainnet = pickCluster({ network: "mainnet" });
    const devnet = pickCluster({});
    await expect(assertGenesis(chainSays(DEVNET_GENESIS), mainnet)).rejects.toThrow(/not mainnet's/);
    await expect(assertGenesis(chainSays(MAINNET_GENESIS), devnet)).rejects.toThrow(/not devnet's/);
    await expect(assertGenesis(chainSays(MAINNET_GENESIS), mainnet)).resolves.toBeUndefined();
    await expect(assertGenesis(chainSays(DEVNET_GENESIS), devnet)).resolves.toBeUndefined();
  });

  it("an overriding mainnet RPC must still be mainnet", async () => {
    const c = pickCluster({ network: "mainnet", mainnetRpc: "https://rpc.example.org" });
    await expect(assertGenesis(chainSays(DEVNET_GENESIS), c)).rejects.toThrow(/not mainnet's/);
  });
});

describe("CSP per build: connect-src is the extension itself and the build's one RPC host, and no websocket (the extension confirms over https; the site's relay serves only POST)", () => {
  const base = "script-src 'self' 'wasm-unsafe-eval'; object-src 'self';";
  afterEach(() => void vi.unstubAllEnvs());
  it("devnet and mainnet", () => {
    expect(csp(pickCluster({}).rpc)).toBe(`${base} connect-src 'self' https://api.devnet.solana.com;`);
    expect(csp(pickCluster({ network: "mainnet" }).rpc)).toBe(`${base} connect-src 'self' https://api.mainnet-beta.solana.com;`);
  });
  it("an overriding mainnet RPC: its host only, not its path", () => {
    expect(csp("https://rpc.example.org/some/path")).toBe(`${base} connect-src 'self' https://rpc.example.org;`);
  });
  it("a practice build: its local validator, and no websocket", () => {
    expect(csp("http://127.0.0.1:18899")).toBe(`${base} connect-src 'self' http://127.0.0.1:18899;`);
  });
  it("the mainnet manifest built against the site's relay (WXT_MAINNET_RPC=https://twentyfortyeightbit.pages.dev/rpc) allows 'self' and https://twentyfortyeightbit.pages.dev, and no wss://", async () => {
    vi.stubEnv("WXT_NETWORK", "mainnet");
    vi.stubEnv("WXT_MAINNET_RPC", "https://twentyfortyeightbit.pages.dev/rpc");
    vi.stubEnv("WXT_PRACTICE_RPC", "");
    vi.resetModules();
    const config = (await import("../wxt.config")).default as { manifest: { content_security_policy: { extension_pages: string } } };
    const policy = config.manifest.content_security_policy.extension_pages;
    expect(policy).not.toMatch(/wss?:/);
    expect(policy).toBe(`${base} connect-src 'self' https://twentyfortyeightbit.pages.dev;`);
  });
});
