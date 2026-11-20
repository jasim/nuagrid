import { describe, expect, it } from "vitest";
import {
  describeInstantForDisplay,
  deviceTimeZone,
  formatTemporalForDisplay,
  isValidTimeZone,
  parseTimeZone,
  type TimeZone,
} from "./temporal";

// Every function below is given its zone, so these expectations hold under
// any host TZ. Asia/Kolkata is +05:30 with no daylight saving: an
// implementation that rounds to whole hours is caught, and an evening UTC
// instant falls on the next calendar day there, so one that skips the
// conversion is caught too.
const IN = parseTimeZone("Asia/Kolkata");
const UTC = parseTimeZone("UTC");
// Spring-forward in Los Angeles: 02:00 does not exist on 2026-03-08.
const DST = parseTimeZone("America/Los_Angeles");

describe("formatTemporalForDisplay", () => {
  it("keeps a plain date as its canonical calendar date", () => {
    expect(formatTemporalForDisplay("2024-01-15", "day", IN)).toBe(
      "2024-01-15",
    );
  });

  it("reads one instant differently in each zone, by that zone's offset", () => {
    const instant = "2026-08-23T11:08:00Z";
    expect(formatTemporalForDisplay(instant, "minute", UTC)).toBe(
      "2026-08-23 11:08",
    );
    expect(formatTemporalForDisplay(instant, "minute", IN)).toBe(
      "2026-08-23 16:38",
    );
    expect(formatTemporalForDisplay(instant, "minute", DST)).toBe(
      "2026-08-23 04:08",
    );
    expect(
      formatTemporalForDisplay(
        instant,
        "minute",
        parseTimeZone("Australia/Adelaide"),
      ),
    ).toBe("2026-08-23 20:38");
  });

  it("follows a zone across its daylight-saving jump", () => {
    expect(formatTemporalForDisplay("2026-03-08T09:30:00Z", "minute", DST)).toBe(
      "2026-03-08 01:30",
    );
    expect(formatTemporalForDisplay("2026-03-08T11:30:00Z", "minute", DST)).toBe(
      "2026-03-08 04:30",
    );
  });

  it("carries an instant onto the calendar day it falls on in that zone", () => {
    expect(formatTemporalForDisplay("2024-01-15T20:30:00Z", "minute", IN)).toBe(
      "2024-01-16 02:00",
    );
    expect(formatTemporalForDisplay("2024-01-15T20:30:00Z", "day", IN)).toBe(
      "2024-01-16",
    );
    expect(formatTemporalForDisplay("2024-01-15T20:30:00Z", "day", UTC)).toBe(
      "2024-01-15",
    );
  });

  it("prints local midnight as 00:00, never 24:00", () => {
    expect(formatTemporalForDisplay("2024-01-15T18:30:00Z", "minute", IN)).toBe(
      "2024-01-16 00:00",
    );
  });

  it("reads offset encodings as the same moment as their UTC form", () => {
    expect(
      formatTemporalForDisplay("2024-01-15T14:00:00+02:00", "minute", IN),
    ).toBe(formatTemporalForDisplay("2024-01-15T12:00:00Z", "minute", IN));
  });

  it("treats precision as an upper limit and never invents a time", () => {
    expect(formatTemporalForDisplay("2024-01-15", "minute", IN)).toBe(
      "2024-01-15",
    );
  });

  it("leaves a plain date alone whichever zone it is read in", () => {
    for (const precision of ["day", "minute"] as const) {
      expect(formatTemporalForDisplay("2024-01-15", precision, UTC)).toBe(
        "2024-01-15",
      );
      expect(
        formatTemporalForDisplay(
          "2024-01-15",
          precision,
          parseTimeZone("Pacific/Kiritimati"),
        ),
      ).toBe("2024-01-15");
    }
  });

  it("returns null for values it cannot vouch for", () => {
    expect(formatTemporalForDisplay("", "minute", IN)).toBeNull();
    expect(formatTemporalForDisplay("not a date", "minute", IN)).toBeNull();
    expect(formatTemporalForDisplay("2024-02-30", "minute", IN)).toBeNull();
    expect(
      formatTemporalForDisplay("2024-01-15T12:34:56", "minute", IN),
    ).toBeNull();
    expect(
      formatTemporalForDisplay("2024-02-30T00:00:00Z", "minute", IN),
    ).toBeNull();
  });

  it("reads the sub-second UTC shape a Date serializes to", () => {
    expect(
      formatTemporalForDisplay("2024-01-15T12:34:56.789Z", "minute", IN),
    ).toBe("2024-01-15 18:04");
  });

  it("refuses a zone the runtime does not know instead of falling back", () => {
    // Only reachable by bypassing the check, but pinned anyway: the answer is
    // a refusal, never a moment read on some other clock.
    const bad = "Nowhere/Bad" as TimeZone;
    expect(
      formatTemporalForDisplay("2024-01-15T12:34:56Z", "minute", bad),
    ).toBeNull();
    expect(describeInstantForDisplay("2024-01-15T12:34:56Z", bad)).toBeNull();
  });
});

describe("describeInstantForDisplay", () => {
  it("describes the full moment with the seconds and the offset", () => {
    expect(describeInstantForDisplay("2024-01-15T12:34:56Z", IN)).toBe(
      "2024-01-15 18:04:56 (UTC+05:30)",
    );
    expect(describeInstantForDisplay("2024-01-15T12:34:56Z", UTC)).toBe(
      "2024-01-15 12:34:56 (UTC+00:00)",
    );
    expect(describeInstantForDisplay("2024-01-15T12:34:56Z", DST)).toBe(
      "2024-01-15 04:34:56 (UTC-08:00)",
    );
  });

  it("starts with the text the cell shows", () => {
    const instant = "2026-04-05T06:30:00Z";
    const cell = formatTemporalForDisplay(instant, "minute", DST);

    expect(describeInstantForDisplay(instant, DST)).toBe(
      `${cell}:00 (UTC-07:00)`,
    );
  });

  it("has no moment to describe for a calendar date", () => {
    expect(describeInstantForDisplay("2024-01-15", IN)).toBeNull();
    expect(describeInstantForDisplay("not a date", IN)).toBeNull();
  });
});

describe("time zone validity", () => {
  it("accepts IANA ids and UTC", () => {
    expect(isValidTimeZone("Asia/Kolkata")).toBe(true);
    expect(isValidTimeZone("America/New_York")).toBe(true);
    expect(isValidTimeZone("UTC")).toBe(true);
  });

  it("rejects a typo and empty text", () => {
    expect(isValidTimeZone("Nowhere/Special")).toBe(false);
    expect(isValidTimeZone("Asia/Kolkota")).toBe(false);
    expect(isValidTimeZone("")).toBe(false);
  });

  it("reports the device zone as a valid zone", () => {
    expect(isValidTimeZone(deviceTimeZone())).toBe(true);
  });

  it("hands back the same id it was given, once checked", () => {
    expect(parseTimeZone("Asia/Kolkata")).toBe("Asia/Kolkata");
    expect(parseTimeZone("Asia/Kolkata")).toBe("Asia/Kolkata");
  });

  it("names the mistake for a zone a caller got wrong", () => {
    expect(() => parseTimeZone("Asia/Kolkota")).toThrow(
      /not a time zone this runtime knows/,
    );
    expect(() => parseTimeZone("")).toThrow();
  });
});
