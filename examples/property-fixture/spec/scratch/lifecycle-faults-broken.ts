// Scratch spec for the lifecycle rules over the lifecycle-faults spec (its
// rules and mix): the breaks of lifecycle-broken.ts (its header lists the
// modes, how to run them and the rule each must fail), chosen by
// `break=<mode>` in the URL, with its `breakInstalled`.
export * from "../lifecycle-faults.ts";
export { breakInstalled } from "./lifecycle-broken.ts";
