import { Router } from "express";
import { z } from "zod";
import { AppError } from "../../../shared/presentation/errors.js";
import {
  SIGNAL_COLORS,
  toControlStateDto,
  type JunctionControlService,
} from "../../traffic-control/index.js";
import { PLC_MODES, type SimulatedPlc } from "../infrastructure/simulated-plc.js";

const signalSet = z.strictObject({
  NORTH: z.enum(SIGNAL_COLORS),
  SOUTH: z.enum(SIGNAL_COLORS),
  EAST: z.enum(SIGNAL_COLORS),
  WEST: z.enum(SIGNAL_COLORS),
});

export const controllerAckSchema = z
  .strictObject({
    command_id: z.uuid(),
    junction_id: z.string().trim().min(1).max(40).optional(),
    status: z.enum(["ACK", "NACK", "OFFLINE"]),
    /** Delayed ACK simulation: the response is delivered after this many milliseconds. */
    delay_ms: z.number().int().min(0).max(60_000).default(0),
    /** Signals the controller reports (ACK only). Defaults to the command's target signals. */
    reported_signals: signalSet.optional(),
  })
  .refine((b) => b.status === "ACK" || b.reported_signals === undefined, {
    path: ["reported_signals"],
    message: "reported_signals is only allowed with status ACK",
  });

const simulationSchema = z.strictObject({ mode: z.enum(PLC_MODES) });

export function controllerRouter(control: JunctionControlService, plc: SimulatedPlc): Router {
  const router = Router();

  router.post("/controller/ack", async (req, res) => {
    const body = controllerAckSchema.parse(req.body);
    const input = {
      commandId: body.command_id,
      status: body.status,
      reported: body.reported_signals ?? null,
      junctionId: body.junction_id,
    };

    if (body.delay_ms > 0) {
      // Validate now, deliver later: the HTTP request never blocks on the delay.
      const command = await control.findControllerCommand(body.command_id);
      if (!command) throw new AppError(404, "UNKNOWN_COMMAND", `Controller command ${body.command_id} does not exist`);
      if (body.junction_id && body.junction_id !== command.junctionId) {
        throw new AppError(409, "JUNCTION_MISMATCH", `Command ${body.command_id} belongs to junction ${command.junctionId}`);
      }
      plc.respondLater(input, body.delay_ms);
      res.status(202).json({ command_id: body.command_id, status: body.status, scheduled: true, delay_ms: body.delay_ms });
      return;
    }

    const result = await control.handleControllerResponse(input);
    switch (result.kind) {
      case "UNKNOWN_COMMAND":
        throw new AppError(404, "UNKNOWN_COMMAND", `Controller command ${result.commandId} does not exist`);
      case "JUNCTION_MISMATCH":
        throw new AppError(409, "JUNCTION_MISMATCH", `Command ${result.commandId} belongs to junction ${result.junctionId}`);
      case "IGNORED":
        // Safe and idempotent: recorded in the audit history, no state change.
        res.status(200).json({
          command_id: result.commandId,
          status: body.status,
          applied: false,
          ignored: result.reason,
          message: result.message,
        });
        return;
      case "APPLIED":
        res.status(200).json({
          command_id: result.commandId,
          status: body.status,
          applied: true,
          junction: { id: result.junctionId, ...toControlStateDto(result.state) },
        });
    }
  });

  router.get("/controller/simulation/:junctionId", (req, res) => {
    res.json({ junction_id: req.params.junctionId, mode: plc.mode(req.params.junctionId) });
  });

  router.put("/controller/simulation/:junctionId", (req, res) => {
    const { mode } = simulationSchema.parse(req.body);
    plc.setMode(req.params.junctionId, mode);
    res.json({ junction_id: req.params.junctionId, mode });
  });

  return router;
}
