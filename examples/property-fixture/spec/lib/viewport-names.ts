// The name of the host resize action (lib/viewport-actions.ts), in a module
// with no imports, so rule files can recognise the action without
// registering it (as lib/host-names.ts does for the host actions).

/** `viewport:resize(h, w)`: a host resize of the scroll box. */
export const RESIZE_ACTION = "viewport:resize";
