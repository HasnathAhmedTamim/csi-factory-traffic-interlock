import { SafetyViolationError } from "./errors.js";
import { assertTargetAllowed } from "./operating-mode.js";
import {
  ALL_RED_ASPECT,
  assertNoConflictingSignals,
  describeAspect,
  sameAspect,
  signalsFor,
  type SignalAspect,
} from "./signals.js";
import { ALL_RED_DURATION_MS, YELLOW_DURATION_MS, type OperatingMode, type Phase } from "./traffic.js";

/**
 * The signal state machine for one junction.
 *
 * Callers never write signal colors. They set a `target` (a phase to serve, or null to hold
 * ALL_RED) and the machine moves towards it one step at a time, only through:
 *
 *   GREEN(p) → YELLOW(p) → ALL_RED → GREEN(q)
 *
 * with YELLOW held at least 5 s and ALL_RED at least 2 s. `since` is when the current aspect began.
 */
export interface SignalTimeline {
  aspect: SignalAspect;
  since: Date;
  target: Phase | null;
}

export interface PendingStep {
  to: SignalAspect;
  dueAt: Date;
}

export interface AppliedStep {
  from: SignalAspect;
  to: SignalAspect;
  at: Date;
}

/** A new or recovering junction starts at ALL_RED with no target. */
export function initialTimeline(now: Date): SignalTimeline {
  return { aspect: ALL_RED_ASPECT, since: now, target: null };
}

/**
 * Validates a single aspect change. `elapsedMs` is how long `from` has been shown.
 * Throws a SafetyViolationError for any change outside the mandatory sequence.
 */
export function validateAspectChange(from: SignalAspect, to: SignalAspect, elapsedMs: number): void {
  const change = `${describeAspect(from)} → ${describeAspect(to)}`;

  if (from.stage === "GREEN" && to.stage === "YELLOW" && from.phase === to.phase) return;

  if (from.stage === "YELLOW" && to.stage === "ALL_RED") {
    if (elapsedMs < YELLOW_DURATION_MS) {
      throw new SafetyViolationError(
        "CLEARANCE_TOO_SHORT",
        `${change} after ${elapsedMs} ms; YELLOW must be held for ${YELLOW_DURATION_MS} ms`,
      );
    }
    return;
  }

  if (from.stage === "ALL_RED" && to.stage === "GREEN") {
    if (elapsedMs < ALL_RED_DURATION_MS) {
      throw new SafetyViolationError(
        "CLEARANCE_TOO_SHORT",
        `${change} after ${elapsedMs} ms; ALL_RED must be held for ${ALL_RED_DURATION_MS} ms`,
      );
    }
    return;
  }

  if (from.stage === "GREEN" && to.stage === "GREEN") {
    throw new SafetyViolationError("DIRECT_GREEN_TO_GREEN", `${change} is forbidden; GREEN must clear via YELLOW and ALL_RED`);
  }
  if (from.stage === "GREEN" && to.stage === "ALL_RED") {
    throw new SafetyViolationError("YELLOW_SKIPPED", `${change} is forbidden; GREEN must be followed by YELLOW`);
  }
  throw new SafetyViolationError("INVALID_SIGNAL_TRANSITION", `${change} is not part of the mandatory sequence`);
}

/** The next step the machine will take and when it becomes due, or null if it is at rest. */
export function pendingStep(timeline: SignalTimeline): PendingStep | null {
  const { aspect, since, target } = timeline;
  switch (aspect.stage) {
    case "GREEN":
      // Leaving GREEN starts immediately once the target is another phase or ALL_RED.
      return target === aspect.phase ? null : { to: { stage: "YELLOW", phase: aspect.phase }, dueAt: since };
    case "YELLOW":
      // YELLOW always clears to ALL_RED, even if the target changed back to this phase.
      return { to: ALL_RED_ASPECT, dueAt: new Date(since.getTime() + YELLOW_DURATION_MS) };
    case "ALL_RED":
      return target === null
        ? null
        : { to: { stage: "GREEN", phase: target }, dueAt: new Date(since.getTime() + ALL_RED_DURATION_MS) };
  }
}

/**
 * Applies the pending step if it is due at `now`. The new aspect starts at `now` (not at the
 * due time), so a late timer can only lengthen a clearance interval, never shorten it.
 */
export function advance(timeline: SignalTimeline, now: Date): { timeline: SignalTimeline; step: AppliedStep | null } {
  const next = pendingStep(timeline);
  if (!next || now.getTime() < next.dueAt.getTime()) return { timeline, step: null };

  validateAspectChange(timeline.aspect, next.to, now.getTime() - timeline.since.getTime());
  assertNoConflictingSignals(signalsFor(next.to), "desired signals");

  return {
    timeline: { aspect: next.to, since: now, target: timeline.target },
    step: { from: timeline.aspect, to: next.to, at: now },
  };
}

/** Changes the target phase. Never changes the current aspect; `advance` does that safely. */
export function retarget(timeline: SignalTimeline, target: Phase | null, mode: OperatingMode): SignalTimeline {
  assertTargetAllowed(mode, target);
  return { ...timeline, target };
}

/** True when the machine is showing its target with nothing left to do. */
export function isAtRest(timeline: SignalTimeline): boolean {
  const expected: SignalAspect =
    timeline.target === null ? ALL_RED_ASPECT : { stage: "GREEN", phase: timeline.target };
  return sameAspect(timeline.aspect, expected);
}
