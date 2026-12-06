import { DIRECTIONS, type Direction } from "../../traffic-control/index.js";

/** Vehicle types in priority order (index 0 = highest priority). */
export const VEHICLE_TYPES = ["EMERGENCY", "TRUCK", "FORKLIFT", "EMPLOYEE_VEHICLE"] as const;
export type VehicleType = (typeof VEHICLE_TYPES)[number];

export const TELEMETRY_EVENT_TYPES = ["VEHICLE_ARRIVED", "VEHICLE_CLEARED"] as const;
export type TelemetryEventType = (typeof TELEMETRY_EVENT_TYPES)[number];

export type TelemetryOutcome = "APPLIED" | "IGNORED_STALE" | "IGNORED_NO_EFFECT";

export interface TelemetryEvent {
  eventId: string;
  junctionId: string;
  vehicleId: string;
  vehicleType: VehicleType;
  direction: Direction;
  eventType: TelemetryEventType;
  sequenceNo: number;
  occurredAt: Date;
}

/** Latest known state of one vehicle at one junction. */
export interface VehicleState {
  vehicleId: string;
  vehicleType: VehicleType;
  direction: Direction;
  status: "WAITING" | "CLEARED";
  arrivedAt: Date;
  clearedAt: Date | null;
  lastSequenceNo: number;
}

export interface VehicleDecision {
  outcome: TelemetryOutcome;
  note: string;
  /** New vehicle state to persist, or null when nothing changes. */
  next: VehicleState | null;
}

/** Lower number = higher priority. */
export function vehiclePriority(type: VehicleType): number {
  return VEHICLE_TYPES.indexOf(type);
}

/**
 * Decides how one event changes one vehicle.
 *
 * Sequence policy: `sequence_no` is ordered per vehicle per junction. An event whose sequence_no is
 * not greater than the last one seen for that vehicle is stale and changes nothing. Because a
 * CLEARED event records its sequence_no even for an unknown vehicle, a late, older ARRIVED is
 * stale and the vehicle is never counted. Queues are derived from WAITING vehicles, so a
 * clearance without a matching arrival can never make a queue negative.
 */
export function decideVehicleUpdate(current: VehicleState | null, event: TelemetryEvent): VehicleDecision {
  const seq = event.sequenceNo;

  if (current && seq <= current.lastSequenceNo) {
    return {
      outcome: "IGNORED_STALE",
      note: `sequence_no ${seq} is not newer than ${current.lastSequenceNo} for vehicle ${event.vehicleId}`,
      next: null,
    };
  }

  if (event.eventType === "VEHICLE_ARRIVED") {
    const waiting = (): VehicleState => ({
      vehicleId: event.vehicleId,
      vehicleType: event.vehicleType,
      direction: event.direction,
      status: "WAITING",
      arrivedAt: event.occurredAt,
      clearedAt: null,
      lastSequenceNo: seq,
    });

    if (!current || current.status === "CLEARED") {
      return { outcome: "APPLIED", note: `vehicle joined the ${event.direction} queue`, next: waiting() };
    }
    if (current.direction !== event.direction) {
      return {
        outcome: "APPLIED",
        note: `vehicle moved from the ${current.direction} queue to the ${event.direction} queue`,
        next: waiting(),
      };
    }
    return {
      outcome: "IGNORED_NO_EFFECT",
      note: `vehicle is already waiting in the ${event.direction} queue`,
      next: { ...current, lastSequenceNo: seq },
    };
  }

  // VEHICLE_CLEARED
  if (current?.status === "WAITING") {
    const mismatch =
      current.direction === event.direction ? "" : ` (reported ${event.direction}, was waiting at ${current.direction})`;
    return {
      outcome: "APPLIED",
      note: `vehicle cleared the ${current.direction} queue${mismatch}`,
      next: { ...current, status: "CLEARED", clearedAt: event.occurredAt, lastSequenceNo: seq },
    };
  }
  if (!current) {
    return {
      outcome: "IGNORED_NO_EFFECT",
      note: "clearance for a vehicle that was not waiting; queue unchanged",
      next: {
        vehicleId: event.vehicleId,
        vehicleType: event.vehicleType,
        direction: event.direction,
        status: "CLEARED",
        arrivedAt: event.occurredAt,
        clearedAt: event.occurredAt,
        lastSequenceNo: seq,
      },
    };
  }
  return {
    outcome: "IGNORED_NO_EFFECT",
    note: "vehicle had already cleared; queue unchanged",
    next: { ...current, lastSequenceNo: seq },
  };
}

export interface ApproachQueue {
  total: number;
  byType: Record<VehicleType, number>;
  /** Arrival time of the longest-waiting vehicle, or null if the queue is empty. */
  oldestArrivedAt: Date | null;
}

export type QueueSnapshot = Record<Direction, ApproachQueue>;

export function emptyQueueSnapshot(): QueueSnapshot {
  const empty = (): ApproachQueue => ({
    total: 0,
    byType: { EMERGENCY: 0, TRUCK: 0, FORKLIFT: 0, EMPLOYEE_VEHICLE: 0 },
    oldestArrivedAt: null,
  });
  return Object.fromEntries(DIRECTIONS.map((d) => [d, empty()])) as QueueSnapshot;
}
