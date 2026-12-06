/**
 * Core traffic vocabulary. Values mirror the persisted enums but this module has no dependency
 * on Prisma or Express.
 *
 * Phase model: NORTH+SOUTH form one phase and EAST+WEST the other. The two phases conflict,
 * so at most one of them may show a non-RED signal at any time.
 */

export const DIRECTIONS = ["NORTH", "SOUTH", "EAST", "WEST"] as const;
export type Direction = (typeof DIRECTIONS)[number];

export const PHASES = ["NORTH_SOUTH", "EAST_WEST"] as const;
export type Phase = (typeof PHASES)[number];

export const SIGNAL_COLORS = ["RED", "YELLOW", "GREEN"] as const;
export type SignalColor = (typeof SIGNAL_COLORS)[number];

export const OPERATING_MODES = ["AUTOMATIC", "MANUAL", "EMERGENCY", "DEGRADED"] as const;
export type OperatingMode = (typeof OPERATING_MODES)[number];

export const CONTROLLER_STATUSES = ["UNKNOWN", "ONLINE", "OFFLINE"] as const;
export type ControllerStatus = (typeof CONTROLLER_STATUSES)[number];

/** Vehicle types in priority order (index 0 = highest priority). */
export const VEHICLE_TYPES = ["EMERGENCY", "TRUCK", "FORKLIFT", "EMPLOYEE_VEHICLE"] as const;
export type VehicleType = (typeof VEHICLE_TYPES)[number];

/** Lower number = higher priority. */
export function vehiclePriority(type: VehicleType): number {
  return VEHICLE_TYPES.indexOf(type);
}

/** Mandatory clearance intervals. Fixed safety constants, deliberately not configurable. */
export const YELLOW_DURATION_MS = 5_000;
export const ALL_RED_DURATION_MS = 2_000;

export const PHASE_DIRECTIONS: Readonly<Record<Phase, readonly [Direction, Direction]>> = {
  NORTH_SOUTH: ["NORTH", "SOUTH"],
  EAST_WEST: ["EAST", "WEST"],
};

export function phaseOf(direction: Direction): Phase {
  return direction === "NORTH" || direction === "SOUTH" ? "NORTH_SOUTH" : "EAST_WEST";
}

export function conflictingPhase(phase: Phase): Phase {
  return phase === "NORTH_SOUTH" ? "EAST_WEST" : "NORTH_SOUTH";
}
