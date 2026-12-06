import { describe, expect, it } from "vitest";
import {
  buildDemand,
  chooseAutomaticTarget,
  isStarving,
  phaseScore,
  pickEmergencyPhase,
  type DemandRow,
} from "./scheduler.js";
import type { SignalTimeline } from "./signal-timeline.js";

const T0 = new Date("2026-01-01T08:00:00.000Z");
const at = (s: number) => new Date(T0.getTime() + s * 1000);
const config = { minGreenMs: 10_000, starvationThresholdMs: 60_000 };

const row = (direction: DemandRow["direction"], vehicleType: DemandRow["vehicleType"], count: number, arrivedSec = 0) => ({
  direction,
  vehicleType,
  count,
  oldestArrivedAt: at(arrivedSec),
});

const greenNS = (sinceSec = 0): SignalTimeline => ({
  aspect: { stage: "GREEN", phase: "NORTH_SOUTH" },
  since: at(sinceSec),
  target: "NORTH_SOUTH",
});
const allRedIdle: SignalTimeline = { aspect: { stage: "ALL_RED" }, since: T0, target: null };

describe("buildDemand", () => {
  it("aggregates directions into phases with weights, oldest arrival and emergencies", () => {
    const demand = buildDemand([
      row("NORTH", "TRUCK", 2, 30),
      row("SOUTH", "FORKLIFT", 1, 10),
      row("EAST", "EMPLOYEE_VEHICLE", 3, 50),
      row("WEST", "EMERGENCY", 1, 55),
    ]);
    expect(demand.NORTH_SOUTH).toEqual({
      vehicles: 3,
      weightedQueue: 2 * 3 + 1 * 2,
      oldestArrivedAt: at(10),
      emergencies: 0,
      oldestEmergencyAt: null,
    });
    expect(demand.EAST_WEST).toEqual({
      vehicles: 4,
      weightedQueue: 3, // the emergency vehicle is weighted 0
      oldestArrivedAt: at(50),
      emergencies: 1,
      oldestEmergencyAt: at(55),
    });
  });
});

describe("phaseScore = 10 × weighted queue + whole seconds of the oldest wait", () => {
  it("follows the documented formula", () => {
    const demand = buildDemand([row("NORTH", "TRUCK", 1, 0), row("SOUTH", "EMPLOYEE_VEHICLE", 2, 5)]);
    // weighted = 3 + 2 = 5 → 50; oldest waited 42.9 s → 42
    expect(phaseScore(demand.NORTH_SOUTH, new Date(at(42).getTime() + 900))).toBe(92);
    expect(phaseScore(demand.EAST_WEST, at(42))).toBe(0);
  });

  it("ranks a heavier queue above a longer but lighter one, until the wait catches up", () => {
    const demand = buildDemand([row("NORTH", "TRUCK", 2, 0), row("EAST", "EMPLOYEE_VEHICLE", 1, -40)]);
    // NS: 60 + 10 = 70 ; EW: 10 + 50 = 60 at t = 10 s
    expect(phaseScore(demand.NORTH_SOUTH, at(10))).toBeGreaterThan(phaseScore(demand.EAST_WEST, at(10)));
  });

  it("detects starvation at exactly the threshold", () => {
    const demand = buildDemand([row("EAST", "FORKLIFT", 1, 0)]);
    expect(isStarving(demand.EAST_WEST, at(59.999), config.starvationThresholdMs)).toBe(false);
    expect(isStarving(demand.EAST_WEST, at(60), config.starvationThresholdMs)).toBe(true);
    expect(isStarving(demand.NORTH_SOUTH, at(600), config.starvationThresholdMs)).toBe(false); // empty queue
  });
});

describe("pickEmergencyPhase", () => {
  it("returns null without emergency vehicles", () => {
    expect(pickEmergencyPhase(buildDemand([row("NORTH", "TRUCK", 5)]))).toBeNull();
  });

  it("serves the emergency vehicle that has waited longest, NORTH_SOUTH on a tie", () => {
    expect(pickEmergencyPhase(buildDemand([row("EAST", "EMERGENCY", 1, 3), row("SOUTH", "EMERGENCY", 1, 7)]))).toBe(
      "EAST_WEST",
    );
    expect(pickEmergencyPhase(buildDemand([row("EAST", "EMERGENCY", 1, 5), row("SOUTH", "EMERGENCY", 1, 5)]))).toBe(
      "NORTH_SOUTH",
    );
  });
});

describe("chooseAutomaticTarget", () => {
  it("holds ALL_RED when nobody is waiting", () => {
    expect(chooseAutomaticTarget(allRedIdle, buildDemand([]), at(5), config)).toEqual({ target: null, reason: "NO_DEMAND" });
  });

  it("from ALL_RED serves the highest score; ties go to the longest wait, then NORTH_SOUTH", () => {
    expect(
      chooseAutomaticTarget(allRedIdle, buildDemand([row("NORTH", "FORKLIFT", 1, 0), row("EAST", "TRUCK", 1, 0)]), at(5), config),
    ).toEqual({ target: "EAST_WEST", reason: "SCORE" });

    // Equal scores (30 + 5 vs 30 + 5) and equal waits → NORTH_SOUTH
    expect(
      chooseAutomaticTarget(allRedIdle, buildDemand([row("SOUTH", "TRUCK", 1, 0), row("WEST", "TRUCK", 1, 0)]), at(5), config)
        .target,
    ).toBe("NORTH_SOUTH");
  });

  it("keeps GREEN while the other phase has no demand", () => {
    const demand = buildDemand([row("NORTH", "TRUCK", 1, 0)]);
    expect(chooseAutomaticTarget(greenNS(), demand, at(500), config)).toEqual({
      target: "NORTH_SOUTH",
      reason: "NO_COMPETING_DEMAND",
    });
  });

  it("respects the minimum GREEN time even against a much higher score", () => {
    const demand = buildDemand([row("EAST", "TRUCK", 10, 0)]);
    expect(chooseAutomaticTarget(greenNS(0), demand, at(9.999), config)).toEqual({ target: "NORTH_SOUTH", reason: "MIN_GREEN" });
    expect(chooseAutomaticTarget(greenNS(0), demand, at(10), config)).toEqual({ target: "EAST_WEST", reason: "SCORE" });
  });

  it("switches only on a strictly higher score; a tie keeps the current GREEN", () => {
    const tie = buildDemand([row("NORTH", "TRUCK", 1, 0), row("EAST", "TRUCK", 1, 0)]);
    expect(chooseAutomaticTarget(greenNS(0), tie, at(30), config).target).toBe("NORTH_SOUTH");
  });

  it("starvation overrides a lower score once the threshold is reached", () => {
    // NS: 5 trucks (150 + wait); EW: 1 employee vehicle (10 + wait) waiting since t=0.
    const demand = buildDemand([row("NORTH", "TRUCK", 5, 59), row("EAST", "EMPLOYEE_VEHICLE", 1, 0)]);
    expect(chooseAutomaticTarget(greenNS(0), demand, at(59), config)).toEqual({ target: "NORTH_SOUTH", reason: "SCORE" });
    expect(chooseAutomaticTarget(greenNS(0), demand, at(60), config)).toEqual({ target: "EAST_WEST", reason: "STARVATION" });
  });

  it("from ALL_RED, among starving phases the longest wait wins even with a lower score", () => {
    const demand = buildDemand([row("NORTH", "TRUCK", 5, 10), row("EAST", "EMPLOYEE_VEHICLE", 1, 0)]);
    expect(chooseAutomaticTarget(allRedIdle, demand, at(100), config)).toEqual({ target: "EAST_WEST", reason: "STARVATION" });
  });

  it("does not re-plan during a clearance", () => {
    const yellow: SignalTimeline = { aspect: { stage: "YELLOW", phase: "NORTH_SOUTH" }, since: T0, target: "EAST_WEST" };
    const demand = buildDemand([row("NORTH", "TRUCK", 50, 0)]);
    expect(chooseAutomaticTarget(yellow, demand, at(1), config)).toEqual({ target: "EAST_WEST", reason: "IN_TRANSITION" });
  });
});
