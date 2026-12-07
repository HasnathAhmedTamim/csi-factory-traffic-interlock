import { describe, expect, it } from "vitest";
import {
  applyControllerResponse,
  applyOperatorCommand,
  controlStep,
  nextEvaluationAt,
  RECOVERY_REASON,
  startRecovery,
  type ControlConfig,
  type ControlEvent,
  type ControlState,
} from "./junction-control.js";
import { buildDemand, type Demand, type DemandRow } from "./scheduler.js";
import { validateAspectChange, type SignalTimeline } from "./signal-timeline.js";
import {
  describeAspect,
  findSignalConflict,
  signalsFor,
  type ObservedSignalSet,
  type SignalAspect,
  type SignalSet,
} from "./signals.js";
import { ALL_RED_DURATION_MS, YELLOW_DURATION_MS, type Phase } from "./traffic.js";

const T0 = new Date("2026-01-01T08:00:00.000Z");
const at = (s: number) => new Date(T0.getTime() + s * 1000);
const config: ControlConfig = {
  minGreenMs: 10_000,
  starvationThresholdMs: 60_000,
  manualOverrideMs: 120_000,
  commandTimeoutMs: 5_000,
};
const noDemand = buildDemand([]);
const UNVERIFIED: ObservedSignalSet = { NORTH: null, SOUTH: null, EAST: null, WEST: null };

const row = (direction: DemandRow["direction"], vehicleType: DemandRow["vehicleType"], arrivedSec = 0): DemandRow => ({
  direction,
  vehicleType,
  count: 1,
  oldestArrivedAt: at(arrivedSec),
});

/** A verified state: controller ONLINE, nothing pending, actual == desired (unless overridden). */
function state(overrides: Partial<ControlState> = {}): ControlState {
  const timeline: SignalTimeline = overrides.timeline ?? {
    aspect: { stage: "GREEN", phase: "NORTH_SOUTH" },
    since: T0,
    target: "NORTH_SOUTH",
  };
  return {
    mode: "AUTOMATIC",
    manualPhase: null,
    manualExpiresAt: null,
    controllerStatus: "ONLINE",
    degradedReason: null,
    pendingCommand: null,
    ...overrides,
    timeline,
    actual: overrides.actual ?? signalsFor(timeline.aspect),
  };
}

let ids = 0;
/** Gives the pending command an id, as persistence would. */
function persisted(s: ControlState): ControlState {
  return s.pendingCommand && !s.pendingCommand.id ? { ...s, pendingCommand: { ...s.pendingCommand, id: `cmd-${++ids}` } } : s;
}

/** Simulates the controller answering the pending command at second `t`. */
function respond(
  s: ControlState,
  status: "ACK" | "NACK" | "OFFLINE",
  t: number,
  demand: Demand = noDemand,
  reported: SignalSet | null = null,
) {
  const p = persisted(s);
  if (!p.pendingCommand) throw new Error("nothing pending");
  const d = applyControllerResponse(
    p,
    { commandId: p.pendingCommand.id!, status, reported, receivedAt: at(t) },
    "PENDING",
    demand,
    at(t),
    config,
  );
  if (d.ignored) throw new Error(d.message);
  return d;
}

/** An instantly acknowledging controller. */
function ack(s: ControlState, demand: Demand, t: number): ControlState {
  return s.pendingCommand ? respond(s, "ACK", t, demand).state : s;
}

function stepAck(s: ControlState, demand: Demand, t: number): ControlState {
  return ack(controlStep(s, demand, at(t), config).state, demand, t);
}

const types = (events: ControlEvent[]) => events.map((e) => e.type);
const aspectOf = (s: ControlState) => describeAspect(s.timeline.aspect);

/** Runs controlStep (with an instant ACK) at each given second and returns the aspect after each. */
function run(s: ControlState, demand: Demand, seconds: number[]) {
  const seen: string[] = [];
  for (const sec of seconds) {
    s = stepAck(s, demand, sec);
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
    expect(types(due.events)).toEqual(["STEP", "CONTROLLER_COMMAND_ISSUED"]);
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
    expect(types(first.events)).toEqual(["MODE_CHANGED", "TARGET_CHANGED", "STEP", "CONTROLLER_COMMAND_ISSUED"]);
    expect(first.events[1]).toMatchObject({ to: "EAST_WEST", reason: "EMERGENCY" });
    expect(aspectOf(first.state)).toBe("YELLOW(NORTH_SOUTH)");

    const { seen } = run(ack(first.state, demand, 1), demand, [5.9, 6, 7.9, 8]);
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
    const degraded = state({ mode: "DEGRADED", degradedReason: "CONTROLLER_NACK" });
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

  it("rejects commands during EMERGENCY, and during DEGRADED until verified", () => {
    for (const mode of ["EMERGENCY", "DEGRADED"] as const) {
      for (const command of [
        { type: "MANUAL_GREEN_REQUEST", phase: "EAST_WEST" } as const,
        { type: "RETURN_TO_AUTOMATIC" } as const,
      ]) {
        const d = applyOperatorCommand(state({ mode, degradedReason: "CONTROLLER_NACK" }), command, at(1), config);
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

describe("controller commands and desired vs actual", () => {
  const demandEW = buildDemand([row("EAST", "TRUCK")]);
  const slowTimeout = { ...config, commandTimeoutMs: 60_000 };

  it("issues one command per desired change; actual changes only on ACK", () => {
    const r = controlStep(state(), demandEW, at(10), config);
    expect(r.state.pendingCommand).toMatchObject({ target: signalsFor({ stage: "YELLOW", phase: "NORTH_SOUTH" }), timeoutAt: at(15) });
    expect(r.state.actual).toEqual(signalsFor({ stage: "GREEN", phase: "NORTH_SOUTH" })); // not the desired YELLOW

    const acked = respond(r.state, "ACK", 10, demandEW);
    expect(acked.state.actual).toEqual(signalsFor({ stage: "YELLOW", phase: "NORTH_SOUTH" }));
    expect(acked.state.pendingCommand).toBeNull();
    expect(types(acked.events)).toEqual(["CONTROLLER_RESPONSE", "ACTUAL_UPDATED"]);
  });

  it("does not advance while a command is unacknowledged, and times clearance from the (delayed) ACK", () => {
    let s = controlStep(state(), demandEW, at(10), slowTimeout).state; // YELLOW commanded at 10 s
    s = controlStep(s, demandEW, at(16), slowTimeout).state; // YELLOW "due" at 15 s, but not confirmed
    expect(aspectOf(s)).toBe("YELLOW(NORTH_SOUTH)");

    const p = persisted(s);
    const d = applyControllerResponse(
      p,
      { commandId: p.pendingCommand!.id!, status: "ACK", reported: null, receivedAt: at(16) },
      "PENDING",
      demandEW,
      at(16),
      slowTimeout,
    );
    if (d.ignored) throw new Error(d.message);
    s = d.state;
    expect(s.timeline.since).toEqual(at(16)); // delayed ACK: the physical YELLOW starts now
    expect(aspectOf(controlStep(s, demandEW, at(20.9), slowTimeout).state)).toBe("YELLOW(NORTH_SOUTH)");
    expect(aspectOf(controlStep(s, demandEW, at(21), slowTimeout).state)).toBe("ALL_RED");
  });

  it("never commands GREEN before the controller has confirmed ALL_RED (fresh junction)", () => {
    const fresh = state({
      timeline: { aspect: { stage: "ALL_RED" }, since: T0, target: null },
      actual: UNVERIFIED,
      controllerStatus: "UNKNOWN",
    });
    const r = controlStep(fresh, demandEW, at(30), config);
    expect(aspectOf(r.state)).toBe("ALL_RED");
    expect(r.state.pendingCommand!.target).toEqual(signalsFor({ stage: "ALL_RED" })); // synchronise first
    const acked = respond(r.state, "ACK", 31, demandEW);
    expect(aspectOf(acked.state)).toBe("ALL_RED"); // ALL_RED timed from the ACK
    expect(aspectOf(stepAck(acked.state, demandEW, 33))).toBe("GREEN(EAST_WEST)");
  });

  it("NACK → DEGRADED (fail-safe to ALL_RED), controller ONLINE", () => {
    const s = controlStep(state(), demandEW, at(10), config).state;
    const d = respond(s, "NACK", 11, demandEW);
    expect(d.state).toMatchObject({ mode: "DEGRADED", controllerStatus: "ONLINE" });
    expect(d.state.degradedReason).toMatch(/^CONTROLLER_NACK/);
    expect(d.state.timeline.target).toBeNull();
    expect(d.state.actual).toEqual(signalsFor({ stage: "GREEN", phase: "NORTH_SOUTH" })); // unchanged by a NACK
    expect(d.state.pendingCommand).not.toBeNull(); // the fail-safe command is (re)issued
  });

  it("OFFLINE → DEGRADED, controller OFFLINE", () => {
    const s = controlStep(state(), demandEW, at(10), config).state;
    const d = respond(s, "OFFLINE", 11, demandEW);
    expect(d.state).toMatchObject({ mode: "DEGRADED", controllerStatus: "OFFLINE" });
    expect(d.state.degradedReason).toMatch(/^CONTROLLER_OFFLINE/);
  });

  it("timeout → DEGRADED, controller UNKNOWN", () => {
    const s = controlStep(state(), demandEW, at(10), config).state;
    expect(controlStep(s, demandEW, at(14.999), config).state.mode).toBe("AUTOMATIC");
    const r = controlStep(s, demandEW, at(15), config);
    expect(types(r.events).slice(0, 2)).toEqual(["CONTROLLER_TIMEOUT", "MODE_CHANGED"]);
    expect(r.state).toMatchObject({ mode: "DEGRADED", controllerStatus: "UNKNOWN" });
    expect(r.state.degradedReason).toMatch(/^CONTROLLER_TIMEOUT/);
  });

  it("does not time out a command whose response arrived in time but is still queued", () => {
    const s = persisted(controlStep(state(), demandEW, at(10), config).state); // timeout at 15 s
    const queued = { ...s, pendingCommand: { ...s.pendingCommand!, responseReceivedAt: at(14) } };
    const r = controlStep(queued, demandEW, at(16), config);
    expect(r.events).toEqual([]); // no timeout: the ACK is on its way through the queue
    expect(nextEvaluationAt(r.state, demandEW, at(16), config)).toEqual(at(45)); // 15 s + 30 s grace

    // Processed later, the ACK counts from its arrival time and is applied.
    const d = applyControllerResponse(
      queued,
      { commandId: s.pendingCommand!.id!, status: "ACK", reported: null, receivedAt: at(16) },
      "PENDING",
      demandEW,
      at(16),
      config,
    );
    expect(d.ignored).toBe(false);

    // A response received in time but never processed protects the command for a bounded grace only
    // (30 s, so slow processing never loses an in-time response, but a lost one cannot block forever).
    expect(controlStep(queued, demandEW, at(44.999), config).events).toEqual([]);
    expect(types(controlStep(queued, demandEW, at(45), config).events)[0]).toBe("CONTROLLER_TIMEOUT");
    // A response that arrived after the timeout does not protect it.
    const tooLate = { ...s, pendingCommand: { ...s.pendingCommand!, responseReceivedAt: at(15) } };
    expect(types(controlStep(tooLate, demandEW, at(16), config).events)[0]).toBe("CONTROLLER_TIMEOUT");
  });

  it("after a timeout, the controller is probed again even if actual already matches desired", () => {
    // ALL_RED confirmed earlier; the controller then went silent on a re-sync command.
    const allRed: SignalTimeline = { aspect: { stage: "ALL_RED" }, since: T0, target: null };
    const silent = state({
      mode: "DEGRADED",
      degradedReason: "CONTROLLER_TIMEOUT: earlier",
      timeline: allRed,
      pendingCommand: { id: "c-silent", target: signalsFor({ stage: "ALL_RED" }), timeoutAt: at(5) },
    });
    const r = controlStep(silent, noDemand, at(5), config);
    expect(types(r.events)).toEqual(["CONTROLLER_TIMEOUT", "CONTROLLER_COMMAND_ISSUED"]);
    expect(r.state.controllerStatus).toBe("UNKNOWN");
    expect(r.state.pendingCommand!.timeoutAt).toEqual(at(10));

    // Once the controller answers, the junction is verifiable and the operator can return to AUTOMATIC.
    const answered = ack(r.state, noDemand, 6);
    expect(answered.controllerStatus).toBe("ONLINE");
    expect(applyOperatorCommand(answered, { type: "RETURN_TO_AUTOMATIC" }, at(6), config)).toMatchObject({ accepted: true });
  });

  it("does not probe an ONLINE controller whose actual signals already match", () => {
    const r = controlStep(state(), noDemand, at(5), config);
    expect(r.state.pendingCommand).toBeNull();
    expect(r.events).toEqual([]);
  });

  it("an ACK reporting other signals than commanded → actual = reported, DEGRADED", () => {
    const s = controlStep(state(), demandEW, at(10), config).state;
    const reported = signalsFor({ stage: "GREEN", phase: "NORTH_SOUTH" }); // still GREEN
    const d = respond(s, "ACK", 11, demandEW, reported);
    expect(d.state.actual).toEqual(reported);
    expect(d.state.mode).toBe("DEGRADED");
    expect(d.state.degradedReason).toMatch(/^STATE_MISMATCH/);
  });

  it("a reported conflict is never stored as actual: everything becomes unverified", () => {
    const s = controlStep(state(), demandEW, at(10), config).state;
    const d = respond(s, "ACK", 11, demandEW, { NORTH: "GREEN", SOUTH: "GREEN", EAST: "GREEN", WEST: "RED" });
    expect(d.state.actual).toEqual(UNVERIFIED);
    expect(d.state.degradedReason).toMatch(/^CONTROLLER_CONFLICT/);
  });

  it("ignores duplicate and late responses without touching state", () => {
    const s = persisted(controlStep(state(), demandEW, at(10), config).state);
    const id = s.pendingCommand!.id!;
    const response = (commandId: string, receivedSec = 11) => ({
      commandId,
      status: "ACK" as const,
      reported: null,
      receivedAt: at(receivedSec),
    });
    expect(applyControllerResponse(s, response(id), "ACKED", demandEW, at(11), config)).toMatchObject({
      ignored: true,
      reason: "DUPLICATE",
    });
    expect(applyControllerResponse(s, response(id), "TIMED_OUT", demandEW, at(11), config)).toMatchObject({
      ignored: true,
      reason: "LATE",
    });
    expect(applyControllerResponse(s, response("other"), "PENDING", demandEW, at(11), config)).toMatchObject({
      ignored: true,
      reason: "LATE",
    });
  });

  it("judges a response by when it arrived: after the timeout it is late, before it is valid", () => {
    const s = persisted(controlStep(state(), demandEW, at(10), config).state); // timeout at 15 s
    const id = s.pendingCommand!.id!;
    const late = applyControllerResponse(
      s,
      { commandId: id, status: "ACK", reported: null, receivedAt: at(15) },
      "PENDING",
      demandEW,
      at(15),
      config,
    );
    expect(late).toMatchObject({ ignored: true, reason: "LATE" });

    // Arrived at 14.9 s but processed at 20 s (busy queue): still valid.
    const inTime = applyControllerResponse(
      s,
      { commandId: id, status: "ACK", reported: null, receivedAt: at(14.9) },
      "PENDING",
      demandEW,
      at(20),
      config,
    );
    expect(inTime.ignored).toBe(false);
  });

  it("after a fault, RETURN_TO_AUTOMATIC is accepted only once ALL_RED is confirmed", () => {
    let s = respond(controlStep(state(), demandEW, at(10), config).state, "NACK", 10, demandEW).state;
    expect(applyOperatorCommand(s, { type: "RETURN_TO_AUTOMATIC" }, at(10), config)).toMatchObject({
      accepted: false,
      code: "JUNCTION_DEGRADED",
    });
    s = ack(s, demandEW, 10); // controller back: YELLOW confirmed
    s = stepAck(s, demandEW, 15); // ALL_RED confirmed
    expect(aspectOf(s)).toBe("ALL_RED");
    expect(s.mode).toBe("DEGRADED"); // a fault does not clear itself
    const d = applyOperatorCommand(s, { type: "RETURN_TO_AUTOMATIC" }, at(16), config);
    expect(d).toMatchObject({ accepted: true });
    expect(d.accepted && d.state).toMatchObject({ mode: "AUTOMATIC", degradedReason: null });
  });
});

describe("restart recovery", () => {
  it("never resumes GREEN: clears to ALL_RED, waits for confirmation, then returns to AUTOMATIC", () => {
    const demand = buildDemand([row("EAST", "TRUCK"), row("NORTH", "TRUCK")]);
    const crashed = state({
      timeline: { aspect: { stage: "GREEN", phase: "EAST_WEST" }, since: T0, target: "EAST_WEST" },
      pendingCommand: { id: "old", target: signalsFor({ stage: "GREEN", phase: "EAST_WEST" }), timeoutAt: at(5) },
      actual: signalsFor({ stage: "ALL_RED" }),
    });
    const r = startRecovery(crashed, demand, at(100), config);
    expect(types(r.events).slice(0, 3)).toEqual(["CONTROLLER_COMMAND_SUPERSEDED", "ACTUAL_UPDATED", "RECOVERY_STARTED"]);
    expect(r.state).toMatchObject({ mode: "DEGRADED", degradedReason: RECOVERY_REASON, controllerStatus: "UNKNOWN" });
    expect(r.state.timeline.target).toBeNull();
    expect(aspectOf(r.state)).toBe("YELLOW(EAST_WEST)");

    const commanded: SignalSet[] = [r.state.pendingCommand!.target];
    let s = ack(r.state, demand, 100);
    for (const t of [104, 105, 106]) {
      s = controlStep(s, demand, at(t), config).state;
      if (s.pendingCommand) commanded.push(s.pendingCommand.target);
      s = ack(s, demand, t);
      if (s.mode !== "DEGRADED") break;
    }
    expect(s.mode).toBe("AUTOMATIC");
    expect(s.degradedReason).toBeNull();
    // Nothing but YELLOW/RED was commanded during recovery.
    expect(commanded.every((target) => Object.values(target).every((c) => c !== "GREEN"))).toBe(true);
  });

  it("keeps a fault reason that was active before the restart (operator must confirm)", () => {
    const faulted = state({
      mode: "DEGRADED",
      degradedReason: "CONTROLLER_OFFLINE: controller reported offline",
      timeline: { aspect: { stage: "ALL_RED" }, since: T0, target: null },
    });
    let s = startRecovery(faulted, noDemand, at(10), config).state;
    s = stepAck(s, noDemand, 10);
    expect(s.mode).toBe("DEGRADED");
    expect(s.degradedReason).toMatch(/^CONTROLLER_OFFLINE/);
  });
});

describe("nextEvaluationAt", () => {
  it("is the next clearance step while in transition", () => {
    const s = state({ timeline: { aspect: { stage: "YELLOW", phase: "NORTH_SOUTH" }, since: at(3), target: "EAST_WEST" } });
    expect(nextEvaluationAt(s, noDemand, at(4), config)).toEqual(at(8));
  });

  it("is the command timeout while waiting for the controller", () => {
    const s = controlStep(state(), buildDemand([row("EAST", "TRUCK")]), at(10), config).state;
    expect(nextEvaluationAt(s, noDemand, at(10), config)).toEqual(at(15));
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

function rng(seed: number) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let r = Math.imul(a ^ (a >>> 15), 1 | a);
    r = (r + Math.imul(r ^ (r >>> 7), 61 | r)) ^ r;
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

const directions = ["NORTH", "SOUTH", "EAST", "WEST"] as const;
const vehicleTypes = ["EMERGENCY", "TRUCK", "FORKLIFT", "EMPLOYEE_VEHICLE"] as const;

describe("randomized simulation: arbitration never breaks safety and emergencies are served", () => {
  it.each([7, 99, 2026])("seed %i (instantly acknowledging controller)", (seed) => {
    const random = rng(seed);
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
      const before = s.timeline.aspect;
      s = stepAck(s, demand, now / 1000);
      if (describeAspect(before) !== describeAspect(s.timeline.aspect)) history.push({ aspect: s.timeline.aspect, t: now });

      expect(findSignalConflict(signalsFor(s.timeline.aspect))).toBeNull();
      expect(findSignalConflict(s.actual)).toBeNull();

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

  it.each([3, 17, 404])("seed %i (faulty controller: NACK, OFFLINE, delays, silence, mismatches)", (seed) => {
    const random = rng(seed);
    const rows: DemandRow[] = [];
    let s = state({
      timeline: { aspect: { stage: "ALL_RED" }, since: T0, target: null },
      actual: UNVERIFIED,
      controllerStatus: "UNKNOWN",
    });
    let now = 0;
    let degradedSeen = false;

    for (let i = 0; i < 4_000; i++) {
      now += Math.floor(random() * 2_000);
      const t = now / 1000;
      const roll = random();
      if (roll < 0.1 && rows.length < 10) rows.push(row(directions[Math.floor(random() * 4)]!, vehicleTypes[Math.floor(random() * 4)]!, t));
      else if (roll < 0.2 && rows.length > 0) rows.splice(Math.floor(random() * rows.length), 1);
      else if (roll < 0.25) {
        const d = applyOperatorCommand(s, { type: "RETURN_TO_AUTOMATIC" }, at(t), config);
        if (d.accepted) s = d.state;
      }
      const demand = buildDemand(rows);

      const beforeStep = s;
      s = controlStep(s, demand, at(t), config).state;

      // A GREEN is only ever commanded from a confirmed ALL_RED, outside DEGRADED.
      if (s.timeline.aspect.stage === "GREEN" && beforeStep.timeline.aspect.stage !== "GREEN") {
        expect(beforeStep.mode).not.toBe("DEGRADED");
        expect(beforeStep.controllerStatus).toBe("ONLINE");
        expect(beforeStep.pendingCommand).toBeNull();
        expect(beforeStep.actual).toEqual(signalsFor({ stage: "ALL_RED" }));
      }
      // controlStep never changes the confirmed actual signals.
      expect(s.actual).toEqual(beforeStep.actual);

      if (s.pendingCommand) {
        const r = random();
        const status = r < 0.75 ? "ACK" : r < 0.82 ? "NACK" : r < 0.87 ? "OFFLINE" : null; // null: silence
        if (status) {
          const mismatch = status === "ACK" && random() < 0.05;
          const reported = mismatch ? signalsFor({ stage: "ALL_RED" }) : null;
          const p = persisted(s);
          const when = at(t + random() * 3);
          const d = applyControllerResponse(
            p,
            { commandId: p.pendingCommand!.id!, status, reported, receivedAt: when },
            "PENDING",
            demand,
            when,
            config,
          );
          if (d.ignored) expect(d.reason).toBe("LATE"); // arrived after its timeout
          else s = d.state;
        }
      }

      degradedSeen ||= s.mode === "DEGRADED";
      expect(findSignalConflict(signalsFor(s.timeline.aspect))).toBeNull();
      expect(findSignalConflict(s.actual)).toBeNull();
      if (s.mode === "DEGRADED") expect(s.timeline.target).toBeNull();
    }
    expect(degradedSeen).toBe(true);
  });
});
