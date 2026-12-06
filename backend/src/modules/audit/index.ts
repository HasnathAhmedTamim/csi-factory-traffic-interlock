// Public interface of the audit module (read side of the immutable operational history).
export {
  AUDIT_EVENT_TYPES,
  AuditHistoryService,
  type AuditEntry,
  type AuditEventType,
  type AuditHistoryRepository,
  type AuditQuery,
} from "./application/audit-history.js";
export { PrismaAuditRepository } from "./infrastructure/prisma-audit-repository.js";
export { auditRouter, historyQuerySchema } from "./presentation/audit-routes.js";
