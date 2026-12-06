import { describe, expect, it } from "vitest";
import {
  applyOperatorCommand,
  controlStep,
  nextEvaluationAt,
  type ControlConfig,
  type ControlEvent,
  type ControlState,
} from "./junction-control.js";
import { buildDemand, type DemandRow } from "./scheduler.js";
import { validateAspectChange, type SignalTimeline } from "./signal-timeline.js";
import { describeAspect, findSignalConflict, signalsFor, type SignalAspect } from "./signals.js";
import { ALL_RED_DURATION_MS, YELLOW_DURATION_MS, type Phase } from "./traffic.js";

const T0 = new Date("2026-01-01T08:00:00.000Z");
const at = (s: number) => new Date(T0.getTime() + s * 1000);
const config: ControlConfig = { minGreenMs: 10_000, starvationThresholdMs: 60_000, manualOverrideMs: 120_000 };
const noDemand = buildDemand([]);

const row = (direction: DemandRow["direction"], vehicleType: DemandRow["vehicleType"], arrivedSec = 0): DemandRow => ({
  direction,
  vehicleType,
  count: 1,
  oldestArrivedAt: at(arrivedSec),
});

function state(overrides: Partial<ControlState> & { timeline?: SignalTimeline } = {}): ControlState {
  return {
    mode: "AUTOMATIC",
    timeline: { aspect: { stage: "GREEN", phase: "NORTH_SOUTH" }, since: T0, target: "NORTH_SOUTH" },
    manualPhase: null,
    manualExpiresAt: null,
    ...overrides,
  };
}

const types = (events: ControlEvent[]) => events.map((e) => e.type);
const aspectOf = (s: ControlState) => describeAspect(s.timeline.aspect);

/** Runs controlStep at each given second and returns the aspect after each. */
function run(s: ControlState, demand: ReturnType<typeof buildDemand>, seconds: number[]) {
  const seen: string[] = [];
  for (const sec of seconds) {
    s = controlStep(s, demand, at(sec), config).state;
    seen.push(aspectOf(s));
  }
  return { state: s, seen };
}

describe("controlStep in AUTOMATIC mode", () => {
  it("serves demand from ALL_RED after the 2 s ALL_RED hold", () => {
    const idle = state({ timeline: { aspect: { stage: "ALL_RED" }, since: T0, target: null } });
    const demand = buildDemand([row("EAST", "TRUCK")]);

    const early = controlStep(idle, demand, at(1), config);
    expect(types(early.events)).toEqual(["TARGET_CHANGED"]);
    expect(aspectOf(early.state)).toBe("ALL_RED");

    const due = controlStep(early.state, demand, at(2), config);
    expect(aspectOf(due.state)).toBe("GREEN(EAST_WEST)");
  });

  it("changes phase only via YELLOW (5 s) and ALL_RED (2 s)", () => {
    const demand = buildDemand([row("EAST", "TRUCK")]);
    const { seen } = run(state(), demand, [10, 14, 15, 16, 17]);
    expect(seen).toEqual(["YELLOW(NORTH_SOUTH)", "YELLOW(NORTH_SOUTH)", "ALL_RED", "ALL_RED", "GREEN(EAST_WEST)"]);
  });
});

describe("emergency pre-emption", () => {
  it("pre-empts a GREEN before its minimum time, still through YELLOW and ALL_RED", () => {
    const demand = buildDemand([row("WEST", "EMERGENCY", 1)]);
    const first = controlStep(state(), demand, at(1), config);
    expect(first.state.mode).toBe("EMERGENCY");
    expect(types(first.events)).toEqual(["MODE_CHANGED", "TARGET_CHANGED", "STEP"]);
    expect(first.events[1]).toMatchObject({ to: "EAST_WEST", reason: "EMERGENCY" });
    expect(aspectOf(first.state)).toBe("YELLOW(NORTH_SOUTH)");

    const { seen } = run(first.state, demand, [5.9, 6, 7.9, 8]);
    expect(seen).toEqual(["YELLOW(NORTH_SOUTH)", "ALL_RED", "ALL_RED", "GREEN(EAST_WEST)"]);
  });

  it("supersedes MANUAL mode and returns to AUTOMATIC once the emergency has cleared", () => {
    const manual = state({ mode: "MANUAL", manualPhase: "NORTH_SOUTH", manualExpiresAt: at(120) });
    const r = controlStep(manual, buildDemand([row("EAST", "EMERGENCY")]), at(5), config);
    expect(r.events[0]).toMatchObject({ type: "MANUAL_ENDED", outcome: "SUPERSEDED", phase: "NORTH_SOUTH" });
    expect(r.events[1]).toMatchObject({ type: "MODE_CHANGED", from: "MANUAL", to: "EMERGENCY" });
    expect(r.state.manualPhase).toBeNull();

    const cleared = controlStep(r.state, noDemand, at(6), config);
    expect(cleared.state.mode).toBe("AUTOMATIC");
    expect(cleared.state.manualPhase).toBeNull(); // the manual override is not resumed
  });

  it("keeps serving the current emergency when a later one appears on the other phase", () => {
    const em = state({ mode: "EMERGENCY" });
    const demand = buildDemand([row("NORTH", "EMERGENCY", 0), row("EAST", "EMERGENCY", 10)]);
    const r = controlStep(em, demand, at(20), config);
    expect(r.state.timeline.target).toBe("NORTH_SOUTH");
    expect(r.events).toEqual([]);
  });

  it("is not served in DEGRADED mode: fail-safe holds ALL_RED", () => {
    const degraded = state({ mode: "DEGRADED" });
    const r = controlStep(degraded, buildDemand([row("EAST", "EMERGENCY")]), at(1), config);
    expect(r.state.mode).toBe("DEGRADED");
    expect(r.state.timeline.target).toBeNull();
    expect(aspectOf(r.state)).toBe("YELLOW(NORTH_SOUTH)");
  });
});

describe("operator commands", () => {
  it("MANUAL_GREEN_REQUEST enters MANUAL with an expiry and retargets through the timeline", () => {
    const d = applyOperatorCommand(state(), { type: "MANUAL_GREEN_REQUEST", phase: "EAST_WEST" }, at(3), config);
    if (!d.accepted) throw new Error("expected acceptance");
    expect(d.state.mode).toBe("MANUAL");
    expect(d.state.manualExpiresAt).toEqual(at(123));
    expect(d.state.timeline.aspect).toEqual({ stage: "GREEN", phase: "NORTH_SOUTH" }); // no direct state write
    expect(d.state.timeline.target).toBe("EAST_WEST");

    // Manual control ignores the minimum GREEN and the scores, but not the clearance sequence.
    const { seen } = run(d.state, buildDemand([row("NORTH", "TRUCK")]), [3, 8, 10]);
    expect(seen).toEqual(["YELLOW(NORTH_SOUTH)", "ALL_RED", "GREEN(EAST_WEST)"]);
  });

  it("rejects a conflicting request while a transition is in progress, but accepts the same target", () => {
    const moving = state({
      mode: "MANUAL",
      manualPhase: "EAST_WEST",
      timeline: { aspect: { stage: "YELLOW", phase: "NORTH_SOUTH" }, since: T0, target: "EAST_WEST" },
    });
    const conflicting = applyOperatorCommand(moving, { type: "MANUAL_GREEN_REQUEST", phase: "NORTH_SOUTH" }, at(1), config);
    expect(conflicting).toMatchObject({ accepted: false, code: "TRANSITION_IN_PROGRESS" });

    const same = applyOperatorCommand(moving, { type: "MANUAL_GREEN_REQUEST", phase: "EAST_WEST" }, at(1), config);
    expect(same.accepted).toBe(true);
    if (same.accepted) expect(same.events[0]).toMatchObject({ type: "MANUAL_ENDED", outcome: "SUPERSEDED" });
  });

  it("rejects commands during EMERGENCY and DEGRADED", () => {
    for (const mode of ["EMERGENCY", "DEGRADED"] as const) {
      for (const command of [{ type: "MANUAL_GREEN_REQUEST", phase: "EAST_WEST" } as const, { type: "RETURN_TO_AUTOMATIC" } as const]) {
        const d = applyOperatorCommand(state({ mode }), command, at(1), config);
        expect(d).toMatchObject({ accepted: false, code: mode === "EMERGENCY" ? "EMERGENCY_ACTIVE" : "JUNCTION_DEGRADED" });
      }
    }
  });

  it("RETURN_TO_AUTOMATIC ends MANUAL; in AUTOMATIC it is an accepted no-op", () => {
    const manual = state({ mode: "MANUAL", manualPhase: "NORTH_SOUTH", manualExpiresAt: at(100) });
    const d = applyOperatorCommand(manual, { type: "RETURN_TO_AUTOMATIC" }, at(5), config);
    expect(d.accepted && d.state.mode).toBe("AUTOMATIC");
    if (d.accepted) expect(d.events.map((e) => e.type)).toEqual(["MANUAL_ENDED", "MODE_CHANGED"]);

    const noop = applyOperatorCommand(state(), { type: "RETURN_TO_AUTOMATIC" }, at(5), config);
    expect(noop).toMatchObject({ accepted: true, events: [] });
  });

  it("a manual override expires and the junction returns to AUTOMATIC", () => {
    const manual = state({ mode: "MANUAL", manualPhase: "NORTH_SOUTH", manualExpiresAt: at(120) });
    expect(controlStep(manual, noDemand, at(119.999), config).state.mode).toBe("MANUAL");
    const r = controlStep(manual, noDemand, at(120), config);
    expect(r.state.mode).toBe("AUTOMATIC");
    expect(r.events[0]).toMatchObject({ type: "MANUAL_ENDED", outcome: "EXPIRED" });
  });
});

describe("nextEvaluationAt", () => {
  it("is the next clearance step while in transition", () => {
    const s = state({ timeline: { aspect: { stage: "YELLOW", phase: "NORTH_SOUTH" }, since: at(3), target: "EAST_WEST" } });
    expect(nextEvaluationAt(s, noDemand, at(4), config)).toEqual(at(8));
  });

  it("includes the manual expiry", () => {
    const s = state({ mode: "MANUAL", manualPhase: "NORTH_SOUTH", manualExpiresAt: at(120) });
    expect(nextEvaluationAt(s, noDemand, at(4), config)).toEqual(at(120));
  });

  it("is the end of the minimum GREEN, then a periodic re-score, while GREEN is contested", () => {
    const demand = buildDemand([row("EAST", "TRUCK")]);
    expect(nextEvaluationAt(state(), demand, at(4), config)).toEqual(at(10));
    expect(nextEvaluationAt(state(), demand, at(30), config)).toEqual(at(35));
  });

  it("is null when nothing is pending (waits for telemetry or commands)", () => {
    expect(nextEvaluationAt(state(), noDemand, at(4), config)).toBeNull();
  });
});

describe("randomized simulation: arbitration never breaks safety and emergencies are served", () => {
  function rng(seed: number) {
    let a = seed;
    return () => {
      a = (a + 0x6d2b79f5) | 0;
      let r = Math.imul(a ^ (a >>> 15), 1 | a);
      r = (r + Math.imul(r ^ (r >>> 7), 61 | r)) ^ r;
      return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
    };
  }

  it.each([7, 99, 2026])("seed %i", (seed) => {
    const random = rng(seed);
    const directions = ["NORTH", "SOUTH", "EAST", "WEST"] as const;
    const vehicleTypes = ["EMERGENCY", "TRUCK", "FORKLIFT", "EMPLOYEE_VEHICLE"] as const;
    const rows: DemandRow[] = [];
    let s = state({ timeline: { aspect: { stage: "ALL_RED" }, since: T0, target: null } });
    let now = 0;
    const history: Array<{ aspect: SignalAspect; t: number }> = [{ aspect: s.timeline.aspect, t: 0 }];
    let emergencyWaitingSince: { phase: Phase; t: number } | null = null;

    for (let i = 0; i < 4_000; i++) {
      now += Math.floor(random() * 1_500);
      const roll = random();
      if (roll < 0.1 && rows.length < 12) {
        const type = random() < 0.15 ? "EMERGENCY" : vehicleTypes[1 + Math.floor(random() * 3)]!;
        rows.push(row(directions[Math.floor(random() * 4)]!, type, now / 1000));
      } else if (roll < 0.2 && rows.length > 0) {
        rows.splice(Math.floor(random() * rows.length), 1);
      } else if (roll < 0.25) {
        const phase: Phase = random() < 0.5 ? "NORTH_SOUTH" : "EAST_WEST";
        const d = applyOperatorCommand(s, { type: "MANUAL_GREEN_REQUEST", phase }, at(now / 1000), config);
        if (d.accepted) s = d.state;
      } else if (roll < 0.28) {
        const d = applyOperatorCommand(s, { type: "RETURN_TO_AUTOMATIC" }, at(now / 1000), config);
        if (d.accepted) s = d.state;
      }

      const demand = buildDemand(rows);
      const r = controlStep(s, demand, at(now / 1000), config);
      s = r.state;
      if (r.events.some((e) => e.type === "STEP")) history.push({ aspect: s.timeline.aspect, t: now });

      expect(findSignalConflict(signalsFor(s.timeline.aspect))).toBeNull();

      // An emergency vehicle that stays waiting gets its GREEN within YELLOW + ALL_RED (+ timer slack).
      const emergencyRow = rows.find((x) => x.vehicleType === "EMERGENCY");
      if (emergencyRow) {
        expect(s.mode).toBe("EMERGENCY");
        const phase = s.timeline.target!;
        if (!emergencyWaitingSince || emergencyWaitingSince.phase !== phase) emergencyWaitingSince = { phase, t: now };
        const servedPhase = s.timeline.aspect.stage === "GREEN" ? s.timeline.aspect.phase : null;
        if (servedPhase !== phase) {
          expect(now - emergencyWaitingSince.t).toBeLessThanOrEqual(YELLOW_DURATION_MS + ALL_RED_DURATION_MS + 3_000);
        }
      } else {
        emergencyWaitingSince = null;
        expect(s.mode).not.toBe("EMERGENCY");
      }
    }

    for (let i = 1; i < history.length; i++) {
      expect(() => validateAspectChange(history[i - 1]!.aspect, history[i]!.aspect, history[i]!.t - history[i - 1]!.t)).not.toThrow();
    }
    expect(history.length).toBeGreaterThan(50);
  });
});
