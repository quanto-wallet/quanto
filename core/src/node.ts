// Node-only pieces (tests and the proof): the WebAssembly signer loaded from disk, and file storage.
import { closeSync, fsyncSync, openSync, readFileSync, renameSync, writeSync } from "node:fs";
import { initSync } from "qwallet-signer";
import type { Storage } from "./onetime.ts";

export function initSigner(): void {
  initSync({ module: readFileSync(new URL("../../signer/pkg/qwallet_signer_bg.wasm", import.meta.url)) });
}

/** All keys in one JSON file. set() returns only once the file is on disk (fsync, then atomic rename). */
export class JsonFileStorage implements Storage {
  constructor(readonly path: string) {}

  private all(): Record<string, unknown> {
    try {
      return JSON.parse(readFileSync(this.path, "utf8"));
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return {};
      throw e;
    }
  }

  async get(key: string): Promise<unknown> {
    return this.all()[key] ?? null;
  }

  async set(key: string, value: unknown): Promise<void> {
    const tmp = `${this.path}.tmp`;
    const fd = openSync(tmp, "w");
    try {
      writeSync(fd, JSON.stringify({ ...this.all(), [key]: value }, null, 1));
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(tmp, this.path);
  }
}
