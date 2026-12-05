// Turns any value into one that survives `JSON.stringify` unchanged, so
// `JSON.parse(JSON.stringify(x))` deep-equals `x`. Bombadil extractors can only
// return JSON, and `JSON.stringify` silently drops `undefined`, turns `NaN` into
// `null`, an `Error` into `{}` and a `Set` into `{}`. Mapping those ourselves
// keeps every key present and every value meaningful.
//
// Never throws: a getter or `toString` that throws yields a placeholder.

const MAX_DEPTH = 6;

export function jsonSafe(value: unknown): unknown {
  return safe(value, 0, new Set());
}

function safe(value: unknown, depth: number, seen: Set<object>): unknown {
  switch (typeof value) {
    case "string":
    case "boolean":
      return value;
    case "number":
      return Number.isFinite(value) ? value : null;
    case "bigint":
      return value.toString();
    case "undefined":
    case "function":
    case "symbol":
      return null;
    case "object":
      break;
  }
  if (value === null) return null;
  const object = value as object;
  if (seen.has(object)) return "[cycle]";
  if (depth >= MAX_DEPTH) return "[too deep]";
  try {
    seen.add(object);
    if (object instanceof Error) return object.message;
    if (object instanceof Date) {
      return Number.isNaN(object.getTime()) ? null : object.toISOString();
    }
    if (Array.isArray(object)) {
      return object.map((item) => safe(item, depth + 1, seen));
    }
    if (object instanceof Set) {
      return [...object].map((item) => safe(item, depth + 1, seen));
    }
    if (object instanceof Map) {
      return [...object].map(([k, v]) => [
        safe(k, depth + 1, seen),
        safe(v, depth + 1, seen),
      ]);
    }
    const proto: unknown = Object.getPrototypeOf(object);
    if (proto !== Object.prototype && proto !== null) {
      // Class instances such as Temporal values: their string form is what
      // a cell shows and what a property can compare.
      return String(object);
    }
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(object)) {
      out[key] = safe((object as Record<string, unknown>)[key], depth + 1, seen);
    }
    return out;
  } catch {
    return "[unreadable]";
  } finally {
    seen.delete(object);
  }
}
