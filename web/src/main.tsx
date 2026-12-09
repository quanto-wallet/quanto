// The web wallet's page: the extension's popup (its App, styles and wallet code) in a 360 x 600 frame, the wallet running in this
// page (api.ts, platform.ts). It does not run inside another site's frame, nor in a browser without the storage, the lock or the
// cryptography it needs: then the page shows one line instead.
import "../../extension/lib/buffer-global";
import "../../design/tokens.css";
import "../../extension/entrypoints/popup/style.css";
import "./page.css";
import { createRoot } from "react-dom/client";
import { App } from "../../extension/entrypoints/popup/App";

const root = document.getElementById("root")!;
const refusal =
  window.top !== window.self
    ? "Open Quanto in its own tab."
    : typeof indexedDB === "undefined" || !navigator.locks || !globalThis.crypto?.subtle
      ? "This browser cannot run the web wallet. Use the extension."
      : null;

if (refusal) {
  const line = document.createElement("p");
  line.className = "web-refusal";
  line.dataset.testid = "web-refusal";
  line.textContent = refusal;
  root.replaceWith(line);
} else {
  createRoot(root).render(
    <>
      <div className="web-frame" data-testid="wallet-frame">
        <App />
      </div>
      <footer className="web-foot">
        <p data-testid="web-note">
          For larger amounts, use <a href="/">the extension</a>.
        </p>
        <a href="/privacy/">Privacy</a>
      </footer>
    </>,
  );
}
