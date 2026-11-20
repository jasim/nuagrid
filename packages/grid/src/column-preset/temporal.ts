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
  try {
    return PLAIN_DATE_SHAPE.test(value)
      ? formatPlainDate(parsePlainDate(value))
      : formatInstantForDisplay(value, precision, zone);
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

function parsePlainDate(value: string): Temporal.PlainDate {
  return Temporal.PlainDate.from(value, { overflow: "reject" });
}

function formatPlainDate(date: Temporal.PlainDate): string {
  return date.toString();
}
