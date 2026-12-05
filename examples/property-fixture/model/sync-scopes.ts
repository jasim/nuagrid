// The model's scopes: small worlds the checkers drive the reference model
// in (scripts/sync-model-check.mts), and the kernel beside it
// (scripts/sync-kernel-check.mts).
import type { Scope } from "./sync-model.ts";

// ------------------------------------------------------------------ scopes

const none = {
  remove: false,
  retryKeep: false,
  query: false,
  expand: false,
  refuseValid: false,
  restate: false,
  lose: false,
  close: false,
  thrown: false,
};

export const scopes: Scope[] = [
  {
    // Sets on one cell: every answer, timeouts, late arrival, another
    // client's write, retry and keep.
    name: "cells",
    server: { "": { a: 0 } },
    live: [""],
    details: [],
    drafts: {},
    tree: {},
    strict: false,
    filters: {},
    values: [1, 2],
    invalid: null,
    budget: { user: 4, fetch: 3, other: 1 },
    allow: { ...none, retryKeep: true, refuseValid: true, restate: true, lose: true },
  },
  {
    // Removes and sets on one row, under a query that can hide it.
    name: "removes",
    server: { "": { a: 0 } },
    live: [""],
    details: [],
    drafts: {},
    tree: {},
    strict: false,
    filters: { "": "a" },
    values: [1],
    invalid: null,
    budget: { user: 4, fetch: 3, other: 1 },
    allow: { ...none, remove: true, retryKeep: true, query: true, refuseValid: true, lose: true },
  },
  {
    // New rows: save, refuse, unknown, save again, discard, edits held
    // behind an insert, a query that hides the new row, and a host that
    // throws after the server saved the row.
    name: "drafts",
    server: { "": { a: 0 } },
    live: [""],
    details: [],
    drafts: { "": ["n", "p"] },
    tree: {},
    strict: false,
    filters: { "": "n" },
    values: [1, 2],
    invalid: null,
    budget: { user: 5, fetch: 3, other: 0 },
    allow: { ...none, remove: true, retryKeep: true, query: true, refuseValid: true, lose: true, thrown: true },
  },
  {
    // A master row and its detail level: edits below, a remove of the
    // master row, collapse and expand, a draft in the detail level.
    name: "levels",
    server: { "": { a: 0 }, a: { e: 0 } },
    live: ["", "a"],
    details: ["a"],
    drafts: { a: ["m"] },
    tree: {},
    strict: false,
    filters: {},
    values: [1],
    invalid: null,
    budget: { user: 5, fetch: 3, other: 1 },
    allow: { ...none, remove: true, expand: true, refuseValid: true, lose: true },
  },
  {
    // A draft the server refuses for its value: the user fixes it and saves
    // again, around lost answers and late requests.
    name: "fixes",
    server: { "": { a: 0 } },
    live: [""],
    details: [],
    drafts: { "": ["n"] },
    tree: {},
    strict: false,
    filters: {},
    values: [1, 2],
    invalid: 2,
    budget: { user: 6, fetch: 3, other: 0 },
    allow: { ...none, remove: true, retryKeep: true, lose: true },
  },
  ...[false, true].map(
    (strict): Scope => ({
      // A tree level: row a, b below it and c below b at one path, and a
      // draft k the user can add under a. Edits, removes of one row, and
      // deletes of a row with the rows below it. The server removes the rows
      // below a removed row, or (tree-strict) refuses to remove a row that
      // has them.
      name: strict ? "tree-strict" : "tree",
      server: { "": { a: 0, b: 0, c: 0 } },
      live: [""],
      details: [],
      drafts: { "": ["k"] },
      tree: { "": { b: "a", c: "b", k: "a" } },
      strict,
      filters: {},
      values: [1],
      invalid: null,
      budget: { user: 5, fetch: 3, other: 0 },
      allow: { ...none, remove: true, retryKeep: true, refuseValid: true, lose: true },
    }),
  ),
  {
    // Closing the grid at any moment: with sets queued behind a commit, a
    // draft unsaved, saving or in doubt, and requests still on their way.
    name: "close",
    server: { "": { a: 0 } },
    live: [""],
    details: [],
    drafts: { "": ["n"] },
    tree: {},
    strict: false,
    filters: {},
    values: [1, 2],
    invalid: null,
    budget: { user: 5, fetch: 2, other: 0 },
    allow: { ...none, remove: true, refuseValid: true, lose: true, close: true },
  },
  {
    // RULINGS 18 and 19: refreshes coming due at any moment, an editor
    // holding them, and fetches the server fails, at a master row and its
    // detail level.
    name: "refresh",
    server: { "": { a: 0 }, a: { e: 0 } },
    live: ["", "a"],
    details: ["a"],
    drafts: { a: ["m"] },
    tree: {},
    strict: false,
    filters: {},
    values: [1],
    invalid: null,
    budget: { user: 5, fetch: 2, other: 1 },
    allow: { ...none, retryKeep: true, refuseValid: true, lose: true, failFetch: true, refresh: true, editor: true },
  },
  {
    // RULING 19: a root level that opted out of refreshing on a write below
    // it (`refetchOnChildWrite: false`).
    name: "opt-out",
    server: { "": { a: 0 }, a: { e: 0 } },
    live: ["", "a"],
    details: ["a"],
    drafts: {},
    tree: {},
    strict: false,
    filters: {},
    values: [1],
    invalid: null,
    budget: { user: 4, fetch: 2, other: 1 },
    allow: { ...none, remove: true, refuseValid: true, lose: true, refresh: true },
    optOut: [""],
  },
  {
    // RULING 20: the host checks unknown ops itself (`resolveUnknown`):
    // sets, removes and drafts whose answers are lost.
    name: "resolver",
    server: { "": { a: 0 } },
    live: [""],
    details: [],
    drafts: { "": ["n"] },
    tree: {},
    strict: false,
    filters: {},
    values: [1, 2],
    invalid: null,
    budget: { user: 5, fetch: 2, other: 1 },
    allow: { ...none, remove: true, retryKeep: true, refuseValid: true, lose: true, refresh: true },
    resolver: true,
  },
  {
    // RULING 21: a server that assigns keys. A new row's answer carries the
    // key the server gave it, and the grid renames the draft; a fetch can
    // bring the saved row before the answer, beside the draft.
    name: "server-keys",
    server: { "": { a: 0 } },
    live: [""],
    details: [],
    drafts: { "": ["n", "p"] },
    tree: {},
    strict: false,
    filters: { "": "a" },
    values: [1, 2],
    invalid: null,
    budget: { user: 5, fetch: 3, other: 0 },
    allow: { ...none, remove: true, retryKeep: true, query: true, refuseValid: true, lose: true },
    serverKeys: true,
  },
  {
    // RULING 22: a second column, y. Sets to two cells of one row share a
    // commit, coalesce per cell and are judged per cell; an answer restates
    // the whole row; a draft leaves y empty until the user writes it, and
    // another client can write a cell the user never wrote.
    name: "columns",
    server: { "": { a: 0 } },
    live: [""],
    details: [],
    drafts: { "": ["n"] },
    tree: {},
    strict: false,
    filters: {},
    values: [1, 2],
    invalid: null,
    budget: { user: 5, fetch: 3, other: 1 },
    allow: { ...none, retryKeep: true, refuseValid: true, restate: true, lose: true, thrown: true },
    columns: ["x", "y"],
  },
  {
    // RULING 23: answers that restate the footer and the master row's
    // derived value, beside fetches of the master row's level sent before
    // and after them, refreshes, and another client's writes.
    name: "restate",
    server: { "": { a: 0 }, a: { e: 0 } },
    live: ["", "a"],
    details: ["a"],
    drafts: { a: ["m"] },
    tree: {},
    strict: false,
    filters: {},
    values: [1, 2],
    invalid: null,
    budget: { user: 4, fetch: 3, other: 1 },
    allow: { ...none, remove: true, expand: true, refuseValid: true, restate: true, lose: true, refresh: true },
    derived: true,
  },
  {
    // RULING 24: the promises the grid gave the host for its saves and
    // removes, in a tree level with a draft under a row and a draft at the
    // top: saved again, refused, thrown, unknown and retired by a fetch,
    // removed with the rows below, replaced, discarded, and the grid closed.
    name: "promises",
    server: { "": { a: 0, b: 0 } },
    live: [""],
    details: [],
    drafts: { "": ["k", "n"] },
    tree: { "": { b: "a", k: "a" } },
    strict: false,
    filters: {},
    values: [1],
    invalid: null,
    budget: { user: 5, fetch: 3, other: 0 },
    allow: { ...none, remove: true, retryKeep: true, refuseValid: true, lose: true, close: true, thrown: true },
    promises: true,
  },
];
