import { AuditEventType as PrismaAuditEventType } from "@prisma/client";
import request from "supertest";
import { describe, expect, it } from "vitest";
import { createApp } from "../../../app.js";
import {
  AUDIT_EVENT_TYPES,
  AuditHistoryService,
  type AuditEntry,
  type AuditHistoryRepository,
  type AuditQuery,
} from "../application/audit-history.js";
import { auditRouter } from "./audit-routes.js";

const entries: AuditEntry[] = Array.from({ length: 5 }, (_, i) => ({
  id: BigInt(5 - i), // newest first
  eventType: "TELEMETRY_APPLIED",
  direction: "NORTH",
  mode: "AUTOMATIC",
  message: `entry ${5 - i}`,
  data: null,
  createdAt: new Date("2026-01-01T08:00:00.000Z"),
}));

function setup() {
  const queries: AuditQuery[] = [];
  const repository: AuditHistoryRepository = {
    junctionExists: async (id) => id === "junction-a",
    find: async (q) => {
      queries.push(q);
      return entries.filter((e) => q.beforeId === undefined || e.id < q.beforeId).slice(0, q.limit);
    },
  };
  const app = createApp({ corsOrigins: [], checkDatabase: async () => {}, apiRouters: [auditRouter(new AuditHistoryService(repository))] });
  return { app, queries };
}

describe("audit event types", () => {
  it("match the database enum exactly", () => {
    expect([...AUDIT_EVENT_TYPES].sort()).toEqual(Object.values(PrismaAuditEventType).sort());
  });
});

describe("GET /api/junctions/:id/history", () => {
  it("passes filters through and pages with before_id", async () => {
    const { app, queries } = setup();
    const res = await request(app).get(
      "/api/junctions/junction-a/history?event_type=TELEMETRY_APPLIED,MODE_CHANGED&direction=NORTH&mode=AUTOMATIC&limit=2",
    );
    expect(res.status).toBe(200);
    expect(queries[0]).toMatchObject({
      junctionId: "junction-a",
      eventTypes: ["TELEMETRY_APPLIED", "MODE_CHANGED"],
      direction: "NORTH",
      mode: "AUTOMATIC",
      limit: 3, // one extra row to detect the next page
    });
    expect(res.body.items.map((i: { id: string }) => i.id)).toEqual(["5", "4"]);
    expect(res.body.next_before_id).toBe("4");

    const next = await request(app).get("/api/junctions/junction-a/history?limit=2&before_id=4");
    expect(next.body.items.map((i: { id: string }) => i.id)).toEqual(["3", "2"]);

    const last = await request(app).get("/api/junctions/junction-a/history?limit=2&before_id=2");
    expect(last.body).toMatchObject({ items: [{ id: "1" }], next_before_id: null });
  });

  it("returns 404 for an unknown junction", async () => {
    const res = await request(setup().app).get("/api/junctions/nowhere/history");
    expect(res.status).toBe(404);
  });

  it.each([
    ["an unknown event type", "event_type=SIGNAL_HACKED"],
    ["an unknown direction", "direction=UP"],
    ["an unknown mode", "mode=TURBO"],
    ["a limit above 200", "limit=500"],
    ["a non-numeric cursor", "before_id=abc"],
    ["an unknown parameter", "sort=asc"],
  ])("rejects %s with 400", async (_label, query) => {
    const res = await request(setup().app).get(`/api/junctions/junction-a/history?${query}`);
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("VALIDATION_ERROR");
  });
});
