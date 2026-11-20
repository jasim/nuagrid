/**
 * Throws when `value` is not an integer of at least `min`. For example,
 * `assertIntegerAtLeast(-1, "page", 0)` throws
 * `page must be an integer in [0, +Infinity), got -1`.
 *
 * The data sources call it on the page window a caller asks for, so that a
 * bad page number fails where it was passed rather than as an empty page.
 */
export function assertIntegerAtLeast(
  value: number,
  name: string,
  min: number,
): void {
  if (!Number.isInteger(value) || value < min) {
    throw new Error(
      `${name} must be an integer in [${min}, +Infinity), got ${JSON.stringify(value)}`,
    );
  }
}
