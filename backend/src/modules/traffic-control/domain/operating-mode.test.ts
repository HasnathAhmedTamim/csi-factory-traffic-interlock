import { describe, expect, it } from "vitest";
import { DomainError } from "./errors.js";
import { assertModeChange, assertTargetAllowed, canChangeMode } from "./operating-mode.js";
import { OPERATING_MODES } from "./traffic.js";

const verified = { controllerOnline: true, signalsInSync: true };

describe("operating mode changes", () => {
  it("allows the documented changes", () => {
    expect(canChangeMode("AUTOMATIC", "MANUAL")).toBe(true);
    expect(canChangeMode("AUTOMATIC", "EMERGENCY")).toBe(true);
    expect(canChangeMode("MANUAL", "AUTOMATIC")).toBe(true);
    expect(canChangeMode("MANUAL", "EMERGENCY")).toBe(true);
    expect(canChangeMode("EMERGENCY", "AUTOMATIC")).toBe(true);
    expect(canChangeMode("DEGRADED", "AUTOMATIC")).toBe(true);
  });

  it("lets every mode fall back to DEGRADED (fail-safe)", () => {
    for (const mode of OPERATING_MODES.filter((m) => m !== "DEGRADED")) {
      expect(() => assertModeChange(mode, "DEGRADED")).not.toThrow();
    }
  });

  it("rejects a manual override of an active emergency", () => {
    expect(() => assertModeChange("EMERGENCY", "MANUAL")).toThrow(DomainError);
    expect(() => assertModeChange("EMERGENCY", "MANUAL")).toThrow(/EMERGENCY to MANUAL/);
  });

  it("rejects leaving DEGRADED for anything but AUTOMATIC", () => {
    for (const to of ["MANUAL", "EMERGENCY"] as const) {
      expect(() => assertModeChange("DEGRADED", to, verified)).toThrow(/cannot change/);
    }
  });

  it("rejects no-op mode changes", () => {
    for (const mode of OPERATING_MODES) {
      expect(canChangeMode(mode, mode)).toBe(false);
    }
  });

  it("leaves DEGRADED only after the controller and signals are verified", () => {
    expect(() => assertModeChange("DEGRADED", "AUTOMATIC")).toThrow(/Cannot leave DEGRADED/);
    expect(() =>
      assertModeChange("DEGRADED", "AUTOMATIC", { controllerOnline: false, signalsInSync: true }),
    ).toThrow(/Cannot leave DEGRADED/);
    expect(() =>
      assertModeChange("DEGRADED", "AUTOMATIC", { controllerOnline: true, signalsInSync: false }),
    ).toThrow(/Cannot leave DEGRADED/);
    expect(() => assertModeChange("DEGRADED", "AUTOMATIC", verified)).not.toThrow();
  });
});

describe("targets per mode", () => {
  it("allows only ALL_RED (null target) in DEGRADED", () => {
    expect(() => assertTargetAllowed("DEGRADED", null)).not.toThrow();
    expect(() => assertTargetAllowed("DEGRADED", "NORTH_SOUTH")).toThrow(/DEGRADED/);
  });

  it("allows any target in the other modes", () => {
    for (const mode of ["AUTOMATIC", "MANUAL", "EMERGENCY"] as const) {
      expect(() => assertTargetAllowed(mode, "EAST_WEST")).not.toThrow();
      expect(() => assertTargetAllowed(mode, null)).not.toThrow();
    }
  });
});
