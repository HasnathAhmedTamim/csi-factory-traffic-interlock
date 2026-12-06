import { describe, expect, it } from "vitest";
import { SafetyViolationError } from "./errors.js";
import {
  assertNoConflictingSignals,
  compareSignals,
  findSignalConflict,
  sameAspect,
  signalsFor,
  type ObservedSignalSet,
} from "./signals.js";
import { conflictingPhase, phaseOf } from "./traffic.js";

describe("phase model", () => {
  it("groups NORTH+SOUTH and EAST+WEST into conflicting phases", () => {
    expect(phaseOf("NORTH")).toBe("NORTH_SOUTH");
    expect(phaseOf("SOUTH")).toBe("NORTH_SOUTH");
    expect(phaseOf("EAST")).toBe("EAST_WEST");
    expect(phaseOf("WEST")).toBe("EAST_WEST");
    expect(conflictingPhase("NORTH_SOUTH")).toBe("EAST_WEST");
    expect(conflictingPhase("EAST_WEST")).toBe("NORTH_SOUTH");
  });
});

describe("signalsFor", () => {
  it("derives all four directions from an aspect", () => {
    expect(signalsFor({ stage: "ALL_RED" })).toEqual({ NORTH: "RED", SOUTH: "RED", EAST: "RED", WEST: "RED" });
    expect(signalsFor({ stage: "GREEN", phase: "NORTH_SOUTH" })).toEqual({
      NORTH: "GREEN",
      SOUTH: "GREEN",
      EAST: "RED",
      WEST: "RED",
    });
    expect(signalsFor({ stage: "YELLOW", phase: "EAST_WEST" })).toEqual({
      NORTH: "RED",
      SOUTH: "RED",
      EAST: "YELLOW",
      WEST: "YELLOW",
    });
  });

  it("never produces conflicting signals for any aspect", () => {
    for (const stage of ["GREEN", "YELLOW"] as const) {
      for (const phase of ["NORTH_SOUTH", "EAST_WEST"] as const) {
        expect(findSignalConflict(signalsFor({ stage, phase }))).toBeNull();
      }
    }
  });
});

describe("conflict detection", () => {
  const red: ObservedSignalSet = { NORTH: "RED", SOUTH: "RED", EAST: "RED", WEST: "RED" };

  it("rejects GREEN on both phases", () => {
    const signals = { ...red, NORTH: "GREEN", EAST: "GREEN" } as const;
    expect(findSignalConflict(signals)).toMatch(/both non-RED/);
    expect(() => assertNoConflictingSignals(signals)).toThrow(SafetyViolationError);
  });

  it("rejects YELLOW on one phase with GREEN on the other", () => {
    expect(() => assertNoConflictingSignals({ ...red, SOUTH: "YELLOW", WEST: "GREEN" })).toThrow(/Conflicting/);
  });

  it("allows one phase non-RED and ignores unverified (null) directions", () => {
    expect(findSignalConflict({ ...red, NORTH: "GREEN", SOUTH: "GREEN" })).toBeNull();
    expect(findSignalConflict({ NORTH: "GREEN", SOUTH: null, EAST: null, WEST: "RED" })).toBeNull();
  });

  it("reports the error code SIGNAL_CONFLICT", () => {
    try {
      assertNoConflictingSignals({ ...red, NORTH: "GREEN", WEST: "YELLOW" });
      expect.unreachable();
    } catch (error) {
      expect((error as SafetyViolationError).code).toBe("SIGNAL_CONFLICT");
    }
  });
});

describe("compareSignals (desired vs actual)", () => {
  const desired = signalsFor({ stage: "GREEN", phase: "NORTH_SOUTH" });

  it("is IN_SYNC only when every actual color is confirmed and equal", () => {
    expect(compareSignals(desired, { ...desired })).toEqual({ status: "IN_SYNC" });
  });

  it("is UNVERIFIED when any actual color is unknown", () => {
    expect(compareSignals(desired, { NORTH: "GREEN", SOUTH: "GREEN", EAST: null, WEST: null })).toEqual({
      status: "UNVERIFIED",
      unverified: ["EAST", "WEST"],
    });
  });

  it("is DIVERGED when a confirmed color differs, even if others are unknown", () => {
    expect(compareSignals(desired, { NORTH: "RED", SOUTH: null, EAST: "RED", WEST: "RED" })).toEqual({
      status: "DIVERGED",
      diverged: ["NORTH"],
    });
  });
});

describe("sameAspect", () => {
  it("compares stage and phase", () => {
    expect(sameAspect({ stage: "ALL_RED" }, { stage: "ALL_RED" })).toBe(true);
    expect(sameAspect({ stage: "GREEN", phase: "EAST_WEST" }, { stage: "GREEN", phase: "EAST_WEST" })).toBe(true);
    expect(sameAspect({ stage: "GREEN", phase: "EAST_WEST" }, { stage: "YELLOW", phase: "EAST_WEST" })).toBe(false);
    expect(sameAspect({ stage: "GREEN", phase: "EAST_WEST" }, { stage: "ALL_RED" })).toBe(false);
  });
});
