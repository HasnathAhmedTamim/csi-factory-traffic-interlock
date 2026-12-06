import { Prisma, type PrismaClient, type TelemetryEvent as TelemetryEventRow, type Vehicle as VehicleRow } from "@prisma/client";
import type { IngestResult, TelemetryRepository } from "../application/ingest-telemetry-event.js";
import {
  emptyQueueSnapshot,
  type QueueSnapshot,
  type TelemetryEvent,
  type VehicleDecision,
  type VehicleState,
} from "../domain/telemetry.js";

type Tx = Prisma.TransactionClient;

/** Generous limits: every statement is a network round trip to a possibly distant database. */
const TRANSACTION_OPTIONS = { maxWait: 20_000, timeout: 30_000 } as const;

export class PrismaTelemetryRepository implements TelemetryRepository {
  constructor(private readonly prisma: PrismaClient) {}

  async record(
    event: TelemetryEvent,
    decide: (current: VehicleState | null, event: TelemetryEvent) => VehicleDecision,
  ): Promise<IngestResult> {
    // Fast path for retries: a known event_id never needs the junction lock.
    const known = await this.prisma.telemetryEvent.findUnique({ where: { eventId: event.eventId } });
    if (known) return this.resolveDuplicate(known, event);

    try {
      return await this.prisma.$transaction(async (tx) => {
        // Row lock: UPDATE locks the junction row until commit, serializing writers for this
        // junction across all backend instances, and bumps its version in the same statement.
        const junction = await tx.junction.update({
          where: { id: event.junctionId },
          data: { version: { increment: 1 } },
          select: { mode: true, version: true },
        });

        const row = await tx.vehicle.findUnique({
          where: { junctionId_vehicleId: { junctionId: event.junctionId, vehicleId: event.vehicleId } },
        });
        const decision = decide(row && toVehicleState(row), event);

        if (decision.next) {
          const data = { ...decision.next, junctionId: event.junctionId };
          await tx.vehicle.upsert({
            where: { junctionId_vehicleId: { junctionId: event.junctionId, vehicleId: event.vehicleId } },
            create: data,
            update: data,
          });
        }

        // Unique event_id: a concurrent duplicate fails here and rolls the whole transaction back.
        await tx.telemetryEvent.create({
          data: { ...event, outcome: decision.outcome, outcomeNote: decision.note },
        });

        await tx.auditLog.create({
          data: {
            junctionId: event.junctionId,
            eventType: decision.outcome === "APPLIED" ? "TELEMETRY_APPLIED" : "TELEMETRY_IGNORED",
            direction: event.direction,
            mode: junction.mode,
            message: `${event.eventType} ${event.vehicleType} ${event.vehicleId}: ${decision.note}`,
            data: {
              eventId: event.eventId,
              sequenceNo: event.sequenceNo,
              outcome: decision.outcome,
              vehicleType: event.vehicleType,
            },
          },
        });

        return {
          kind: "RECORDED",
          eventId: event.eventId,
          outcome: decision.outcome,
          note: decision.note,
          queues: await readQueueSnapshot(tx, event.junctionId),
          junctionVersion: junction.version,
        };
      }, TRANSACTION_OPTIONS);
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError) {
        if (error.code === "P2025") return { kind: "JUNCTION_NOT_FOUND", junctionId: event.junctionId };
        if (error.code === "P2002") {
          const winner = await this.prisma.telemetryEvent.findUnique({ where: { eventId: event.eventId } });
          if (winner) return this.resolveDuplicate(winner, event);
        }
      }
      throw error;
    }
  }

  /** Same content → idempotent duplicate (audited); different content → event_id conflict. */
  private async resolveDuplicate(existing: TelemetryEventRow, event: TelemetryEvent): Promise<IngestResult> {
    if (!sameContent(existing, event)) return { kind: "EVENT_ID_CONFLICT", eventId: event.eventId };

    const junction = await this.prisma.junction.findUnique({ where: { id: existing.junctionId }, select: { mode: true } });
    if (junction) {
      await this.prisma.auditLog.create({
        data: {
          junctionId: existing.junctionId,
          eventType: "TELEMETRY_DUPLICATE",
          direction: existing.direction,
          mode: junction.mode,
          message: `Duplicate event ${existing.eventId} ignored (already ${existing.outcome})`,
          data: { eventId: existing.eventId, sequenceNo: existing.sequenceNo },
        },
      });
    }
    return { kind: "DUPLICATE", eventId: existing.eventId, outcome: existing.outcome, note: existing.outcomeNote };
  }
}

function sameContent(row: TelemetryEventRow, event: TelemetryEvent): boolean {
  return (
    row.junctionId === event.junctionId &&
    row.vehicleId === event.vehicleId &&
    row.vehicleType === event.vehicleType &&
    row.direction === event.direction &&
    row.eventType === event.eventType &&
    row.sequenceNo === event.sequenceNo &&
    row.occurredAt.getTime() === event.occurredAt.getTime()
  );
}

function toVehicleState(row: VehicleRow): VehicleState {
  return {
    vehicleId: row.vehicleId,
    vehicleType: row.vehicleType,
    direction: row.direction,
    status: row.status,
    arrivedAt: row.arrivedAt,
    clearedAt: row.clearedAt,
    lastSequenceNo: row.lastSequenceNo,
  };
}

/** Queue counts per approach, derived from WAITING vehicles. */
export async function readQueueSnapshot(db: Tx | PrismaClient, junctionId: string): Promise<QueueSnapshot> {
  const groups = await db.vehicle.groupBy({
    by: ["direction", "vehicleType"],
    where: { junctionId, status: "WAITING" },
    _count: { _all: true },
    _min: { arrivedAt: true },
  });

  const snapshot = emptyQueueSnapshot();
  for (const group of groups) {
    const queue = snapshot[group.direction];
    queue.byType[group.vehicleType] = group._count._all;
    queue.total += group._count._all;
    const oldest = group._min.arrivedAt;
    if (oldest && (!queue.oldestArrivedAt || oldest < queue.oldestArrivedAt)) queue.oldestArrivedAt = oldest;
  }
  return snapshot;
}
