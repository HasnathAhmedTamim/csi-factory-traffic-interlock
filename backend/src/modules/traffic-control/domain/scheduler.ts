import { isAtRest, type SignalTimeline } from "./signal-timeline.js";
import { PHASES, conflictingPhase, phaseOf, type Direction, type Phase, type VehicleType } from "./traffic.js";

/**
 * Deterministic phase scoring (AUTOMATIC mode).
 *
 *   score(phase) = 10 × Σ weight(type) × waiting(type) + floor(seconds the oldest vehicle has waited)
 *
 * Weights: TRUCK 3, FORKLIFT 2, EMPLOYEE_VEHICLE 1. EMERGENCY is weighted 0 because emergency
 * vehicles are handled by pre-emption, which outranks scoring.
 *
 * Decision order: emergency → starvation → score, subject to the minimum GREEN time (which only
 * an emergency may cut short; clearance intervals are never shortened).
 */
export const QUEUE_WEIGHTS: Readonly<Record<VehicleType, number>> = {
  EMERGENCY: 0,
  TRUCK: 3,
  FORKLIFT: 2,
  EMPLOYEE_VEHICLE: 1,
};
export const QUEUE_SCORE_FACTOR = 10;
/** While a GREEN is contested, scores are re-evaluated this often (waiting time keeps growing). */
export const RESCORE_INTERVAL_MS = 5_000;

export interface DemandRow {
  direction: Direction;
  vehicleType: VehicleType;
  count: number;
  oldestArrivedAt: Date | null;
}

export interface PhaseDemand {
  vehicles: number;
  weightedQueue: number;
  oldestArrivedAt: Date | null;
  emergencies: number;
  oldestEmergencyAt: Date | null;
}

export type Demand = Record<Phase, PhaseDemand>;

export interface SchedulerConfig {
  minGreenMs: number;
  starvationThresholdMs: number;
}

export type TargetReason =
  | "EMERGENCY"
  | "MANUAL"
  | "STARVATION"
  | "SCORE"
  | "MIN_GREEN"
  | "NO_COMPETING_DEMAND"
  | "NO_DEMAND"
  | "IN_TRANSITION"
  | "FAIL_SAFE";

export interface TargetDecision {
  target: Phase | null;
  reason: TargetReason;
}

function earlier(a: Date | null, b: Date | null): Date | null {
  if (!a) return b;
  if (!b) return a;
  return a.getTime() <= b.getTime() ? a : b;
}

function emptyDemand(): PhaseDemand {
  return { vehicles: 0, weightedQueue: 0, oldestArrivedAt: null, emergencies: 0, oldestEmergencyAt: null };
}

/** Aggregates per-direction, per-type queue rows into per-phase demand. */
export function buildDemand(rows: readonly DemandRow[]): Demand {
  const demand: Demand = { NORTH_SOUTH: emptyDemand(), EAST_WEST: emptyDemand() };
  for (const row of rows) {
    if (row.count <= 0) continue;
    const d = demand[phaseOf(row.direction)];
    d.vehicles += row.count;
    d.weightedQueue += QUEUE_WEIGHTS[row.vehicleType] * row.count;
    d.oldestArrivedAt = earlier(d.oldestArrivedAt, row.oldestArrivedAt);
    if (row.vehicleType === "EMERGENCY") {
      d.emergencies += row.count;
      d.oldestEmergencyAt = earlier(d.oldestEmergencyAt, row.oldestArrivedAt);
    }
  }
  return demand;
}

export function waitSeconds(demand: PhaseDemand, now: Date): number {
  if (!demand.oldestArrivedAt) return 0;
  return Math.max(0, Math.floor((now.getTime() - demand.oldestArrivedAt.getTime()) / 1000));
}

export function phaseScore(demand: PhaseDemand, now: Date): number {
  return QUEUE_SCORE_FACTOR * demand.weightedQueue + waitSeconds(demand, now);
}

export function isStarving(demand: PhaseDemand, now: Date, thresholdMs: number): boolean {
  return demand.oldestArrivedAt !== null && now.getTime() - demand.oldestArrivedAt.getTime() >= thresholdMs;
}

/** Phase whose emergency vehicle has waited longest; NORTH_SOUTH on a tie; null if none. */
export function pickEmergencyPhase(demand: Demand): Phase | null {
  const candidates = PHASES.filter((p) => demand[p].emergencies > 0);
  if (candidates.length === 0) return null;
  return candidates.reduce((best, p) =>
    demand[p].oldestEmergencyAt!.getTime() < demand[best].oldestEmergencyAt!.getTime() ? p : best,
  );
}

/** Orders phases best-first: higher score, then longer oldest wait, then PHASES order. */
function compareCandidates(demand: Demand, now: Date) {
  return (a: Phase, b: Phase): number =>
    phaseScore(demand[b], now) - phaseScore(demand[a], now) ||
    (demand[a].oldestArrivedAt?.getTime() ?? Infinity) - (demand[b].oldestArrivedAt?.getTime() ?? Infinity) ||
    PHASES.indexOf(a) - PHASES.indexOf(b);
}

/** AUTOMATIC-mode target selection (emergencies are handled before this is called). */
export function chooseAutomaticTarget(
  timeline: SignalTimeline,
  demand: Demand,
  now: Date,
  config: SchedulerConfig,
): TargetDecision {
  // Never re-plan in the middle of a clearance; only an emergency may retarget it.
  if (!isAtRest(timeline)) return { target: timeline.target, reason: "IN_TRANSITION" };

  const { aspect } = timeline;
  if (aspect.stage === "GREEN") {
    const current = aspect.phase;
    const other = conflictingPhase(current);
    if (demand[other].vehicles === 0) return { target: current, reason: "NO_COMPETING_DEMAND" };
    if (now.getTime() - timeline.since.getTime() < config.minGreenMs) return { target: current, reason: "MIN_GREEN" };
    if (isStarving(demand[other], now, config.starvationThresholdMs)) return { target: other, reason: "STARVATION" };
    // Strictly higher score required: a tie keeps the current GREEN.
    if (phaseScore(demand[other], now) > phaseScore(demand[current], now)) return { target: other, reason: "SCORE" };
    return { target: current, reason: "SCORE" };
  }

  // ALL_RED at rest: serve the best phase with demand, or keep holding.
  const candidates = PHASES.filter((p) => demand[p].vehicles > 0);
  if (candidates.length === 0) return { target: null, reason: "NO_DEMAND" };
  const starving = candidates.filter((p) => isStarving(demand[p], now, config.starvationThresholdMs));
  if (starving.length > 0) {
    // Among starving phases the longest wait wins, then PHASES order.
    const longestWait = [...starving].sort(
      (a, b) =>
        demand[a].oldestArrivedAt!.getTime() - demand[b].oldestArrivedAt!.getTime() ||
        PHASES.indexOf(a) - PHASES.indexOf(b),
    )[0]!;
    return { target: longestWait, reason: "STARVATION" };
  }
  return { target: [...candidates].sort(compareCandidates(demand, now))[0]!, reason: "SCORE" };
}
