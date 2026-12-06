import { describe, expect, it } from "vitest";
import { DomainError, SafetyViolationError } from "./errors.js";
import {
  advance,
  initialTimeline,
  isAtRest,
  pendingStep,
  retarget,
  validateAspectChange,
  type SignalTimeline,
} from "./signal-timeline.js";
import { describeAspect, findSignalConflict, signalsFor, type SignalAspect } from "./signals.js";
import { ALL_RED_DURATION_MS, YELLOW_DURATION_MS, type OperatingMode, type Phase } from "./traffic.js";

const T0 = new Date("2026-01-01T08:00:00.000Z");
const at = (ms: number) => new Date(T0.getTime() + ms);

const GREEN_NS: SignalAspect = { stage: "GREEN", phase: "NORTH_SOUTH" };
const YELLOW_NS: SignalAspect = { stage: "YELLOW", phase: "NORTH_SOUTH" };
const GREEN_EW: SignalAspect = { stage: "GREEN", phase: "EAST_WEST" };
const YELLOW_EW: SignalAspect = { stage: "YELLOW", phase: "EAST_WEST" };
const ALL_RED: SignalAspect = { stage: "ALL_RED" };

function codeOf(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (error) {
    return (error as DomainError).code;
  }
  return undefined;
}

describe("validateAspectChange: mandatory sequence", () => {
  it("allows GREEN → YELLOW of the same phase at any time", () => {
    expect(() => validateAspectChange(GREEN_NS, YELLOW_NS, 0)).not.toThrow();
  });

  it("allows YELLOW → ALL_RED only after 5 s", () => {
    expect(codeOf(() => validateAspectChange(YELLOW_NS, ALL_RED, YELLOW_DURATION_MS - 1))).toBe("CLEARANCE_TOO_SHORT");
    expect(() => validateAspectChange(YELLOW_NS, ALL_RED, YELLOW_DURATION_MS)).not.toThrow();
  });

  it("allows ALL_RED → GREEN only after 2 s", () => {
    expect(codeOf(() => validateAspectChange(ALL_RED, GREEN_EW, ALL_RED_DURATION_MS - 1))).toBe("CLEARANCE_TOO_SHORT");
    expect(() => validateAspectChange(ALL_RED, GREEN_EW, ALL_RED_DURATION_MS)).not.toThrow();
  });

  it("forbids direct GREEN → GREEN, in either direction and however long GREEN was held", () => {
    expect(codeOf(() => validateAspectChange(GREEN_NS, GREEN_EW, 60_000))).toBe("DIRECT_GREEN_TO_GREEN");
    expect(codeOf(() => validateAspectChange(GREEN_EW, GREEN_NS, 60_000))).toBe("DIRECT_GREEN_TO_GREEN");
  });

  it("forbids skipping YELLOW (GREEN → ALL_RED)", () => {
    expect(codeOf(() => validateAspectChange(GREEN_NS, ALL_RED, 60_000))).toBe("YELLOW_SKIPPED");
  });

  it("forbids every other shortcut", () => {
    const forbidden: Array<[SignalAspect, SignalAspect]> = [
      [YELLOW_NS, GREEN_NS], // back to green
      [YELLOW_NS, GREEN_EW], // skip ALL_RED
      [GREEN_NS, YELLOW_EW], // yellow on the other phase
      [YELLOW_NS, YELLOW_EW],
      [ALL_RED, YELLOW_NS],
      [ALL_RED, ALL_RED],
      [GREEN_NS, GREEN_NS],
    ];
    for (const [from, to] of forbidden) {
      expect(() => validateAspectChange(from, to, 60_000), `${describeAspect(from)} → ${describeAspect(to)}`).toThrow(
        SafetyViolationError,
      );
    }
  });
});

describe("signal timeline", () => {
  it("starts at ALL_RED with no target and stays there", () => {
    const t = initialTimeline(T0);
    expect(t.aspect).toEqual(ALL_RED);
    expect(pendingStep(t)).toBeNull();
    expect(isAtRest(t)).toBe(true);
    expect(advance(t, at(3_600_000)).step).toBeNull();
  });

  it("runs a full phase change GREEN(NS) → YELLOW → ALL_RED → GREEN(EW) with the exact intervals", () => {
    let t: SignalTimeline = { aspect: GREEN_NS, since: T0, target: "NORTH_SOUTH" };
    t = retarget(t, "EAST_WEST", "AUTOMATIC");

    let r = advance(t, at(1_000));
    expect(r.timeline.aspect).toEqual(YELLOW_NS);
    t = r.timeline;

    // Not due before 5 s of YELLOW.
    expect(advance(t, at(1_000 + YELLOW_DURATION_MS - 1)).step).toBeNull();
    r = advance(t, at(1_000 + YELLOW_DURATION_MS));
    expect(r.timeline.aspect).toEqual(ALL_RED);
    t = r.timeline;

    // Not due before 2 s of ALL_RED.
    expect(advance(t, at(6_000 + ALL_RED_DURATION_MS - 1)).step).toBeNull();
    r = advance(t, at(6_000 + ALL_RED_DURATION_MS));
    expect(r.timeline.aspect).toEqual(GREEN_EW);
    expect(isAtRest(r.timeline)).toBe(true);
    expect(pendingStep(r.timeline)).toBeNull();
  });

  it("applies one step per call and reports it", () => {
    const t: SignalTimeline = { aspect: GREEN_NS, since: T0, target: "EAST_WEST" };
    const r = advance(t, at(3_600_000));
    expect(r.step).toEqual({ from: GREEN_NS, to: YELLOW_NS, at: at(3_600_000) });
    expect(r.timeline.since).toEqual(at(3_600_000));
  });

  it("measures clearance from when the aspect actually started, so late timers never shorten it", () => {
    const t: SignalTimeline = { aspect: GREEN_NS, since: T0, target: "EAST_WEST" };
    const yellow = advance(t, at(10_000)).timeline; // timer fired 10 s late
    expect(pendingStep(yellow)!.dueAt).toEqual(at(10_000 + YELLOW_DURATION_MS));
  });

  it("does not move when the target equals the current GREEN phase", () => {
    const t: SignalTimeline = { aspect: GREEN_NS, since: T0, target: "NORTH_SOUTH" };
    expect(pendingStep(t)).toBeNull();
    expect(advance(t, at(60_000)).timeline).toBe(t);
  });

  it("completes the clearance even if the target switches back during YELLOW", () => {
    let t: SignalTimeline = { aspect: YELLOW_NS, since: T0, target: "EAST_WEST" };
    t = retarget(t, "NORTH_SOUTH", "MANUAL");
    expect(pendingStep(t)!.to).toEqual(ALL_RED); // never YELLOW → GREEN
    t = advance(t, at(YELLOW_DURATION_MS)).timeline;
    t = advance(t, at(YELLOW_DURATION_MS + ALL_RED_DURATION_MS)).timeline;
    expect(t.aspect).toEqual(GREEN_NS);
  });

  it("serves an emergency retarget during ALL_RED without shortening ALL_RED", () => {
    let t: SignalTimeline = { aspect: ALL_RED, since: T0, target: "NORTH_SOUTH" };
    t = retarget(t, "EAST_WEST", "EMERGENCY");
    expect(advance(t, at(ALL_RED_DURATION_MS - 1)).step).toBeNull();
    expect(advance(t, at(ALL_RED_DURATION_MS)).timeline.aspect).toEqual(GREEN_EW);
  });

  it("fail-safe: a null target clears GREEN through YELLOW to ALL_RED and holds", () => {
    let t: SignalTimeline = { aspect: GREEN_EW, since: T0, target: "EAST_WEST" };
    t = retarget(t, null, "DEGRADED");
    t = advance(t, at(0)).timeline;
    expect(t.aspect).toEqual(YELLOW_EW);
    t = advance(t, at(YELLOW_DURATION_MS)).timeline;
    expect(t.aspect).toEqual(ALL_RED);
    expect(isAtRest(t)).toBe(true);
    expect(advance(t, at(3_600_000)).step).toBeNull();
  });

  it("refuses a GREEN target while DEGRADED", () => {
    const t = initialTimeline(T0);
    expect(() => retarget(t, "NORTH_SOUTH", "DEGRADED")).toThrow(DomainError);
  });

  it("retarget never changes the shown aspect", () => {
    const t: SignalTimeline = { aspect: GREEN_NS, since: T0, target: "NORTH_SOUTH" };
    const r = retarget(t, "EAST_WEST", "AUTOMATIC");
    expect(r.aspect).toEqual(GREEN_NS);
    expect(r.since).toEqual(T0);
  });
});

describe("randomized simulation: invariants hold for any sequence of intents", () => {
  /** Small deterministic PRNG (mulberry32) so failures are reproducible. */
  function rng(seed: number) {
    let a = seed;
    return () => {
      a = (a + 0x6d2b79f5) | 0;
      let r = Math.imul(a ^ (a >>> 15), 1 | a);
      r = (r + Math.imul(r ^ (r >>> 7), 61 | r)) ^ r;
      return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
    };
  }

  it.each([1, 42, 2026, 31337])("seed %i: no conflicts, only legal steps, full clearance intervals", (seed) => {
    const random = rng(seed);
    const targets: Array<Phase | null> = ["NORTH_SOUTH", "EAST_WEST", null];
    const modes: OperatingMode[] = ["AUTOMATIC", "MANUAL", "EMERGENCY", "DEGRADED"];

    let now = 0;
    let mode: OperatingMode = "AUTOMATIC";
    let t = initialTimeline(at(0));
    const history: Array<{ aspect: SignalAspect; since: number }> = [{ aspect: t.aspect, since: 0 }];

    for (let i = 0; i < 5_000; i++) {
      now += Math.floor(random() * 3_000); // timers may fire at any time, early or late
      const roll = random();
      if (roll < 0.15) {
        mode = modes[Math.floor(random() * modes.length)]!;
        if (mode === "DEGRADED") t = retarget(t, null, mode);
      } else if (roll < 0.45) {
        const target = targets[Math.floor(random() * targets.length)]!;
        if (mode === "DEGRADED" && target !== null) {
          expect(() => retarget(t, target, mode)).toThrow(DomainError);
        } else {
          t = retarget(t, target, mode);
        }
      }

      const r = advance(t, at(now));
      t = r.timeline;
      if (r.step) history.push({ aspect: t.aspect, since: now });

      expect(findSignalConflict(signalsFor(t.aspect))).toBeNull();
      if (mode === "DEGRADED") expect(t.target).toBeNull();
    }

    // Replay the history: every change is legal and every clearance interval was fully held.
    for (let i = 1; i < history.length; i++) {
      const prev = history[i - 1]!;
      const cur = history[i]!;
      expect(() => validateAspectChange(prev.aspect, cur.aspect, cur.since - prev.since)).not.toThrow();
    }
    // The run must have exercised real phase changes in both directions.
    const greens = history.filter((h) => h.aspect.stage === "GREEN").map((h) => describeAspect(h.aspect));
    expect(new Set(greens).size).toBe(2);
  });
});
