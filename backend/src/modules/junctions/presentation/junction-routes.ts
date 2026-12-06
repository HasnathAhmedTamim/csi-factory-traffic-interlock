import { Router } from "express";
import { z } from "zod";
import { AppError } from "../../../shared/presentation/errors.js";
import { toQueuesDto } from "../../telemetry/index.js";
import { DIRECTIONS, type Direction, type SignalColor } from "../../traffic-control/index.js";
import type { JunctionService, JunctionSummary, JunctionView } from "../application/junction-service.js";

const iso = (d: Date | null | undefined) => d?.toISOString() ?? null;

export const createJunctionSchema = z.strictObject({
  id: z
    .string()
    .trim()
    .regex(/^[a-z0-9][a-z0-9-]{1,39}$/, "id must be 2–40 lowercase letters, digits or dashes, starting with a letter or digit"),
  name: z.string().trim().min(1).max(80),
  min_green_seconds: z.number().int().min(1).max(600).optional(),
  starvation_threshold_seconds: z.number().int().min(10).max(3600).optional(),
  manual_override_seconds: z.number().int().min(10).max(3600).optional(),
  command_timeout_seconds: z.number().int().min(1).max(60).optional(),
});

export function toSummaryDto(j: JunctionSummary) {
  return {
    id: j.id,
    name: j.name,
    mode: j.mode,
    controller_status: j.controllerStatus,
    aspect: j.aspect,
    waiting_vehicles: j.waitingVehicles,
    version: j.version,
    created_at: iso(j.createdAt),
  };
}

export function toJunctionDto(j: JunctionView) {
  return {
    ...toSummaryDto(j),
    config: {
      min_green_seconds: j.config.minGreenSeconds,
      starvation_threshold_seconds: j.config.starvationThresholdSeconds,
      manual_override_seconds: j.config.manualOverrideSeconds,
      command_timeout_seconds: j.config.commandTimeoutSeconds,
      // Fixed safety constants, shown for completeness.
      yellow_seconds: 5,
      all_red_seconds: 2,
    },
    aspect: { ...j.aspect, since: iso(j.aspectSince) },
    target_phase: j.targetPhase,
    next_evaluation_at: iso(j.nextEvaluationAt),
    signals: Object.fromEntries(
      DIRECTIONS.map((direction) => {
        const s = j.signals[direction];
        return [direction, { desired: s.desired, actual: s.actual, actual_confirmed_at: iso(s.actualConfirmedAt) }];
      }),
    ) as Record<Direction, { desired: SignalColor; actual: SignalColor | null; actual_confirmed_at: string | null }>,
    queues: toQueuesDto(j.queues),
    controller: {
      status: j.controllerStatus,
      pending_command: j.pendingCommand
        ? {
            id: j.pendingCommand.id,
            target_signals: j.pendingCommand.targetSignals,
            sent_at: iso(j.pendingCommand.sentAt),
            timeout_at: iso(j.pendingCommand.timeoutAt),
            response_received_at: iso(j.pendingCommand.responseReceivedAt),
          }
        : null,
    },
    degraded_reason: j.degradedReason,
    waiting: j.waiting.map((v) => ({
      vehicle_id: v.vehicleId,
      vehicle_type: v.vehicleType,
      direction: v.direction,
      arrived_at: v.arrivedAt.toISOString(),
      last_sequence_no: v.lastSequenceNo,
    })),
    manual: j.manual ? { phase: j.manual.phase, expires_at: iso(j.manual.expiresAt) } : null,
    updated_at: iso(j.updatedAt),
  };
}

export function junctionRouter(junctions: JunctionService): Router {
  const router = Router();

  router.post("/junctions", async (req, res) => {
    const body = createJunctionSchema.parse(req.body);
    const result = await junctions.create({
      id: body.id,
      name: body.name,
      minGreenSeconds: body.min_green_seconds,
      starvationThresholdSeconds: body.starvation_threshold_seconds,
      manualOverrideSeconds: body.manual_override_seconds,
      commandTimeoutSeconds: body.command_timeout_seconds,
    });
    if (result.kind === "ALREADY_EXISTS") {
      throw new AppError(409, "JUNCTION_EXISTS", `Junction ${result.id} already exists`);
    }
    res.status(201).location(`/api/junctions/${result.junction.id}`).json(toJunctionDto(result.junction));
  });

  router.get("/junctions", async (_req, res) => {
    res.json({ items: (await junctions.list()).map(toSummaryDto) });
  });

  router.get("/junctions/:id", async (req, res) => {
    const junction = await junctions.view(req.params.id);
    if (!junction) throw new AppError(404, "JUNCTION_NOT_FOUND", `Junction ${req.params.id} does not exist`);
    res.json(toJunctionDto(junction));
  });

  return router;
}
