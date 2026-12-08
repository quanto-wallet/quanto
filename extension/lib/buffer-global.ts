// The vendored WinterWallet SDK calls the global Buffer (Node's); a service worker has none.
import { Buffer } from "buffer";

(globalThis as { Buffer?: typeof Buffer }).Buffer ??= Buffer;
