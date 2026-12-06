import { Router } from "express";
import { z } from "zod";
import { AppError } from "../../../shared/presentation/errors.js";
import { DIRECTIONS, OPERATING_MODES } from "../../traffic-control/index.js";
import { AUDIT_EVENT_TYPES, type AuditHistoryService } from "../application/audit-history.js";

/** Query string: event_type accepts one value or a comma-separated list. */
export const historyQuerySchema = z.strictObject({
  event_type: z
    .string()
    .optional()
    .transform((v) => (v ? v.split(",").map((s) => s.trim()).filter(Boolean) : undefined))
    .pipe(z.array(z.enum(AUDIT_EVENT_TYPES)).optional()),
  direction: z.enum(DIRECTIONS).optional(),
  mode: z.enum(OPERATING_MODES).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  before_id: z
    .string()
    .regex(/^\d{1,18}$/, "before_id must be a positive integer")
    .transform((v) => BigInt(v))
    .optional(),
});

export function auditRouter(audit: AuditHistoryService): Router {
  const router = Router();

  router.get("/junctions/:id/history", async (req, res) => {
    const q = historyQuerySchema.parse(req.query);
    const result = await audit.history({
      junctionId: req.params.id,
      eventTypes: q.event_type,
      direction: q.direction,
      mode: q.mode,
      beforeId: q.before_id,
      limit: q.limit,
    });
    if (result.kind === "NOT_FOUND") {
      throw new AppError(404, "JUNCTION_NOT_FOUND", `Junction ${req.params.id} does not exist`);
    }
    res.json({
      items: result.items.map((e) => ({
        id: e.id.toString(),
        event_type: e.eventType,
        direction: e.direction,
        mode: e.mode,
        message: e.message,
        data: e.data ?? null,
        created_at: e.createdAt.toISOString(),
      })),
      next_before_id: result.nextBeforeId?.toString() ?? null,
    });
  });

  return router;
}
