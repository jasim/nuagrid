import { describe, expect, it } from "vitest";
import {
  parseBoolean,
  parseDate,
  parseNumericInput,
  parseText,
  parseTimestamp,
} from "./parse";
import { parseTimeZone } from "./temporal";

describe("parseNumericInput", () => {
  it("decodes finite editor text", () => {
    expect(parseNumericInput("12.50")).toEqual({ ok: true, value: 12.5 });
    expect(parseNumericInput(" 1,250 ")).toEqual({ ok: true, value: 1250 });
  });

  it("keeps empty and invalid input distinct", () => {
    expect(parseNumericInput("  ")).toEqual({ ok: true, value: null });
    expect(parseNumericInput("-")).toEqual({ ok: false });
  });
});

describe("parseText", () => {
  it("accepts any text", () => {
    expect(parseText("abc")).toEqual({ ok: true, value: "abc" });
  });
});

// Text a column cannot parse is never written (owner question 14c; bug rows
// 17 and 18 of the property-testing plan (git history)).
describe("parseBoolean", () => {
  it("reads yes and no words", () => {
    expect(parseBoolean(" Yes ")).toEqual({ ok: true, value: true });
    expect(parseBoolean("1")).toEqual({ ok: true, value: true });
    expect(parseBoolean("no")).toEqual({ ok: true, value: false });
    expect(parseBoolean("OFF")).toEqual({ ok: true, value: false });
  });

  it("clears the cell for empty text", () => {
    expect(parseBoolean("")).toEqual({ ok: true, value: null });
    expect(parseBoolean("  ")).toEqual({ ok: true, value: null });
  });

  it("refuses text that is neither a yes nor a no word", () => {
    expect(parseBoolean("maybe")).toEqual({ ok: false });
    expect(parseBoolean("x")).toEqual({ ok: false });
  });
});

describe("parseDate", () => {
  it("accepts a calendar date as written, and clears for empty text", () => {
    expect(parseDate("2026-01-02")).toEqual({ ok: true, value: "2026-01-02" });
    expect(parseDate(" 2024-02-29 ")).toEqual({ ok: true, value: "2024-02-29" });
    expect(parseDate("  ")).toEqual({ ok: true, value: null });
  });

  it("refuses text that is not a date that exists", () => {
    for (const text of ["tomorrow", "Ann", "2026-02-30", "2026-13-01", "2026-5-1"]) {
      expect(parseDate(text)).toEqual({ ok: false });
    }
  });

  it("refuses a date-time: a date column holds days", () => {
    expect(parseDate("2026-08-23T11:08:00Z")).toEqual({ ok: false });
  });
});

describe("parseTimestamp", () => {
  const IN = parseTimeZone("Asia/Kolkata");
  // Spring-forward in Los Angeles: 02:30 does not exist on 2026-03-08.
  const LA = parseTimeZone("America/Los_Angeles");

  it("stores an instant as the canonical UTC instant", () => {
    const canonical = { ok: true, value: "2026-08-23T11:08:00Z" };
    for (const text of [
      "2026-08-23T11:08:00Z",
      "2026-08-23T16:38+05:30",
      "20260823T110800Z",
      "2026-08-23t11:08z",
      "2026-08-23 11:08Z",
      "+002026-08-23T11:08:00Z",
    ]) {
      expect(parseTimestamp(text, IN)).toEqual(canonical);
    }
    // Second 60 is read as 59, as Temporal reads a leap second.
    expect(parseTimestamp("2026-08-23T11:08:60Z", IN)).toEqual({
      ok: true,
      value: "2026-08-23T11:08:59Z",
    });
  });

  it("refuses a plain date: a timestamp column holds moments", () => {
    expect(parseTimestamp("2026-08-23", IN)).toEqual({ ok: false });
  });

  // Temporal drops a bracketed zone when it reads the wall clock or the
  // offset, so the stored moment could differ from the one the text names.
  it("refuses a bracketed annotation", () => {
    for (const text of [
      "2026-08-23T16:38[Asia/Tokyo]",
      "2026-08-23T16:38:00+09:00[Asia/Kolkata]",
      "2026-08-23T16:38:00+05:30[Asia/Kolkata]",
      "2026-08-23T11:08:00Z[u-ca=hebrew]",
    ]) {
      expect(parseTimestamp(text, IN)).toEqual({ ok: false });
    }
  });

  it("reads a date-time with no offset on the display zone's wall clock", () => {
    expect(parseTimestamp("2026-08-23 16:38", IN)).toEqual({
      ok: true,
      value: "2026-08-23T11:08:00Z",
    });
    expect(parseTimestamp("2026-08-23T16:38", IN)).toEqual({
      ok: true,
      value: "2026-08-23T11:08:00Z",
    });
  });

  it("clears for empty text", () => {
    expect(parseTimestamp("", IN)).toEqual({ ok: true, value: null });
  });

  it("refuses text that names no moment that exists", () => {
    for (const text of ["tomorrow", "2026-02-30", "2026-02-30T10:00Z", "2026-02-30 10:00", "10:00"]) {
      expect(parseTimestamp(text, IN)).toEqual({ ok: false });
    }
    expect(parseTimestamp("2026-03-08 02:30", LA)).toEqual({ ok: false });
  });
});
