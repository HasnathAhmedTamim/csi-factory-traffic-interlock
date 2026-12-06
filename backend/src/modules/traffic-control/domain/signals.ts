import { SafetyViolationError } from "./errors.js";
import { DIRECTIONS, PHASE_DIRECTIONS, phaseOf, type Direction, type Phase, type SignalColor } from "./traffic.js";

/**
 * The whole junction's signal aspect. Individual direction colors are derived from it,
 * so a conflicting combination cannot be represented as an aspect.
 */
export type SignalAspect = { stage: "ALL_RED" } | { stage: "GREEN" | "YELLOW"; phase: Phase };

/** Colors commanded for (desired) every direction. */
export type SignalSet = Record<Direction, SignalColor>;

/** Colors confirmed by the controller (actual); null means not verified. */
export type ObservedSignalSet = Record<Direction, SignalColor | null>;

export const ALL_RED_ASPECT: SignalAspect = { stage: "ALL_RED" };

export function signalsFor(aspect: SignalAspect): SignalSet {
  const signals: SignalSet = { NORTH: "RED", SOUTH: "RED", EAST: "RED", WEST: "RED" };
  if (aspect.stage !== "ALL_RED") {
    for (const direction of PHASE_DIRECTIONS[aspect.phase]) {
      signals[direction] = aspect.stage;
    }
  }
  return signals;
}

export function describeAspect(aspect: SignalAspect): string {
  return aspect.stage === "ALL_RED" ? "ALL_RED" : `${aspect.stage}(${aspect.phase})`;
}

export function sameAspect(a: SignalAspect, b: SignalAspect): boolean {
  if (a.stage === "ALL_RED" || b.stage === "ALL_RED") return a.stage === b.stage;
  return a.stage === b.stage && a.phase === b.phase;
}

/**
 * Returns a description of the conflict if both phases show a non-RED signal, otherwise null.
 * Unverified (null) colors are ignored: they are reported by {@link compareSignals} instead.
 */
export function findSignalConflict(signals: ObservedSignalSet): string | null {
  const activePhases = new Set<Phase>();
  for (const direction of DIRECTIONS) {
    const color = signals[direction];
    if (color !== null && color !== "RED") activePhases.add(phaseOf(direction));
  }
  if (activePhases.size > 1) {
    const shown = DIRECTIONS.map((d) => `${d}=${signals[d] ?? "?"}`).join(", ");
    return `NORTH_SOUTH and EAST_WEST are both non-RED (${shown})`;
  }
  return null;
}

export function assertNoConflictingSignals(signals: ObservedSignalSet, label = "signals"): void {
  const conflict = findSignalConflict(signals);
  if (conflict) {
    throw new SafetyViolationError("SIGNAL_CONFLICT", `Conflicting ${label}: ${conflict}`);
  }
}

export type SignalComparison =
  | { status: "IN_SYNC" }
  | { status: "UNVERIFIED"; unverified: Direction[] }
  | { status: "DIVERGED"; diverged: Direction[] };

/**
 * Compares desired (commanded) with actual (controller-confirmed) signals.
 * A divergence takes precedence over unverified directions because it is a confirmed fault.
 */
export function compareSignals(desired: SignalSet, actual: ObservedSignalSet): SignalComparison {
  const diverged = DIRECTIONS.filter((d) => actual[d] !== null && actual[d] !== desired[d]);
  if (diverged.length > 0) return { status: "DIVERGED", diverged };
  const unverified = DIRECTIONS.filter((d) => actual[d] === null);
  if (unverified.length > 0) return { status: "UNVERIFIED", unverified };
  return { status: "IN_SYNC" };
}
