import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import {
  deviceTimeZone,
  setDisplayTimeZone,
} from "@nuagrid/grid/column-preset";
import "@nuagrid/grid/index.css";
import "./app.css";
import { App } from "./App";

// Date and timestamp columns show times in this zone.
setDisplayTimeZone(deviceTimeZone());

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
