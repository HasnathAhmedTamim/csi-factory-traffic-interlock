import { Router } from "express";
import { z } from "zod";
import { AppError } from "../../../shared/presentation/errors.js";
import { DIRECTIONS, type Direction } from "../../traffic-control/index.js";
import type { TelemetryIngestionService } from "../application/ingest-telemetry-event.js";
import { TELEMETRY_EVENT_TYPES, VEHICLE_TYPES, type QueueSnapshot, type VehicleType } from "../domain/telemetry.js";

const MAX_SEQUENCE_NO = 2_147_483_647; // PostgreSQL INTEGER
const MAX_CLOCK_SKEW_MS = 5 * 60_000;

export const telemetryEventSchema = z
  .strictObject({
    event_id: z.string().trim().min(1).max(100),
    junction_id: z.string().trim().min(1).max(40),
    vehicle_id: z.string().trim().min(1).max(64),
    vehicle_type: z.enum(VEHICLE_TYPES),
    direction: z.enum(DIRECTIONS),
    event_type: z.enum(TELEMETRY_EVENT_TYPES),
    sequence_no: z.number().int().min(0).max(MAX_SEQUENCE_NO),
    timestamp: z.iso.datetime({ offset: true }),
  })
  .refine((e) => Date.parse(e.timestamp) <= Date.now() + MAX_CLOCK_SKEW_MS, {
    path: ["timestamp"],
    message: "timestamp is more than 5 minutes in the future",
  });

export interface ApproachQueueDto {
  total: number;
  by_type: Record<VehicleType, number>;
  oldest_arrived_at: string | null;
}

export function toQueuesDto(queues: QueueSnapshot): Record<Direction, ApproachQueueDto> {
  return Object.fromEntries(
    DIRECTIONS.map((direction) => {
      const q = queues[direction];
      return [direction, { total: q.total, by_type: q.byType, oldest_arrived_at: q.oldestArrivedAt?.toISOString() ?? null }];
    }),
  ) as Record<Direction, ApproachQueueDto>;
}

export function telemetryRouter(service: TelemetryIngestionService): Router {
  const router = Router();

  router.post("/telemetry/events", async (req, res) => {
    const body = telemetryEventSchema.parse(req.body);
    const result = await service.ingest({
      eventId: body.event_id,
      junctionId: body.junction_id,
      vehicleId: body.vehicle_id,
      vehicleType: body.vehicle_type,
      direction: body.direction,
      eventType: body.event_type,
      sequenceNo: body.sequence_no,
      occurredAt: new Date(body.timestamp),
    });

    switch (result.kind) {
      case "RECORDED":
        res.status(201).json({
          event_id: result.eventId,
          duplicate: false,
          outcome: result.outcome,
          note: result.note,
          junction_version: result.junctionVersion,
          queues: toQueuesDto(result.queues),
        });
        return;
      case "DUPLICATE":
        res.status(200).json({ event_id: result.eventId, duplicate: true, outcome: result.outcome, note: result.note });
        return;
      case "EVENT_ID_CONFLICT":
        throw new AppError(409, "EVENT_ID_CONFLICT", `event_id ${result.eventId} was already used for a different event`);
      case "JUNCTION_NOT_FOUND":
        throw new AppError(404, "JUNCTION_NOT_FOUND", `Junction ${result.junctionId} does not exist`);
    }
  });

  return router;
}
