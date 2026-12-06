import { KeyedSerialQueue } from "../../../shared/application/keyed-serial-queue.js";
import {
  decideVehicleUpdate,
  type QueueSnapshot,
  type TelemetryEvent,
  type TelemetryOutcome,
  type VehicleDecision,
  type VehicleState,
} from "../domain/telemetry.js";

export type IngestResult =
  | {
      kind: "RECORDED";
      eventId: string;
      outcome: TelemetryOutcome;
      note: string;
      queues: QueueSnapshot;
      junctionVersion: number;
    }
  /** Same event_id and same content as an earlier event: nothing applied again. */
  | { kind: "DUPLICATE"; eventId: string; outcome: TelemetryOutcome; note: string | null }
  /** Same event_id reused with different content. */
  | { kind: "EVENT_ID_CONFLICT"; eventId: string }
  | { kind: "JUNCTION_NOT_FOUND"; junctionId: string };

export interface TelemetryRepository {
  /**
   * Atomically, while holding the junction's database row lock: reads the vehicle, applies
   * `decide`, stores the vehicle, the event and an audit entry, and returns the new queues.
   * Detects duplicate event ids, including concurrent duplicates from other instances.
   */
  record(
    event: TelemetryEvent,
    decide: (current: VehicleState | null, event: TelemetryEvent) => VehicleDecision,
  ): Promise<IngestResult>;
}

/**
 * Telemetry ingestion use case. Events for the same junction are processed one at a time in this
 * process (per-junction queue); the repository's row lock serializes them across processes.
 */
export class TelemetryIngestionService {
  constructor(
    private readonly repository: TelemetryRepository,
    private readonly junctionQueue = new KeyedSerialQueue(),
    /**
     * Called after an event was stored (RECORDED or DUPLICATE), e.g. to notify dashboards and to
     * re-evaluate the junction's signals when a queue changed (outcome APPLIED).
     */
    private readonly onRecorded: (junctionId: string, result: IngestResult) => void = () => {},
  ) {}

  async ingest(event: TelemetryEvent): Promise<IngestResult> {
    const result = await this.junctionQueue.run(event.junctionId, () =>
      this.repository.record(event, decideVehicleUpdate),
    );
    if (result.kind === "RECORDED" || result.kind === "DUPLICATE") this.onRecorded(event.junctionId, result);
    return result;
  }
}
