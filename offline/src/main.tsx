import "../../extension/lib/buffer-global";
import "../../design/tokens.css";
import "../../extension/entrypoints/popup/style.css";
import "./style.css";
import { createRoot } from "react-dom/client";
import init from "qwallet-signer";
// The signer's WebAssembly, inside this file (esbuild's binary loader: base64, decoded here), so nothing is ever fetched.
import wasm from "../../signer/pkg/qwallet_signer_bg.wasm";
import { App } from "./App";

const root = createRoot(document.getElementById("root")!);
init({ module_or_path: wasm }).then(
  () => root.render(<App />),
  (e) => root.render(<p className="error" role="alert">The signer did not start in this browser ({String(e)}). Open this file in Chrome or Chromium.</p>),
);
