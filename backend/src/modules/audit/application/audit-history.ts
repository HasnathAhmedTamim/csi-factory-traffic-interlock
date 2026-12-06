import type { Direction, OperatingMode } from "../../traffic-control/index.js";

/** Every audit event type (mirrors the AuditEventType database enum). */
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
  id: bigint;
  eventType: AuditEventType;
  direction: Direction | null;
  mode: OperatingMode;
  message: string;
  data: unknown;
  createdAt: Date;
}

export interface AuditQuery {
  junctionId: string;
  eventTypes?: AuditEventType[];
  direction?: Direction;
  mode?: OperatingMode;
  /** Return entries older than this id (cursor for the next page). */
  beforeId?: bigint;
  limit: number;
}

export interface AuditHistoryRepository {
  junctionExists(junctionId: string): Promise<boolean>;
  /** Newest first. */
  find(query: AuditQuery): Promise<AuditEntry[]>;
}

export type HistoryResult = { kind: "NOT_FOUND" } | { kind: "OK"; items: AuditEntry[]; nextBeforeId: bigint | null };

/**
 * Read side of the immutable audit history. Entries are written by the module that performs each
 * operation, inside the same transaction; the database rejects updates and deletes.
 */
export class AuditHistoryService {
  constructor(private readonly repository: AuditHistoryRepository) {}

  async history(query: AuditQuery): Promise<HistoryResult> {
    if (!(await this.repository.junctionExists(query.junctionId))) return { kind: "NOT_FOUND" };
    // Fetch one extra row to know whether another page exists.
    const rows = await this.repository.find({ ...query, limit: query.limit + 1 });
    const items = rows.slice(0, query.limit);
    return { kind: "OK", items, nextBeforeId: rows.length > query.limit ? items.at(-1)!.id : null };
  }
}
