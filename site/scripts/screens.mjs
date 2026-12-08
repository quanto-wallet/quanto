// The extension screens the site shows (extension/screens/<name>.png, from its e2e), in the order of the page's mockups:
// create (the password), the recovery phrase (its words blurred by the e2e), home, send. In each, every secret is blurred
// or absent; scripts/copy-screens.mjs copies only these.
export const SCREENS = ['02-create-password', '04b-settings-phrase', '10-home-vault', '11-send'];
