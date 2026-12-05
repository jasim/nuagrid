// checkpoint.ts against a deliberately broken page, to show that a failure
// is caught, replayed and shrunk. The app is not touched: the spec installs a
// page-side `keydown` listener that throws on Delete, so
// `noUncaughtExceptions` is violated the first time Delete reaches the page.
// Expected: `property:test` exits 2,
// `property:reproduce` on its trace exits 2, and
// `property:shrink --property noUncaughtExceptions` exits 0.
import { extract } from "@antithesishq/bombadil/browser";

const brokenKeyHandler = extract((state) => {
  const w = state.window as unknown as { __checkpointBroken?: boolean } & Window;
  if (!w.__checkpointBroken) {
    w.__checkpointBroken = true;
    w.addEventListener("keydown", (e) => {
      if (e.key === "Delete") throw new Error("checkpoint: deliberate throw in a key handler");
    });
  }
  return true;
});
void brokenKeyHandler;

export {
  defaultActions,
  noActionErrors,
  noConsoleErrors,
  noHttpErrorCodes,
  noUncaughtExceptions,
  noUnhandledPromiseRejections,
} from "./checkpoint.ts";
