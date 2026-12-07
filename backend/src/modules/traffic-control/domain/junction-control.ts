import { assertModeChange } from "./operating-mode.js";
import { chooseAutomaticTarget, pickEmergencyPhase, RESCORE_INTERVAL_MS, type Demand, type TargetReason } from "./scheduler.js";
import { advance, isAtRest, pendingStep, retarget, type SignalTimeline } from "./signal-timeline.js";
import {
  compareSignals,
  findSignalConflict,
  signalsFor,
  type ObservedSignalSet,
  type SignalAspect,
  type SignalSet,
} from "./signals.js";
import { DIRECTIONS, conflictingPhase, type ControllerStatus, type OperatingMode, type Phase } from "./traffic.js";

/**
 * Junction control: mode arbitration, target selection, controller commands and one safe signal
 * step per evaluation.
 *
 * Arbitration policy
 * - EMERGENCY outranks MANUAL and AUTOMATIC. An emergency vehicle in MANUAL mode cancels the manual
 *   override (SUPERSEDED); after the emergency has cleared the junction returns to AUTOMATIC.
 * - MANUAL holds the requested phase until RETURN_TO_AUTOMATIC or until the override expires.
 * - DEGRADED (fail-safe) outranks everything: it clears to ALL_RED and holds.
 *
 * Controller policy
 * - Every desired-signal change becomes one controller command. Outside DEGRADED the timeline only
 *   advances once the controller is ONLINE, nothing is pending and actual == desired, so the
 *   physical signals always complete each stage before the next is commanded.
 * - `actual` changes only on a valid ACK. NACK, OFFLINE, timeout, a mismatching ACK or a reported
 *   conflict make the junction DEGRADED. In DEGRADED the timeline may move towards ALL_RED without
 *   confirmation (never towards GREEN).
 * - After a restart the junction is DEGRADED with a RECOVERY reason until the controller confirms
 *   ALL_RED; only then does it return to AUTOMATIC by itself. After a fault an operator must issue
 *   RETURN_TO_AUTOMATIC, which is accepted only in that same verified ALL_RED state.
 */
export interface ControlConfig {
  minGreenMs: number;
  starvationThresholdMs: number;
  manualOverrideMs: number;
  commandTimeoutMs: number;
}

export interface PendingControllerCommand {
  /** Database id; null until the command has been persisted. */
  id: string | null;
  target: SignalSet;
  timeoutAt: Date;
  /** When a response arrived that has not been processed yet (it may be waiting in the queue). */
  responseReceivedAt?: Date | null;
}

/** Minimum time a response that arrived in time may wait to be processed before the command times out. */
export const RESPONSE_PROCESSING_GRACE_MS = 30_000;

/** How long after its timeout an answered-in-time command stays protected (bounded, never forever). */
export function responseGraceMs(config: ControlConfig): number {
  return Math.max(config.commandTimeoutMs, RESPONSE_PROCESSING_GRACE_MS);
}

/**
 * A command has timed out unless a response arrived inside its window. A response that arrived in
 * time but is still waiting to be processed (queued behind other work for the junction) protects the
 * command for a bounded grace period, so a lost or failed response cannot block the junction forever.
 */
function hasTimedOut(pending: PendingControllerCommand, now: Date, config: ControlConfig): boolean {
  if (now.getTime() < pending.timeoutAt.getTime()) return false;
  const received = pending.responseReceivedAt;
  const answeredInTime = received != null && received.getTime() < pending.timeoutAt.getTime();
  return !answeredInTime || now.getTime() >= pending.timeoutAt.getTime() + responseGraceMs(config);
}

export interface ControlState {
  mode: OperatingMode;
  timeline: SignalTimeline;
  manualPhase: Phase | null;
  manualExpiresAt: Date | null;
  controllerStatus: ControllerStatus;
  degradedReason: string | null;
  /** Signals confirmed by the controller; null = not verified. */
  actual: ObservedSignalSet;
  pendingCommand: PendingControllerCommand | null;
}

export const RECOVERY_REASON = "RECOVERY: verifying controller state after a restart";
export const isRecoveryReason = (reason: string | null) => reason?.startsWith("RECOVERY") ?? false;

export type ManualEndOutcome = "SUPERSEDED" | "EXPIRED" | "RETURNED";
export type ControllerResponseStatus = "ACK" | "NACK" | "OFFLINE";

export type ControlEvent =
  | { type: "MODE_CHANGED"; from: OperatingMode; to: OperatingMode; reason: string }
  | { type: "MANUAL_ENDED"; phase: Phase; outcome: ManualEndOutcome; reason: string }
  | { type: "TARGET_CHANGED"; from: Phase | null; to: Phase | null; reason: TargetReason }
  | { type: "STEP"; from: SignalAspect; to: SignalAspect; at: Date }
  | { type: "CONTROLLER_COMMAND_ISSUED"; target: SignalSet; timeoutAt: Date }
  | { type: "CONTROLLER_COMMAND_SUPERSEDED"; commandId: string | null; reason: string }
  | { type: "CONTROLLER_TIMEOUT"; commandId: string | null }
  | {
      type: "CONTROLLER_RESPONSE";
      commandId: string;
      status: ControllerResponseStatus;
      reported: SignalSet | null;
      note: string;
    }
  | { type: "ACTUAL_UPDATED"; actual: ObservedSignalSet }
  | { type: "RECOVERY_STARTED"; reason: string }
  | { type: "RECOVERY_COMPLETED" };

export interface ControlResult {
  state: ControlState;
  events: ControlEvent[];
}

export type OperatorCommand = { type: "MANUAL_GREEN_REQUEST"; phase: Phase } | { type: "RETURN_TO_AUTOMATIC" };

export type CommandRejectionCode = "JUNCTION_DEGRADED" | "EMERGENCY_ACTIVE" | "TRANSITION_IN_PROGRESS";

export type CommandDecision =
  | { accepted: true; state: ControlState; events: ControlEvent[]; note: string }
  | { accepted: false; code: CommandRejectionCode; message: string };

export type StoredCommandStatus = "PENDING" | "ACKED" | "NACKED" | "OFFLINE" | "TIMED_OUT" | "SUPERSEDED";

export interface ControllerResponse {
  commandId: string;
  status: ControllerResponseStatus;
  /** Signals the controller reports it is showing (ACK only); defaults to the command target. */
  reported: SignalSet | null;
  /** When the response arrived (not when it was processed); judged against the command timeout. */
  receivedAt: Date;
}

export type ResponseDecision =
  | { ignored: true; reason: "DUPLICATE" | "LATE"; message: string }
  | ({ ignored: false } & ControlResult);

// ─── helpers (mutate a working copy) ───────────────────────────────────────────

function changeMode(s: ControlState, to: OperatingMode, reason: string, events: ControlEvent[]): void {
  assertModeChange(s.mode, to, { controllerOnline: s.controllerStatus === "ONLINE", signalsInSync: isVerified(s) });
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

/** Enters DEGRADED (fail-safe). A fault replaces a RECOVERY reason; otherwise the first reason is kept. */
function degrade(s: ControlState, reason: string, events: ControlEvent[]): void {
  if (s.mode === "DEGRADED") {
    if (isRecoveryReason(s.degradedReason) && !isRecoveryReason(reason)) s.degradedReason = reason;
    return;
  }
  if (s.mode === "MANUAL") endManual(s, "SUPERSEDED", "junction entered fail-safe", events);
  changeMode(s, "DEGRADED", reason, events);
  s.degradedReason = reason;
}

function sameSignals(a: SignalSet, b: SignalSet): boolean {
  return DIRECTIONS.every((d) => a[d] === b[d]);
}

/** The controller is reachable, nothing is pending and every actual signal equals the desired one. */
function isInSync(s: ControlState): boolean {
  return (
    s.controllerStatus === "ONLINE" &&
    s.pendingCommand === null &&
    compareSignals(signalsFor(s.timeline.aspect), s.actual).status === "IN_SYNC"
  );
}

/** Verified fail-safe state: in sync, at rest, ALL_RED. Required to leave DEGRADED. */
function isVerified(s: ControlState): boolean {
  return isInSync(s) && s.timeline.aspect.stage === "ALL_RED" && isAtRest(s.timeline);
}

// ─── evaluation ────────────────────────────────────────────────────────────────

/**
 * Handles a command timeout, re-arbitrates mode and target, applies at most one due signal step
 * and issues the controller command for the resulting desired signals.
 */
export function controlStep(state: ControlState, demand: Demand, now: Date, config: ControlConfig): ControlResult {
  const s: ControlState = { ...state };
  const events: ControlEvent[] = [];

  if (s.pendingCommand && hasTimedOut(s.pendingCommand, now, config)) {
    events.push({ type: "CONTROLLER_TIMEOUT", commandId: s.pendingCommand.id });
    s.pendingCommand = null;
    s.controllerStatus = "UNKNOWN";
    degrade(s, `CONTROLLER_TIMEOUT: command not acknowledged within ${config.commandTimeoutMs / 1000} s`, events);
  }

  if (s.mode === "DEGRADED" && isRecoveryReason(s.degradedReason) && isVerified(s)) {
    changeMode(s, "AUTOMATIC", "controller confirmed ALL_RED after restart", events);
    s.degradedReason = null;
    events.push({ type: "RECOVERY_COMPLETED" });
  }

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

  // Outside DEGRADED, only advance once the controller has confirmed the current stage.
  if (s.mode === "DEGRADED" || isInSync(s)) {
    const r = advance(s.timeline, now);
    if (r.step) {
      s.timeline = r.timeline;
      events.push({ type: "STEP", ...r.step });
    }
  }

  issueCommandIfNeeded(s, now, config, events);
  return { state: s, events };
}

function issueCommandIfNeeded(s: ControlState, now: Date, config: ControlConfig, events: ControlEvent[]): void {
  const desired = signalsFor(s.timeline.aspect);
  if (s.pendingCommand) {
    if (sameSignals(s.pendingCommand.target, desired)) return;
    events.push({
      type: "CONTROLLER_COMMAND_SUPERSEDED",
      commandId: s.pendingCommand.id,
      reason: "desired signals changed before acknowledgement",
    });
    s.pendingCommand = null;
  }
  // A controller that is not ONLINE is probed with the current desired signals even if the last
  // confirmed state matches them: an unanswered controller can never be verified otherwise.
  if (compareSignals(desired, s.actual).status === "IN_SYNC" && s.controllerStatus === "ONLINE") return;
  const timeoutAt = new Date(now.getTime() + config.commandTimeoutMs);
  s.pendingCommand = { id: null, target: desired, timeoutAt };
  events.push({ type: "CONTROLLER_COMMAND_ISSUED", target: desired, timeoutAt });
}

/**
 * Applies a controller response. Only the currently pending command can change state; anything
 * else is a duplicate or late response and is ignored (it never changes `actual`).
 */
export function applyControllerResponse(
  state: ControlState,
  response: ControllerResponse,
  storedStatus: StoredCommandStatus,
  demand: Demand,
  now: Date,
  config: ControlConfig,
): ResponseDecision {
  if (storedStatus !== "PENDING" || state.pendingCommand?.id !== response.commandId) {
    // Still "PENDING" when read but no longer current means it was superseded meanwhile: late.
    const late = storedStatus === "TIMED_OUT" || storedStatus === "SUPERSEDED" || storedStatus === "PENDING";
    return {
      ignored: true,
      reason: late ? "LATE" : "DUPLICATE",
      message: late
        ? `Response for command ${response.commandId} arrived after it was ${storedStatus === "PENDING" ? "SUPERSEDED" : storedStatus}; ignored`
        : `Command ${response.commandId} was already answered (${storedStatus}); ignored`,
    };
  }
  // The first recorded arrival counts (the response may have waited in the queue since then).
  const receivedAt = state.pendingCommand.responseReceivedAt ?? response.receivedAt;
  if (receivedAt.getTime() >= state.pendingCommand.timeoutAt.getTime()) {
    // Outside its window the command counts as timed out; the next evaluation records the timeout.
    return {
      ignored: true,
      reason: "LATE",
      message: `Response for command ${response.commandId} arrived after its timeout (${state.pendingCommand.timeoutAt.toISOString()}); ignored`,
    };
  }

  const s: ControlState = { ...state };
  const events: ControlEvent[] = [];
  const target = s.pendingCommand!.target;
  s.pendingCommand = null;

  if (response.status === "NACK") {
    s.controllerStatus = "ONLINE";
    events.push({ type: "CONTROLLER_RESPONSE", commandId: response.commandId, status: "NACK", reported: null, note: "rejected by controller" });
    degrade(s, "CONTROLLER_NACK: controller rejected a signal command", events);
  } else if (response.status === "OFFLINE") {
    s.controllerStatus = "OFFLINE";
    events.push({ type: "CONTROLLER_RESPONSE", commandId: response.commandId, status: "OFFLINE", reported: null, note: "controller offline" });
    degrade(s, "CONTROLLER_OFFLINE: controller reported offline", events);
  } else {
    s.controllerStatus = "ONLINE";
    const reported = response.reported ?? target;
    const conflict = findSignalConflict(reported);
    if (conflict) {
      // Never store a conflicting state as actual: mark everything unverified and fail safe.
      s.actual = { NORTH: null, SOUTH: null, EAST: null, WEST: null };
      events.push({ type: "CONTROLLER_RESPONSE", commandId: response.commandId, status: "ACK", reported, note: `reported conflicting signals: ${conflict}` });
      events.push({ type: "ACTUAL_UPDATED", actual: s.actual });
      degrade(s, "CONTROLLER_CONFLICT: controller reported conflicting signals", events);
    } else {
      s.actual = { ...reported };
      const mismatch = !sameSignals(reported, target);
      events.push({
        type: "CONTROLLER_RESPONSE",
        commandId: response.commandId,
        status: "ACK",
        reported,
        note: mismatch ? "reported signals differ from the command" : "executed",
      });
      events.push({ type: "ACTUAL_UPDATED", actual: s.actual });
      if (mismatch) {
        degrade(s, "STATE_MISMATCH: controller reports signals that differ from the command", events);
      } else if (sameSignals(target, signalsFor(s.timeline.aspect)) && now.getTime() > s.timeline.since.getTime()) {
        // Clearance intervals count from confirmed execution, so a delayed ACK never shortens them.
        s.timeline = { ...s.timeline, since: now };
      }
    }
  }

  const next = controlStep(s, demand, now, config);
  return { ignored: false, state: next.state, events: [...events, ...next.events] };
}

/**
 * Restart recovery: forget pending commands, distrust the last known actual state and fail safe
 * until the controller confirms ALL_RED. A fault reason that was active before the restart is kept.
 */
export function startRecovery(state: ControlState, demand: Demand, now: Date, config: ControlConfig): ControlResult {
  const s: ControlState = { ...state };
  const events: ControlEvent[] = [];
  if (s.pendingCommand) {
    events.push({ type: "CONTROLLER_COMMAND_SUPERSEDED", commandId: s.pendingCommand.id, reason: "process restarted" });
    s.pendingCommand = null;
  }
  s.actual = { NORTH: null, SOUTH: null, EAST: null, WEST: null };
  events.push({ type: "ACTUAL_UPDATED", actual: s.actual });
  s.controllerStatus = "UNKNOWN";
  events.push({ type: "RECOVERY_STARTED", reason: s.degradedReason ?? RECOVERY_REASON });
  degrade(s, RECOVERY_REASON, events);
  const next = controlStep(s, demand, now, config);
  return { state: next.state, events: [...events, ...next.events] };
}

/** Applies an operator intent. Clients never set signal colors; accepted intents become targets. */
export function applyOperatorCommand(
  state: ControlState,
  command: OperatorCommand,
  now: Date,
  config: ControlConfig,
): CommandDecision {
  if (state.mode === "DEGRADED") {
    if (command.type === "RETURN_TO_AUTOMATIC" && isVerified(state)) {
      const s: ControlState = { ...state };
      const events: ControlEvent[] = [];
      changeMode(s, "AUTOMATIC", "operator confirmed recovery from fail-safe", events);
      s.degradedReason = null;
      return { accepted: true, state: s, events, note: "Left DEGRADED: controller online and ALL_RED confirmed" };
    }
    const why =
      command.type === "RETURN_TO_AUTOMATIC"
        ? describeUnverified(state)
        : "manual GREEN is not available in fail-safe; return to AUTOMATIC first";
    return { accepted: false, code: "JUNCTION_DEGRADED", message: `Junction is DEGRADED (${state.degradedReason}): ${why}` };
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

function describeUnverified(s: ControlState): string {
  if (s.controllerStatus !== "ONLINE") return `controller is ${s.controllerStatus}; wait for it to acknowledge`;
  if (s.pendingCommand) return "a controller command is still pending";
  if (s.timeline.aspect.stage !== "ALL_RED" || !isAtRest(s.timeline)) return "still clearing to ALL_RED";
  return "actual signals are not yet confirmed as ALL_RED";
}

/** When the junction next needs evaluating without new input, or null if it can wait for input. */
export function nextEvaluationAt(state: ControlState, demand: Demand, now: Date, config: ControlConfig): Date | null {
  const times: number[] = [];
  if (state.pendingCommand) {
    const { timeoutAt, responseReceivedAt } = state.pendingCommand;
    const answeredInTime = responseReceivedAt != null && responseReceivedAt.getTime() < timeoutAt.getTime();
    // An answered command only needs checking again if its response is never processed.
    times.push(timeoutAt.getTime() + (answeredInTime ? responseGraceMs(config) : 0));
  }
  if (state.mode === "MANUAL" && state.manualExpiresAt) times.push(state.manualExpiresAt.getTime());

  // Steps wait for the controller outside DEGRADED; its ACK triggers the next evaluation.
  const canAdvance = state.mode === "DEGRADED" || isInSync(state);
  const step = pendingStep(state.timeline);
  if (step && canAdvance) times.push(step.dueAt.getTime());

  const { timeline } = state;
  if (state.mode === "AUTOMATIC" && isAtRest(timeline) && timeline.aspect.stage === "GREEN") {
    if (demand[conflictingPhase(timeline.aspect.phase)].vehicles > 0) {
      const minGreenEnds = timeline.since.getTime() + config.minGreenMs;
      times.push(minGreenEnds > now.getTime() ? minGreenEnds : now.getTime() + RESCORE_INTERVAL_MS);
    }
  }
  return times.length > 0 ? new Date(Math.min(...times)) : null;
}
