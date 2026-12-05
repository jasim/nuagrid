---
title: How Nuagrid is tested
description: How Nuagrid is checked by property tests that drive the grid in a real browser with random input, how a failure is shrunk and replayed, and how this fits beside the unit tests.
---

Nuagrid has two kinds of tests. The Vitest suites in `packages/grid` check fixed scenarios: this key on this cell moves the cursor to that cell, this paste writes these values. The property tests in [`examples/property-fixture`](https://github.com/jasim/nuagrid/tree/main/examples/property-fixture) drive the grid in Chrome with random clicks, key presses, typing, sorting, filtering and pasting for minutes at a time, and after every action they check over a hundred rules that must always hold.

This section explains how those runs work and shows how to [run them yourself](/testing/run-them-yourself/). The properties themselves are in [`examples/property-fixture/spec/properties`](https://github.com/jasim/nuagrid/tree/main/examples/property-fixture/spec/properties).

## What a property test is

A scripted test checks the cases its author thought of. A property is a rule that must hold in every state, whatever sequence of actions led there. For example:

- At most one cell shows the cursor.
- Pressing an arrow key moves the cursor by at most one row or column.
- A filter shows only rows that match it.
- Copying a range and pasting it back on the same place changes nothing.
- Unmounting the grid releases every data subscription it opened.

The test tool then tries to break these rules. Because the actions are random, it reaches states nobody would think to script: an editor open on a row that a filter has just hidden, a sort applied while a paste is still saving, a nested table collapsed while it holds keyboard focus.

The properties check relationships, not exact answers. A rule says "Down moves the cursor at most one row and skips no row", not "Down from row 11 lands on row 12". Copying the grid's own logic into the test would only check the grid against itself, so exact answers stay in the Vitest suites, which also cover the pure runtime with no browser.

## How a run works

The runs use [Bombadil](https://antithesishq.github.io/bombadil/browser/), a property-testing tool for web pages from Antithesis. It drives a real Chrome browser against a test page that renders only the grid, configured from the URL: flat, tree or nested data, any of the grid's ten interaction presets, table or card layout, an in-memory source or a mock REST server with latency and failures on purpose. All data comes from a fixed seed, so the same URL always gives the same grid.

Each run repeats one loop:

1. **Capture the state.** Small functions called *extractors* run inside the page after every action and return a compact JSON summary: the rows of each level, the cursor, the selection, the open editor, where keyboard focus is, render counts, open data subscriptions. Some of this is read from the DOM. The rest comes from a test-only debug window built from the grid's public API, which adds nothing to the grid's DOM and is never published.
2. **Pick an action.** *Action generators* look at the state and offer only actions that make sense in it: typing into an editor only when one is open, clicking a chevron only when a row can expand. One is chosen at random, with weights, and performed. Bombadil waits for the page to settle and render, then captures the next state.
3. **Check every property.** Each property is a formula over the sequence of states so far. Most say a fact holds in every state. Some allow a brief bad state while the grid updates in steps (an editor takes a few renders to mount), provided it clears within a time limit, usually one second. Others are transitions: whenever this kind of action happens, the next state must relate to the previous one in this way.
4. **Repeat** until the time limit, or until a property fails.

A run checks roughly 10 to 20 states a second. Long runs and *fuzz* runs go further: a fuzz pass starts many short runs, and in *swarm* mode each one switches off a random subset of action types, so it reaches states that an even mix of actions rarely hits. The first swarm fuzz pass made 99 runs over flat, tree and nested grids, one of them on a REST source that fails a fifth of its writes and refreshes on purpose, and checked 75,877 states.

## When a property fails

Bombadil records every run as a trace: each action and each state it captured. A failure can then be handled in three ways.

- **Replay.** The trace replays against the same spec and reproduces the failure, so a bug seen once in a long run can be looked at again.
- **Shrink.** The shrinker removes actions from the trace while the chosen property still fails, until it cannot remove any more. Random runs are long and noisy; a shrunk run is usually a handful of steps. One failing run of 5,749 actions shrank to 15 and showed that Tab in a select editor leaves the grid; another, of 1,502 actions, shrank to 2.
- **Inspect.** A browser viewer steps through the trace state by state, with every extractor's output.

Each confirmed bug then gets a Vitest test in `packages/grid` that fails while the bug is present and passes once it is fixed. A property that fails because of an open bug moves to `spec/known-properties.ts`, which runs on its own, so the main runs stay green and a new failure stands out. When the bug is fixed, the property moves back.

## How it fits beside the unit tests

| | Vitest suites | Property tests |
| --- | --- | --- |
| Where | `packages/grid`, in Node and happy-dom | `examples/property-fixture`, in Chrome |
| Input | Fixed scenarios, written by hand | Random actions, chosen per state |
| Checks | Exact results: where the cursor lands, which value is written | Rules that hold in every state, and relations between states |
| Speed | Seconds for the whole suite | Minutes per run, about 10 to 20 states a second |
| Finds | Regressions in known cases | Combinations nobody wrote down |

The two divide the work. Each fix so far for a bug the property tests found came with Vitest tests that pin the exact behaviour, and the property keeps checking that the rule holds everywhere else.

The property tests do not change the grid. The test page uses the grid's public API, the debug window lives in test-only code, and no attribute, prop or behaviour was added to the grid for them.

## The properties

The properties live in [`examples/property-fixture/spec/properties`](https://github.com/jasim/nuagrid/tree/main/examples/property-fixture/spec/properties), one file per area: structure, keyboard and editing, row selection, trees and levels, sort and filter, data correctness, rendering, typed column values, the host API, leaks, paging, draft rows and virtualization. Each property is a named export whose doc comment states the rule in one plain sentence and why it matters to someone using the grid.
