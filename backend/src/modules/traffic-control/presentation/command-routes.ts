import { Router } from "express";
import { z } from "zod";
import { AppError } from "../../../shared/presentation/errors.js";
import type { JunctionControlService } from "../application/junction-control-service.js";
import type { ControlState, OperatorCommand } from "../domain/junction-control.js";
import { signalsFor } from "../domain/signals.js";
import { DIRECTIONS, PHASES, phaseOf } from "../domain/traffic.js";

const requestId = z.string().trim().min(1).max(100).optional();

/**
 * Clients send intents only. Unknown fields are rejected, so raw signal states can never be written.
 * MANUAL_GREEN_REQUEST names either a phase or a direction (mapped to its phase), not both.
 */
export const commandSchema = z.discriminatedUnion("type", [
  z
    .strictObject({
      type: z.literal("MANUAL_GREEN_REQUEST"),
      phase: z.enum(PHASES).optional(),
      direction: z.enum(DIRECTIONS).optional(),
      request_id: requestId,
    })
    .refine((c) => (c.phase === undefined) !== (c.direction === undefined), {
      message: "Provide exactly one of phase or direction",
      path: ["phase"],
    }),
  z.strictObject({ type: z.literal("RETURN_TO_AUTOMATIC"), request_id: requestId }),
]);

export function toControlStateDto(state: ControlState) {
  const { aspect, since, target } = state.timeline;
  return {
    mode: state.mode,
    aspect: { stage: aspect.stage, phase: aspect.stage === "ALL_RED" ? null : aspect.phase, since: since.toISOString() },
    target_phase: target,
    desired_signals: signalsFor(aspect),
    actual_signals: state.actual,
    controller: {
      status: state.controllerStatus,
      pending_command: state.pendingCommand
        ? {
            id: state.pendingCommand.id,
            target_signals: state.pendingCommand.target,
            timeout_at: state.pendingCommand.timeoutAt.toISOString(),
          }
        : null,
    },
    degraded_reason: state.degradedReason,
    manual: state.manualPhase
      ? { phase: state.manualPhase, expires_at: state.manualExpiresAt?.toISOString() ?? null }
      : null,
  };
}

export function commandRouter(control: JunctionControlService): Router {
  const router = Router();

  router.post("/junctions/:id/commands", async (req, res) => {
    const body = commandSchema.parse(req.body);
    const command: OperatorCommand =
      body.type === "RETURN_TO_AUTOMATIC"
        ? { type: "RETURN_TO_AUTOMATIC" }
        : { type: "MANUAL_GREEN_REQUEST", phase: body.phase ?? phaseOf(body.direction!) };

    const result = await control.submitCommand(req.params.id, command, body.request_id);
    switch (result.kind) {
      case "NOT_FOUND":
        throw new AppError(404, "JUNCTION_NOT_FOUND", `Junction ${req.params.id} does not exist`);
      case "REJECTED":
        throw new AppError(409, result.code, result.message, { command_id: result.commandId, replayed: result.replayed });
      case "ACCEPTED":
        // 202: the intent is accepted; signals change asynchronously through YELLOW and ALL_RED.
        res.status(result.replayed ? 200 : 202).json({
          command_id: result.commandId,
          request_id: body.request_id ?? null,
          type: command.type,
          status: "ACCEPTED",
          replayed: result.replayed,
          note: result.note,
          junction: result.state ? toControlStateDto(result.state) : null,
        });
    }
  });

  return router;
}
