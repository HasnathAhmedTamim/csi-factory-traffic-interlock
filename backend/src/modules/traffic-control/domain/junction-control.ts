import { assertModeChange } from "./operating-mode.js";
import { chooseAutomaticTarget, pickEmergencyPhase, RESCORE_INTERVAL_MS, type Demand, type TargetReason } from "./scheduler.js";
import { advance, isAtRest, pendingStep, retarget, type SignalTimeline } from "./signal-timeline.js";
import type { SignalAspect } from "./signals.js";
import { conflictingPhase, type OperatingMode, type Phase } from "./traffic.js";

/**
 * Junction control: mode arbitration, target selection and one safe signal step per evaluation.
 *
 * Arbitration policy
 * - EMERGENCY outranks everything except DEGRADED. An emergency vehicle in MANUAL mode cancels the
 *   manual override (SUPERSEDED); after the emergency has cleared the junction returns to AUTOMATIC.
 * - MANUAL holds the requested phase until RETURN_TO_AUTOMATIC or until the override expires.
 * - DEGRADED (fail-safe) clears to ALL_RED and holds.
 * Every target change goes through the signal timeline, so YELLOW and ALL_RED are never skipped.
 */
export interface ControlConfig {
  minGreenMs: number;
  starvationThresholdMs: number;
  manualOverrideMs: number;
}

export interface ControlState {
  mode: OperatingMode;
  timeline: SignalTimeline;
  manualPhase: Phase | null;
  manualExpiresAt: Date | null;
}

export type ManualEndOutcome = "SUPERSEDED" | "EXPIRED" | "RETURNED";

export type ControlEvent =
  | { type: "MODE_CHANGED"; from: OperatingMode; to: OperatingMode; reason: string }
  | { type: "MANUAL_ENDED"; phase: Phase; outcome: ManualEndOutcome; reason: string }
  | { type: "TARGET_CHANGED"; from: Phase | null; to: Phase | null; reason: TargetReason }
  | { type: "STEP"; from: SignalAspect; to: SignalAspect; at: Date };

export interface ControlResult {
  state: ControlState;
  events: ControlEvent[];
}

export type OperatorCommand = { type: "MANUAL_GREEN_REQUEST"; phase: Phase } | { type: "RETURN_TO_AUTOMATIC" };

export type CommandRejectionCode = "JUNCTION_DEGRADED" | "EMERGENCY_ACTIVE" | "TRANSITION_IN_PROGRESS";

export type CommandDecision =
  | { accepted: true; state: ControlState; events: ControlEvent[]; note: string }
  | { accepted: false; code: CommandRejectionCode; message: string };

// ─── helpers (mutate a working copy) ───────────────────────────────────────────

function changeMode(s: ControlState, to: OperatingMode, reason: string, events: ControlEvent[]): void {
  assertModeChange(s.mode, to);
  events.push({ type: "MODE_CHANGED", from: s.mode, to, reason });
  s.mode = to;
}

function endManual(s: ControlState, outcome: ManualEndOutcome, reason: string, events: ControlEvent[]): void {
  if (s.manualPhase) events.push({ type: "MANUAL_ENDED", phase: s.manualPhase, outcome, reason });
  s.manualPhase = null;
  s.manualExpiresAt = null;
}

function setTarget(s: ControlState, target: Phase | null, reason: TargetReason, events: ControlEvent[]): void {
  if (s.timeline.target === target) return;
  events.push({ type: "TARGET_CHANGED", from: s.timeline.target, to: target, reason });
  s.timeline = retarget(s.timeline, target, s.mode);
}

// ─── evaluation ────────────────────────────────────────────────────────────────

/** Re-arbitrates mode and target from the current demand, then applies at most one due signal step. */
export function controlStep(state: ControlState, demand: Demand, now: Date, config: ControlConfig): ControlResult {
  const s: ControlState = { ...state };
  const events: ControlEvent[] = [];

  if (s.mode === "DEGRADED") {
    setTarget(s, null, "FAIL_SAFE", events);
  } else {
    const emergency = pickEmergencyPhase(demand);
    if (emergency) {
      if (s.mode !== "EMERGENCY") {
        if (s.mode === "MANUAL") endManual(s, "SUPERSEDED", "emergency vehicle has priority over manual control", events);
        changeMode(s, "EMERGENCY", "emergency vehicle waiting", events);
      }
      setTarget(s, emergency, "EMERGENCY", events);
    } else {
      if (s.mode === "EMERGENCY") changeMode(s, "AUTOMATIC", "no emergency vehicle waiting", events);
      if (s.mode === "MANUAL" && s.manualExpiresAt && now.getTime() >= s.manualExpiresAt.getTime()) {
        endManual(s, "EXPIRED", "manual override expired", events);
        changeMode(s, "AUTOMATIC", "manual override expired", events);
      }
      if (s.mode === "MANUAL" && s.manualPhase) setTarget(s, s.manualPhase, "MANUAL", events);
      if (s.mode === "AUTOMATIC") {
        const decision = chooseAutomaticTarget(s.timeline, demand, now, config);
        setTarget(s, decision.target, decision.reason, events);
      }
    }
  }

  const r = advance(s.timeline, now);
  if (r.step) {
    s.timeline = r.timeline;
    events.push({ type: "STEP", ...r.step });
  }
  return { state: s, events };
}

/** Applies an operator intent. Clients never set signal colors; accepted intents become targets. */
export function applyOperatorCommand(
  state: ControlState,
  command: OperatorCommand,
  now: Date,
  config: ControlConfig,
): CommandDecision {
  if (state.mode === "DEGRADED") {
    return { accepted: false, code: "JUNCTION_DEGRADED", message: "Junction is DEGRADED (fail-safe); operator commands are not accepted" };
  }
  if (state.mode === "EMERGENCY") {
    return {
      accepted: false,
      code: "EMERGENCY_ACTIVE",
      message: "An emergency vehicle has priority; operator commands are rejected until it has cleared",
    };
  }

  const s: ControlState = { ...state };
  const events: ControlEvent[] = [];

  if (command.type === "RETURN_TO_AUTOMATIC") {
    if (s.mode === "AUTOMATIC") return { accepted: true, state: s, events, note: "Junction is already in AUTOMATIC mode" };
    endManual(s, "RETURNED", "operator returned the junction to automatic control", events);
    changeMode(s, "AUTOMATIC", "operator returned the junction to automatic control", events);
    return { accepted: true, state: s, events, note: "Returned to AUTOMATIC" };
  }

  const { phase } = command;
  if (!isAtRest(s.timeline) && s.timeline.target !== phase) {
    return {
      accepted: false,
      code: "TRANSITION_IN_PROGRESS",
      message: `A transition to ${s.timeline.target ?? "ALL_RED"} is in progress; retry when it has completed`,
    };
  }

  if (s.mode === "MANUAL") endManual(s, "SUPERSEDED", "replaced by a newer manual request", events);
  else changeMode(s, "MANUAL", "operator manual GREEN request", events);
  s.manualPhase = phase;
  s.manualExpiresAt = new Date(now.getTime() + config.manualOverrideMs);
  setTarget(s, phase, "MANUAL", events);
  return { accepted: true, state: s, events, note: `Manual GREEN for ${phase} until ${s.manualExpiresAt.toISOString()}` };
}

/** When the junction next needs evaluating without new input, or null if it can wait for input. */
export function nextEvaluationAt(state: ControlState, demand: Demand, now: Date, config: ControlConfig): Date | null {
  const times: number[] = [];
  const step = pendingStep(state.timeline);
  if (step) times.push(step.dueAt.getTime());
  if (state.mode === "MANUAL" && state.manualExpiresAt) times.push(state.manualExpiresAt.getTime());

  const { timeline } = state;
  if (state.mode === "AUTOMATIC" && isAtRest(timeline) && timeline.aspect.stage === "GREEN") {
    if (demand[conflictingPhase(timeline.aspect.phase)].vehicles > 0) {
      const minGreenEnds = timeline.since.getTime() + config.minGreenMs;
      times.push(minGreenEnds > now.getTime() ? minGreenEnds : now.getTime() + RESCORE_INTERVAL_MS);
    }
  }
  return times.length > 0 ? new Date(Math.min(...times)) : null;
}
