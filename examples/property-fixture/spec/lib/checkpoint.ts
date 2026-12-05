// The smallest working spec: Bombadil's four default properties,
// `noActionErrors` and the default action mix. It checks that the page, the
// shared readers and the actions run end to end. It lives in `spec/lib/`
// because it is not one of the runnable specs in `spec/`.
//
//   pnpm property:test spec/lib/checkpoint.ts "?shape=flat"
//
// Exports only properties and one action generator: an exported extractor
// cell is a spec load error.
export {
  noActionErrors,
  noConsoleErrors,
  noHttpErrorCodes,
  noUncaughtExceptions,
  noUnhandledPromiseRejections,
} from "./formulas.ts";
export { defaultActions } from "./actions.ts";
