import type { PrismaClient } from "@prisma/client";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../../src/app.js";
import { createJunction } from "../../src/modules/junctions/infrastructure/prisma-junction-repository.js";
import {
  PrismaTelemetryRepository,
  TelemetryIngestionService,
  readQueueSnapshot,
  telemetryRouter,
  type IngestResult,
  type TelemetryEvent,
} from "../../src/modules/telemetry/index.js";
import { createTestPrisma, truncateAll } from "../helpers/test-prisma.js";

const SLOW = 180_000; // every statement is a round trip to the remote database

let prisma: PrismaClient;
let service: TelemetryIngestionService;

beforeAll(() => {
  prisma = createTestPrisma();
  service = new TelemetryIngestionService(new PrismaTelemetryRepository(prisma));
});

afterAll(async () => {
  await prisma.$disconnect();
});

beforeEach(async () => {
  await truncateAll(prisma);
  await createJunction(prisma, { id: "junction-a", name: "Junction A" });
});

let counter = 0;
function ev(overrides: Partial<TelemetryEvent> = {}): TelemetryEvent {
  counter++;
  return {
    eventId: `evt-${counter}`,
    junctionId: "junction-a",
    vehicleId: `veh-${counter}`,
    vehicleType: "TRUCK",
    direction: "NORTH",
    eventType: "VEHICLE_ARRIVED",
    sequenceNo: 1,
    occurredAt: new Date("2026-01-01T08:00:00.000Z"),
    ...overrides,
  };
}

const kinds = (results: IngestResult[]) => results.map((r) => r.kind);

async function waitingCount() {
  return prisma.vehicle.count({ where: { junctionId: "junction-a", status: "WAITING" } });
}

async function version() {
  return (await prisma.junction.findUniqueOrThrow({ where: { id: "junction-a" } })).version;
}

describe("telemetry ingestion (PostgreSQL)", () => {
  it("applies an arrival: vehicle, event, audit entry, queue snapshot and version bump", async () => {
    const result = await service.ingest(ev({ eventId: "a1", vehicleId: "truck-1" }));

    expect(result).toMatchObject({ kind: "RECORDED", outcome: "APPLIED", junctionVersion: 1 });
    if (result.kind !== "RECORDED") throw new Error("unreachable");
    expect(result.queues.NORTH.total).toBe(1);
    expect(result.queues.NORTH.byType.TRUCK).toBe(1);
    expect(result.queues.NORTH.oldestArrivedAt).toEqual(new Date("2026-01-01T08:00:00.000Z"));
    expect(result.queues.EAST.total).toBe(0);

    expect(await prisma.telemetryEvent.count()).toBe(1);
    expect(await waitingCount()).toBe(1);
    const audit = await prisma.auditLog.findMany({ where: { eventType: "TELEMETRY_APPLIED" } });
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ direction: "NORTH", mode: "AUTOMATIC" });
  });

  it("is idempotent: a duplicate event_id is not applied twice, and is audited", async () => {
    const event = ev({ eventId: "dup-1" });
    const first = await service.ingest(event);
    const second = await service.ingest({ ...event });

    expect(first.kind).toBe("RECORDED");
    expect(second).toEqual({ kind: "DUPLICATE", eventId: "dup-1", outcome: "APPLIED", note: expect.any(String) });
    expect(await prisma.telemetryEvent.count()).toBe(1);
    expect(await waitingCount()).toBe(1);
    expect(await version()).toBe(1);
    expect(await prisma.auditLog.count({ where: { eventType: "TELEMETRY_DUPLICATE" } })).toBe(1);
  });

  it("rejects a reused event_id with different content without changing anything", async () => {
    await service.ingest(ev({ eventId: "reuse-1", sequenceNo: 1 }));
    const result = await service.ingest(ev({ eventId: "reuse-1", sequenceNo: 2 }));
    expect(result).toEqual({ kind: "EVENT_ID_CONFLICT", eventId: "reuse-1" });
    expect(await prisma.telemetryEvent.count()).toBe(1);
    expect(await version()).toBe(1);
  });

  it("handles CLEARED arriving before its ARRIVED: vehicle never counted, both events kept", async () => {
    const clear = await service.ingest(ev({ eventId: "c", vehicleId: "fork-1", eventType: "VEHICLE_CLEARED", sequenceNo: 2 }));
    const arrive = await service.ingest(ev({ eventId: "a", vehicleId: "fork-1", sequenceNo: 1 }));

    expect(clear).toMatchObject({ kind: "RECORDED", outcome: "IGNORED_NO_EFFECT" });
    expect(arrive).toMatchObject({ kind: "RECORDED", outcome: "IGNORED_STALE" });
    expect(await waitingCount()).toBe(0);
    const stored = await prisma.telemetryEvent.findMany({ orderBy: { receivedAt: "asc" } });
    expect(stored.map((e) => e.outcome)).toEqual(["IGNORED_NO_EFFECT", "IGNORED_STALE"]);
  });

  it("never lets a queue go negative", async () => {
    for (let i = 0; i < 3; i++) {
      await service.ingest(ev({ vehicleId: "ghost", eventType: "VEHICLE_CLEARED", sequenceNo: i + 1 }));
    }
    const queues = await readQueueSnapshot(prisma, "junction-a");
    expect(Object.values(queues).every((q) => q.total === 0)).toBe(true);
  });

  it(
    "returns JUNCTION_NOT_FOUND for an unknown junction and stores nothing",
    async () => {
      const result = await service.ingest(ev({ junctionId: "no-such-junction" }));
      expect(result).toEqual({ kind: "JUNCTION_NOT_FOUND", junctionId: "no-such-junction" });
      expect(await prisma.telemetryEvent.count()).toBe(0);
    },
    SLOW,
  );
});

describe("concurrency (PostgreSQL)", () => {
  /** A mixed burst for one junction; its correct final state does not depend on processing order. */
  function burst() {
    return [
      ev({ eventId: "b-a1", vehicleId: "v1", direction: "NORTH", vehicleType: "EMERGENCY" }),
      ev({ eventId: "b-a2", vehicleId: "v2", direction: "SOUTH", vehicleType: "TRUCK" }),
      ev({ eventId: "b-a3", vehicleId: "v3", direction: "EAST", vehicleType: "FORKLIFT" }),
      ev({ eventId: "b-a4", vehicleId: "v4", direction: "WEST", vehicleType: "EMPLOYEE_VEHICLE" }),
      ev({ eventId: "b-a5", vehicleId: "v5", direction: "EAST", vehicleType: "TRUCK" }),
      ev({ eventId: "b-c1", vehicleId: "v1", direction: "NORTH", eventType: "VEHICLE_CLEARED", sequenceNo: 2 }),
      ev({ eventId: "b-c2", vehicleId: "v2", direction: "SOUTH", eventType: "VEHICLE_CLEARED", sequenceNo: 2 }),
      ev({ eventId: "b-c9", vehicleId: "v9", direction: "WEST", eventType: "VEHICLE_CLEARED", sequenceNo: 1 }),
    ];
  }

  async function expectBurstFinalState(recorded: number) {
    const queues = await readQueueSnapshot(prisma, "junction-a");
    expect(queues.NORTH.total).toBe(0); // v1 cleared (whichever of arrive/clear ran first)
    expect(queues.SOUTH.total).toBe(0); // v2 cleared
    expect(queues.EAST.total).toBe(2); // v3, v5
    expect(queues.WEST.total).toBe(1); // v4; the ghost clearance of v9 changed nothing
    expect(queues.EAST.byType).toMatchObject({ FORKLIFT: 1, TRUCK: 1 });
    expect(await waitingCount()).toBe(3);
    expect(await prisma.telemetryEvent.count()).toBe(8);
    // Every recorded event incremented the version exactly once: no lost updates.
    expect(await version()).toBe(recorded);
    // Exactly one audit entry per recorded event (plus JUNCTION_CREATED).
    expect(await prisma.auditLog.count({ where: { eventType: { in: ["TELEMETRY_APPLIED", "TELEMETRY_IGNORED"] } } })).toBe(
      recorded,
    );
  }

  it(
    "processes a concurrent burst plus duplicates through one instance consistently",
    async () => {
      const events = burst();
      const results = await Promise.all([
        ...events.map((e) => service.ingest(e)),
        service.ingest({ ...events[2]! }), // duplicate sent concurrently
        service.ingest({ ...events[5]! }), // duplicate sent concurrently
      ]);

      expect(kinds(results).filter((k) => k === "RECORDED")).toHaveLength(8);
      expect(kinds(results).filter((k) => k === "DUPLICATE")).toHaveLength(2);
      await expectBurstFinalState(8);
    },
    SLOW,
  );

  it(
    "stays consistent across two backend instances (separate queues and connection pools)",
    async () => {
      const secondPrisma = createTestPrisma();
      try {
        const instanceA = service;
        const instanceB = new TelemetryIngestionService(new PrismaTelemetryRepository(secondPrisma));
        const events = burst();

        // Interleave the burst over both instances, and send one event_id to both at once.
        const results = await Promise.all([
          ...events.map((e, i) => (i % 2 === 0 ? instanceA : instanceB).ingest(e)),
          instanceA.ingest({ ...events[0]! }),
          instanceB.ingest({ ...events[0]! }),
        ]);

        const recorded = kinds(results).filter((k) => k === "RECORDED").length;
        expect(recorded).toBe(8);
        expect(kinds(results).filter((k) => k === "DUPLICATE")).toHaveLength(2);
        await expectBurstFinalState(8);
      } finally {
        await secondPrisma.$disconnect();
      }
    },
    SLOW,
  );
});

describe("same-vehicle races across instances (PostgreSQL)", () => {
  it(
    "serializes simultaneous arrive/clear of the same vehicles on two instances",
    async () => {
      const secondPrisma = createTestPrisma();
      try {
        const instanceA = service;
        const instanceB = new TelemetryIngestionService(new PrismaTelemetryRepository(secondPrisma));
        const vehicles = ["r1", "r2", "r3"];
        const results: IngestResult[] = [];

        // For each vehicle: CLEARED (seq 2) starts on B, and ARRIVED (seq 1) starts on A while that
        // transaction is still open. Without a junction lock taken *before* reading the vehicle, the
        // arrival would read the uncommitted state, decide "WAITING" and overwrite the clearance.
        // With the lock, the arrival waits, sees seq 2 and is stale. Every vehicle must end CLEARED.
        for (const v of vehicles) {
          const clear = instanceB.ingest(
            ev({ eventId: `${v}-clear`, vehicleId: v, eventType: "VEHICLE_CLEARED", sequenceNo: 2 }),
          );
          await new Promise((resolve) => setTimeout(resolve, 300));
          const arrive = instanceA.ingest(ev({ eventId: `${v}-arrive`, vehicleId: v, sequenceNo: 1 }));
          results.push(...(await Promise.all([clear, arrive])));
        }

        expect(kinds(results).every((k) => k === "RECORDED")).toBe(true);
        expect(await waitingCount()).toBe(0);
        const rows = await prisma.vehicle.findMany({ where: { vehicleId: { in: vehicles } } });
        expect(rows.map((r) => [r.vehicleId, r.status, r.lastSequenceNo]).sort()).toEqual(
          vehicles.map((v) => [v, "CLEARED", 2]),
        );
        expect(await version()).toBe(6);
      } finally {
        await secondPrisma.$disconnect();
      }
    },
    SLOW,
  );
});

describe("POST /api/telemetry/events (PostgreSQL)", () => {
  it(
    "records over HTTP, then answers a retry as a duplicate",
    async () => {
      const app = createApp({ corsOrigins: [], checkDatabase: async () => {}, apiRouters: [telemetryRouter(service)] });
      const body = {
        event_id: "http-1",
        junction_id: "junction-a",
        vehicle_id: "truck-9",
        vehicle_type: "TRUCK",
        direction: "WEST",
        event_type: "VEHICLE_ARRIVED",
        sequence_no: 1,
        timestamp: "2026-01-01T08:00:00.000Z",
      };

      const first = await request(app).post("/api/telemetry/events").send(body);
      expect(first.status).toBe(201);
      expect(first.body.queues.WEST.total).toBe(1);

      const retry = await request(app).post("/api/telemetry/events").send(body);
      expect(retry.status).toBe(200);
      expect(retry.body.duplicate).toBe(true);

      const missing = await request(app)
        .post("/api/telemetry/events")
        .send({ ...body, event_id: "http-2", junction_id: "nope" });
      expect(missing.status).toBe(404);
    },
    SLOW,
  );
});
