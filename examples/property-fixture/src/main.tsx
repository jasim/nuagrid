// Entry point of the test page: fixes the time zone, installs the
// peek-inside window, reads the scenario from the URL and renders the page.
import { StrictMode } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { parseTimeZone, setDisplayTimeZone } from "@nuagrid/grid/column-preset";
import "@nuagrid/grid/index.css";
import "./fixture.css";
import { App } from "./App";
import { installDebug } from "./debug";
import { readScenario } from "./params";

// Fixed display zone, before anything renders: never the device's zone.
setDisplayTimeZone(parseTimeZone("UTC"));

// Page-level recorders and `window.__nuagridDebug`, created once and kept for
// the page's lifetime.
const debug = installDebug();
const scenario = readScenario(window.location.search);

// No <StrictMode>: property runs target a production build, as users get it,
// and StrictMode's extra renders and effect runs would skew the render and
// data-source counters. `strict=1` is the exception, for the lifecycle specs:
// the page renders inside it, and the grid's runtime comes from
// `useGridRuntimeEffect` (App.tsx `StrictGridHost`). React runs StrictMode's
// trial effects on a first mount only when the root itself is strict, hence
// the whole page (and only in its development build, which property.mjs
// builds for a `strict=1` query). The first render is synchronous (`flushSync`), so the
// grid is in the DOM before the load event: Bombadil captures a state after
// the load event and one frame, and a grid that sometimes rendered later made
// `--reproduce` diverge after a Reload.
const root = createRoot(document.getElementById("root")!);
const page = <App scenario={scenario} debug={debug} />;
flushSync(() => root.render(scenario.strict ? <StrictMode>{page}</StrictMode> : page));
