/**
 * Time zones and the text a date or timestamp cell shows.
 *
 * Values reach the grid in their canonical wire shape: `2026-08-23` for a
 * date and `2026-08-23T11:08:00Z` for a timestamp. Storage is UTC, and a
 * timestamp is shown on the wall clock of a zone the caller names. Every
 * function here that projects an instant takes that zone as an argument and
 * holds no state of its own. The one exception is `deviceTimeZone()`, which
 * reports the zone the device is set to, for an application that wants to
 * show times in it.
 *
 * All calendar math goes through Temporal. Parsing is strict: `2024-02-30`
 * is refused rather than read as March 1, which is what `Date.parse` does.
 */

import { Temporal } from "@js-temporal/polyfill";

declare const timeZoneBrand: unique symbol;

/**
 * An IANA zone id that this runtime can do calendar math in.
 *
 * A zone id is a string that can be wrong, for example a typo or a name the
 * tz database has since renamed. If a formatter found that out, it would
 * already be running inside a cell renderer, with nowhere to report the
 * mistake. So the id is checked once, where it first arrives, and the type
 * records that the check passed: every function below takes a `TimeZone`
 * rather than a string, and none of them checks again.
 *
 * Obtain one from `deviceTimeZone()` or `parseTimeZone()`.
 */
export type TimeZone = string & { readonly [timeZoneBrand]: true };

/**
 * The zone the device is set to.
 *
 * It is trusted without a check, because it is the runtime reporting its own
 * setting.
 */
export function deviceTimeZone(): TimeZone {
  return Temporal.Now.timeZoneId() as TimeZone;
}

const EPOCH = Temporal.Instant.fromEpochMilliseconds(0);

/**
 * Zones that have already passed the check, so that checking the same zone
 * again costs one set lookup.
 */
const checkedZones = new Set<string>();

/**
 * Whether the runtime can do calendar math in `zone`. A `true` result narrows
 * `zone` to `TimeZone`.
 */
export function isValidTimeZone(zone: string): zone is TimeZone {
  if (checkedZones.has(zone)) return true;
  try {
    // Throws a RangeError for a zone Temporal cannot use. The call is made
    // only for that check, so its result is discarded.
    EPOCH.toZonedDateTimeISO(zone);
  } catch {
    return false;
  }
  checkedZones.add(zone);
  return true;
}

/**
 * `zone` as a checked `TimeZone`, or an error that names the bad id.
 *
 * No other zone is substituted for a bad one, because a wrong calendar shows
 * a wrong day without any sign that it is wrong.
 */
export function parseTimeZone(zone: string): TimeZone {
  if (isValidTimeZone(zone)) return zone;
  throw new Error(
    `${JSON.stringify(zone)} is not a time zone this runtime knows. ` +
      `Use an IANA id such as "Asia/Kolkata" or "America/New_York".`,
  );
}

/**
 * How much of a moment to show. A date column asks for `"day"` and a
 * timestamp column asks for `"minute"`, so every row of a column has the same
 * shape even when the values underneath vary.
 */
export type TemporalDisplayPrecision = "day" | "minute";

const PLAIN_DATE_SHAPE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Format a canonical date or instant at the requested precision, or return
 * `null` when the text is neither.
 *
 * The precision is an upper limit: a plain date asked for `"minute"` still
 * shows as a date, because a calendar date has no time to show. For the same
 * reason a plain date is not affected by `zone`. A `null` result means the
 * value is not a moment we can vouch for, and the caller should show the text
 * as it arrived rather than invent a date from it.
 */
export function formatTemporalForDisplay(
  value: string,
  precision: TemporalDisplayPrecision,
  zone: TimeZone,
): string | null {
  const date = readPlainDate(value);
  if (date !== null) return formatPlainDate(date);
  try {
    return formatInstantForDisplay(value, precision, zone);
  } catch {
    return null;
  }
}

/**
 * The canonical value that `text` names in a timestamp column, or `null` when
 * it names no moment that exists. Every value it returns is a UTC instant in
 * the canonical shape, `Instant.toString()`: `2026-08-23T11:08:00Z`.
 *
 * It takes an ISO date-time with `Z` or an offset; and a date-time with no
 * offset, such as `2026-08-23 16:38` (the default timestamp format), read
 * on the wall clock of `zone`. A wall-clock time that `zone` skips, in a
 * daylight saving gap, names no moment; one it repeats names the earlier one.
 * It refuses a plain date, which names a day rather than a moment, and any
 * bracketed annotation (`[Asia/Tokyo]`, `[u-ca=hebrew]`): Temporal would read
 * the offset or the wall clock and drop the annotation's zone, so the stored
 * moment could differ from the one the text names.
 */
export function parseTimestampText(text: string, zone: TimeZone): string | null {
  if (text.includes("[")) return null;
  return instantText(text) ?? wallClockInstantText(text, zone);
}

// Text that names an instant by itself (`Z` or an offset).
function instantText(text: string): string | null {
  try {
    return Temporal.Instant.from(text).toString();
  } catch {
    return null;
  }
}

// A date-time with no offset, on the wall clock of `zone`, as the UTC instant
// it names. A plain date is refused: `PlainDateTime.from` would read it as
// midnight.
function wallClockInstantText(text: string, zone: TimeZone): string | null {
  if (PLAIN_DATE_SHAPE.test(text)) return null;
  try {
    const wallClock = Temporal.PlainDateTime.from(text, { overflow: "reject" });
    const moment = wallClock.toZonedDateTime(zone);
    if (!moment.toPlainDateTime().equals(wallClock)) return null;
    return moment.toInstant().toString();
  } catch {
    return null;
  }
}

/**
 * The full moment, for a tooltip: the wall clock in `zone` at second
 * precision, followed by its UTC offset. For example,
 * `2024-01-15 18:04:56 (UTC+05:30)`. The offset makes the text name one
 * instant to a reader in any zone.
 *
 * Returns `null` for a value that is not an instant, including a plain date,
 * which has no moment to describe.
 */
export function describeInstantForDisplay(
  value: string,
  zone: TimeZone,
): string | null {
  try {
    const local = wallClockIn(value, zone);
    const day = formatPlainDate(local.toPlainDate());
    const time = local.toPlainTime().toString({ smallestUnit: "second" });
    return `${day} ${time} (UTC${local.offset})`;
  } catch {
    return null;
  }
}

function formatInstantForDisplay(
  value: string,
  precision: TemporalDisplayPrecision,
  zone: TimeZone,
): string {
  const local = wallClockIn(value, zone);
  const day = formatPlainDate(local.toPlainDate());
  if (precision === "day") return day;
  return `${day} ${local.toPlainTime().toString({ smallestUnit: "minute" })}`;
}

/**
 * The moment `value` names, on the wall clock of `zone`. A cell and its
 * tooltip are both read from this one `ZonedDateTime`, so they cannot
 * disagree.
 */
function wallClockIn(value: string, zone: TimeZone): Temporal.ZonedDateTime {
  return Temporal.Instant.from(value).toZonedDateTimeISO(zone);
}

/**
 * The group key of a date or timestamp value for a calendar unit: the day
 * (`2024-03-05`), month (`2024-03`), quarter (`2024-Q1`) or year (`2024`)
 * it falls in, a timestamp's on the wall clock of `zone`. A value that is
 * neither a date nor an instant is its own key.
 */
export function temporalGroupKey(
  value: unknown,
  unit: "day" | "month" | "quarter" | "year",
  zone: TimeZone,
): unknown {
  if (typeof value !== "string") return value;
  let date = readPlainDate(value);
  if (date === null) {
    try {
      date = wallClockIn(value, zone).toPlainDate();
    } catch {
      return value;
    }
  }
  switch (unit) {
    case "day":
      return date.toString();
    case "month":
      return date.toPlainYearMonth().toString();
    case "quarter":
      return `${date.year}-Q${Math.ceil(date.month / 3)}`;
    case "year":
      return String(date.year);
  }
}

/**
 * The calendar date `text` names, or `null` when it is not a canonical date
 * that exists: `YYYY-MM-DD`, with `2024-02-30` refused. The one definition of
 * a canonical date, for display, grouping and parsing alike.
 */
export function readPlainDate(text: string): Temporal.PlainDate | null {
  if (!PLAIN_DATE_SHAPE.test(text)) return null;
  try {
    return Temporal.PlainDate.from(text, { overflow: "reject" });
  } catch {
    return null;
  }
}

function formatPlainDate(date: Temporal.PlainDate): string {
  return date.toString();
}
