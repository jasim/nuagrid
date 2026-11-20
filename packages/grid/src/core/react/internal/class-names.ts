/**
 * Joins the truthy class names with spaces. Unlike a Tailwind-aware merge, it
 * does not drop a class that a later one conflicts with, so callers must not
 * pass two classes that set the same property.
 */
export function cn(
  ...classNames: ReadonlyArray<string | false | null | undefined>
): string {
  return classNames.filter(Boolean).join(" ");
}
