// Types of the backend API (see docs/openapi.yaml). Kept by hand to keep the apps independent.

export const DIRECTIONS = ["NORTH", "SOUTH", "EAST", "WEST"] as const;
export type Direction = (typeof DIRECTIONS)[number];

export const PHASES = ["NORTH_SOUTH", "EAST_WEST"] as const;
export type Phase = (typeof PHASES)[number];

export type SignalColor = "RED" | "YELLOW" | "GREEN";
export type OperatingMode = "AUTOMATIC" | "MANUAL" | "EMERGENCY" | "DEGRADED";
export type ControllerStatus = "UNKNOWN" | "ONLINE" | "OFFLINE";
export type AspectStage = "GREEN" | "YELLOW" | "ALL_RED";

/** Priority order: EMERGENCY > TRUCK > FORKLIFT > EMPLOYEE_VEHICLE. */
export const VEHICLE_TYPES = ["EMERGENCY", "TRUCK", "FORKLIFT", "EMPLOYEE_VEHICLE"] as const;
export type VehicleType = (typeof VEHICLE_TYPES)[number];

export const OPERATING_MODES: OperatingMode[] = ["AUTOMATIC", "MANUAL", "EMERGENCY", "DEGRADED"];

export const PHASE_OF: Record<Direction, Phase> = {
  NORTH: "NORTH_SOUTH",
  SOUTH: "NORTH_SOUTH",
  EAST: "EAST_WEST",
  WEST: "EAST_WEST",
};

export type SignalSet = Record<Direction, SignalColor>;

export interface JunctionSummary {
  id: string;
  name: string;
  mode: OperatingMode;
  controller_status: ControllerStatus;
  aspect: { stage: AspectStage; phase: Phase | null };
  waiting_vehicles: number;
  version: number;
  created_at: string;
}

export interface ApproachQueue {
  total: number;
  by_type: Record<VehicleType, number>;
  oldest_arrived_at: string | null;
}

export interface WaitingVehicle {
  vehicle_id: string;
  vehicle_type: VehicleType;
  direction: Direction;
  arrived_at: string;
  last_sequence_no: number;
}

export interface PendingCommand {
  id: string;
  target_signals: SignalSet;
  sent_at: string;
  timeout_at: string;
  response_received_at: string | null;
}

export interface Junction extends Omit<JunctionSummary, "aspect"> {
  config: {
    min_green_seconds: number;
    starvation_threshold_seconds: number;
    manual_override_seconds: number;
    command_timeout_seconds: number;
    yellow_seconds: number;
    all_red_seconds: number;
  };
  aspect: { stage: AspectStage; phase: Phase | null; since: string };
  target_phase: Phase | null;
  next_evaluation_at: string | null;
  signals: Record<Direction, { desired: SignalColor; actual: SignalColor | null; actual_confirmed_at: string | null }>;
  queues: Record<Direction, ApproachQueue>;
  controller: { status: ControllerStatus; pending_command: PendingCommand | null };
  degraded_reason: string | null;
  waiting: WaitingVehicle[];
  manual: { phase: Phase; expires_at: string | null } | null;
  updated_at: string;
}

export const AUDIT_EVENT_TYPES = [
  "JUNCTION_CREATED",
  "TELEMETRY_APPLIED",
  "TELEMETRY_DUPLICATE",
  "TELEMETRY_IGNORED",
  "OPERATOR_COMMAND_ACCEPTED",
  "OPERATOR_COMMAND_REJECTED",
  "MODE_CHANGED",
  "TRANSITION_STARTED",
  "TRANSITION_STAGE_CHANGED",
  "TRANSITION_COMPLETED",
  "TRANSITION_ABORTED",
  "CONTROLLER_COMMAND_SENT",
  "CONTROLLER_ACK",
  "CONTROLLER_NACK",
  "CONTROLLER_OFFLINE",
  "CONTROLLER_TIMEOUT",
  "CONTROLLER_RESPONSE_IGNORED",
  "CONTROLLER_COMMAND_SUPERSEDED",
  "MANUAL_OVERRIDE_EXPIRED",
  "EMERGENCY_PREEMPTION",
  "RECOVERY",
] as const;
export type AuditEventType = (typeof AUDIT_EVENT_TYPES)[number];

export interface AuditEntry {
  id: string;
  event_type: AuditEventType;
  direction: Direction | null;
  mode: OperatingMode;
  message: string;
  data: unknown;
  created_at: string;
}

export interface HistoryPage {
  items: AuditEntry[];
  next_before_id: string | null;
}

export type PlcMode = "AUTO_ACK" | "MANUAL";

export interface TelemetryEventBody {
  event_id: string;
  junction_id: string;
  vehicle_id: string;
  vehicle_type: VehicleType;
  direction: Direction;
  event_type: "VEHICLE_ARRIVED" | "VEHICLE_CLEARED";
  sequence_no: number;
  timestamp: string;
}

export type OperatorCommandBody =
  | { type: "MANUAL_GREEN_REQUEST"; phase: Phase; request_id?: string }
  | { type: "RETURN_TO_AUTOMATIC"; request_id?: string };
