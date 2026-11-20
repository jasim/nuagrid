/*
 * One Shiki theme pair for the code panels beside the live grid demos.
 * Dual themes render the light tokens inline and carry the dark ones along in
 * `--shiki-dark` custom properties, which code-sample.css promotes to the
 * live colour under data-theme="dark" -- so the page switches themes without
 * shipping a second stylesheet or any client JavaScript.
 */

/** @type {{ light: "github-light-default"; dark: "github-dark-default" }} */
export const codeThemes = {
  light: "github-light-default",
  dark: "github-dark-default",
};
