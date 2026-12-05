// The `testId`s the targets reader (extract/core.ts `addControls`) gives the
// grid's chevrons, in a module with no imports, so actions, rules and the
// re-anchoring names can recognise a chevron without importing the reader.

/** A tree row's expand and collapse chevron. */
export const TREE_TOGGLE = "tree-toggle";

/** A row's child-level expand chevron. */
export const EXPAND_TOGGLE = "expand-toggle";

/** Whether a control's `testId` names a chevron. */
export function isChevronTestId(testId: string | null | undefined): boolean {
  return testId === TREE_TOGGLE || testId === EXPAND_TOGGLE;
}

/**
 * The `data-testid` prefix of the fixture's own controls (src/App.tsx: the
 * filter box, the mount toggle, the page buttons). The targets reader
 * offers these as `fixture` targets; a page element that is not a control
 * avoids the prefix (src/virtualization.tsx).
 */
export const FIXTURE_TESTID_PREFIX = "fixture-";

/** Whether a `testId` names one of the fixture's own controls. */
export function isFixtureTestId(testId: string | null | undefined): boolean {
  return (testId ?? "").indexOf(FIXTURE_TESTID_PREFIX) === 0;
}
