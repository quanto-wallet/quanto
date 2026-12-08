/** extension/package.json's version, set by offline/build.mjs. */
declare const __QUANTO_VERSION__: string;

declare module "*.svg" {
  const dataUrl: string;
  export default dataUrl;
}

declare module "*.wasm" {
  const bytes: Uint8Array;
  export default bytes;
}

declare module "*.css";
