// The one wrapper every custom action goes through.
//
// Bombadil only logs a handler that throws, so a broken action would look
// like a quiet, passing run. The wrapper catches errors and pushes them to a
// page-side log, which the `actionLog` extractor (extract/core.ts) drains on
// every state and `noActionErrors` (formulas.ts) checks stays empty. It also
// counts, per action name, dispatches that found their target and ones that
// did not.
//
// Handlers run in the page; module top level runs in both Bombadil's Boa
// engine and the page, so nothing here touches `window` or `document` outside
// a function.
import type { JSON } from "@antithesishq/bombadil";
import { registerCustomAction, type ActionTemplate } from "@antithesishq/bombadil/browser";

export const ACTION_LOG_KEY = "__nuagridSpecActionLog";
const MAX_ERRORS = 20;

export type PageActionLog = {
  errors: string[];
  droppedErrors: number;
  hits: Record<string, number>;
  misses: Record<string, number>;
};

/** The page-side log, created on first use in each document. */
export function pageActionLog(window: Window): PageActionLog {
  const w = window as unknown as Record<string, PageActionLog | undefined>;
  let log = w[ACTION_LOG_KEY];
  if (!log) {
    log = { errors: [], droppedErrors: 0, hits: {}, misses: {} };
    w[ACTION_LOG_KEY] = log;
  }
  return log;
}

/**
 * What a handler returns: `false` when its target was not there (counted as
 * a miss, not an error), anything else when it dispatched.
 */
export type HandlerResult = boolean | void;

/**
 * Registers a custom action whose errors are recorded. The name carries the
 * gesture and the arguments only the target, because `--swarm` switches
 * custom actions on and off by name. Arguments must be fixed JSON,
 * equal on replay: never `Math.random()` or a timestamp.
 *
 * Handlers dispatch and return: they do not wait for loading to finish, so
 * the next state can capture loading and pending states.
 */
export function customAction<Args extends JSON[]>(
  name: string,
  handler: (document: Document, window: Window, ...args: Args) => HandlerResult | Promise<HandlerResult>,
): (...args: Args) => ActionTemplate {
  return registerCustomAction<Args>(name, async (document, window, ...args) => {
    const log = pageActionLog(window);
    try {
      const found = await handler(document, window, ...args);
      const counts = found === false ? log.misses : log.hits;
      counts[name] = (counts[name] ?? 0) + 1;
    } catch (e) {
      if (log.errors.length < MAX_ERRORS) {
        log.errors.push(name + "(" + safeJson(args) + "): " + String(e));
      } else {
        log.droppedErrors += 1;
      }
    }
  });
}

function safeJson(value: unknown): string {
  try {
    return JSON.stringify(value);
  } catch {
    return "?";
  }
}

/** Waits one animation frame in the page. For the few actions that must. */
export function nextFrame(window: Window): Promise<void> {
  return new Promise((resolve) => window.requestAnimationFrame(() => resolve()));
}
