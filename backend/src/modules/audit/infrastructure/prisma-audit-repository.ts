import type { PrismaClient } from "@prisma/client";
import type { AuditEntry, AuditHistoryRepository, AuditQuery } from "../application/audit-history.js";

export class PrismaAuditRepository implements AuditHistoryRepository {
  constructor(private readonly prisma: PrismaClient) {}

  async junctionExists(junctionId: string): Promise<boolean> {
    return (await this.prisma.junction.count({ where: { id: junctionId } })) > 0;
  }

  async find(query: AuditQuery): Promise<AuditEntry[]> {
    // Uses the (junctionId, eventType | direction | mode | createdAt) indexes; id order = write order.
    return this.prisma.auditLog.findMany({
      where: {
        junctionId: query.junctionId,
        ...(query.eventTypes?.length ? { eventType: { in: query.eventTypes } } : {}),
        ...(query.direction ? { direction: query.direction } : {}),
        ...(query.mode ? { mode: query.mode } : {}),
        ...(query.beforeId !== undefined ? { id: { lt: query.beforeId } } : {}),
      },
      orderBy: { id: "desc" },
      take: query.limit,
      select: { id: true, eventType: true, direction: true, mode: true, message: true, data: true, createdAt: true },
    });
  }
}
