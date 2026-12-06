import type { PrismaClient } from "@prisma/client";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createSystem, type System } from "../../src/composition.js";
import { createJunction, type toJunctionDto } from "../../src/modules/junctions/index.js";
import { createTestPrisma, truncateAll } from "../helpers/test-prisma.js";

const SLOW = 240_000;
const J = "junction-a";

let prisma: PrismaClient;
let system: System;
let seq = 0;

type JunctionBody = ReturnType<typeof toJunctionDto>;

beforeAll(() => {
  prisma = createTestPrisma();
  system = createSystem({ prisma, corsOrigins: [], plcAckDelayMs: 0, stream: { debounceMs: 50, pollMs: 1_000 }, logError: () => {} });
});

afterAll(async () => {
  system.control.stop();
  await system.control.drain();
  await prisma.$disconnect();
});

beforeEach(async () => {
  // The timer loop and the simulated PLC run for real: let the previous test's work finish
  // before emptying the tables (TRUNCATE would otherwise deadlock with in-flight transactions).
  system.control.stop();
  for (let i = 0; i < 3; i++) {
    await system.control.drain();
    await new Promise((r) => setTimeout(r, 100)); // PLC responses are scheduled with setTimeout
  }
  await truncateAll(prisma);
  await createJunction(prisma, { id: J, name: "Junction A" });
  system.control.start(250);
});

function telemetry(vehicleId: string, direction: string, eventType = "VEHICLE_ARRIVED", vehicleType = "TRUCK") {
  seq++;
  return {
    event_id: `api-${seq}-${Date.now()}`,
    junction_id: J,
    vehicle_id: vehicleId,
    vehicle_type: vehicleType,
    direction,
    event_type: eventType,
    sequence_no: eventType === "VEHICLE_ARRIVED" ? 1 : 2,
    timestamp: new Date().toISOString(),
  };
}

/** Polls GET /api/junctions/:id until `predicate` holds (the timer loop and the PLC run for real). */
async function until(id: string, predicate: (body: JunctionBody) => boolean, timeoutMs = 90_000) {
  const start = Date.now();
  for (;;) {
    const res = await request(system.app).get(`/api/junctions/${id}`);
    if (predicate(res.body as JunctionBody)) return res.body as JunctionBody;
    if (Date.now() - start > timeoutMs) throw new Error(`condition not met; last state ${JSON.stringify(res.body).slice(0, 400)}`);
    await new Promise((r) => setTimeout(r, 300));
  }
}

const actualOf = (body: JunctionBody) => Object.fromEntries(Object.entries(body.signals).map(([d, s]) => [d, s.actual]));

describe("junction API", () => {
  it(
    "creates a junction that synchronises with its controller before anything else",
    async () => {
      const created = await request(system.app)
        .post("/api/junctions")
        .send({ id: "bay-7", name: "Bay 7", min_green_seconds: 12 });
      expect(created.status).toBe(201);
      expect(created.body).toMatchObject({
        id: "bay-7",
        mode: "AUTOMATIC",
        controller: { status: "UNKNOWN" },
        config: { min_green_seconds: 12, starvation_threshold_seconds: 60, yellow_seconds: 5, all_red_seconds: 2 },
        aspect: { stage: "ALL_RED", phase: null },
      });
      expect(actualOf(created.body)).toEqual({ NORTH: null, SOUTH: null, EAST: null, WEST: null });

      // The creation pokes the controller sync; the simulated PLC acknowledges ALL_RED.
      const synced = await until("bay-7", (b) => b.controller.status === "ONLINE" && !b.controller.pending_command);
      expect(actualOf(synced)).toEqual({ NORTH: "RED", SOUTH: "RED", EAST: "RED", WEST: "RED" });

      expect((await request(system.app).post("/api/junctions").send({ id: "bay-7", name: "Again" })).status).toBe(409);

      const list = await request(system.app).get("/api/junctions");
      expect(list.body.items.map((j: { id: string }) => j.id)).toEqual([J, "bay-7"]);
    },
    SLOW,
  );

  it(
    "reports queues, desired vs actual signals and the pending controller command",
    async () => {
      system.plc.setMode(J, "MANUAL"); // keep the command pending so it can be observed
      try {
        for (const [v, d, type] of [
          ["t1", "NORTH", "TRUCK"],
          ["f1", "NORTH", "FORKLIFT"],
          ["c1", "EAST", "EMPLOYEE_VEHICLE"],
        ] as const) {
          expect((await request(system.app).post("/api/telemetry/events").send(telemetry(v, d, "VEHICLE_ARRIVED", type))).status).toBe(201);
        }
        const body = await until(J, (b) => b.controller.pending_command !== null);
        expect(body.waiting_vehicles).toBe(3);
        expect(body.queues.NORTH).toMatchObject({ total: 2, by_type: { TRUCK: 1, FORKLIFT: 1 } });
        expect(body.queues.EAST.total).toBe(1);
        // Waiting vehicles (oldest first) carry what a clearance needs: id and last sequence_no.
        expect(body.waiting.map((v) => [v.vehicle_id, v.vehicle_type, v.direction, v.last_sequence_no])).toEqual([
          ["t1", "TRUCK", "NORTH", 1],
          ["f1", "FORKLIFT", "NORTH", 1],
          ["c1", "EMPLOYEE_VEHICLE", "EAST", 1],
        ]);
        expect(body.controller.pending_command!.target_signals).toEqual({ NORTH: "RED", SOUTH: "RED", EAST: "RED", WEST: "RED" });
        const pendingCommand = body.controller.pending_command!;
        expect(Date.parse(pendingCommand.timeout_at!)).toBeGreaterThan(Date.parse(pendingCommand.sent_at!));
        expect(actualOf(body)).toEqual({ NORTH: null, SOUTH: null, EAST: null, WEST: null }); // not confirmed yet
      } finally {
        system.plc.setMode(J, "AUTO_ACK");
      }
    },
    SLOW,
  );
});

describe("audit history API", () => {
  it(
    "filters by event type, direction and mode, and pages newest first",
    async () => {
      await request(system.app).post("/api/telemetry/events").send(telemetry("n1", "NORTH"));
      await request(system.app).post("/api/telemetry/events").send(telemetry("e1", "EAST"));
      await request(system.app).post("/api/telemetry/events").send(telemetry("e2", "EAST"));
      await request(system.app).post(`/api/junctions/${J}/commands`).send({ type: "RETURN_TO_AUTOMATIC" });

      const url = `/api/junctions/${J}/history`;
      const east = await request(system.app).get(`${url}?event_type=TELEMETRY_APPLIED&direction=EAST`);
      expect(east.status).toBe(200);
      expect(east.body.items).toHaveLength(2);
      expect(east.body.items.every((i: { direction: string }) => i.direction === "EAST")).toBe(true);

      const commands = await request(system.app).get(`${url}?event_type=OPERATOR_COMMAND_ACCEPTED,JUNCTION_CREATED&mode=AUTOMATIC`);
      expect(commands.body.items.map((i: { event_type: string }) => i.event_type).sort()).toEqual([
        "JUNCTION_CREATED",
        "OPERATOR_COMMAND_ACCEPTED",
      ]);

      // Pagination: newest first, stable cursor, no overlaps.
      const page1 = await request(system.app).get(`${url}?event_type=TELEMETRY_APPLIED&limit=2`);
      const page2 = await request(system.app).get(`${url}?event_type=TELEMETRY_APPLIED&limit=2&before_id=${page1.body.next_before_id}`);
      const ids = [...page1.body.items, ...page2.body.items].map((i: { id: string }) => BigInt(i.id));
      expect(ids).toHaveLength(3);
      expect([...ids].sort((a, b) => (a > b ? -1 : 1))).toEqual(ids);
      expect(page2.body.next_before_id).toBeNull();

      expect((await request(system.app).get(`/api/junctions/nowhere/history`)).status).toBe(404);
      expect((await request(system.app).get(`${url}?event_type=NOPE`)).status).toBe(400);
    },
    SLOW,
  );
});

describe("SSE stream", () => {
  it(
    "pushes the junction state on connect and after telemetry, signal steps and controller ACKs",
    async () => {
      const server: Server = createServer(system.app).listen(0);
      const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      const abort = new AbortController();
      const events: JunctionBody[] = [];
      try {
        const res = await fetch(`${base}/api/junctions/${J}/stream`, { signal: abort.signal });
        expect(res.status).toBe(200);
        expect(res.headers.get("content-type")).toMatch(/^text\/event-stream/);
        void (async () => {
          let buffer = "";
          const decoder = new TextDecoder();
          try {
            for await (const chunk of res.body!) {
              buffer += decoder.decode(chunk as Uint8Array, { stream: true });
              let end: number;
              while ((end = buffer.indexOf("\n\n")) >= 0) {
                const block = buffer.slice(0, end);
                buffer = buffer.slice(end + 2);
                const data = /^event: junction\ndata: (.*)$/m.exec(block)?.[1];
                if (data) events.push(JSON.parse(data) as JunctionBody);
              }
            }
          } catch {
            // aborted
          }
        })();
        const waitFor = async (predicate: (e: JunctionBody) => boolean) => {
          const start = Date.now();
          while (!events.some(predicate)) {
            if (Date.now() - start > 120_000) throw new Error(`no matching event among ${events.length}`);
            await new Promise((r) => setTimeout(r, 100));
          }
          return events.find(predicate)!;
        };

        const first = await waitFor(() => true);
        expect(first).toMatchObject({ id: J, waiting_vehicles: 0 });

        await fetch(`${base}/api/telemetry/events`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(telemetry("t1", "NORTH")),
        });
        await waitFor((e) => e.waiting_vehicles === 1);
        // Sync ALL_RED, wait 2 s, GREEN commanded and acknowledged: all pushed without polling the API.
        const green = await waitFor((e) => e.signals.NORTH.actual === "GREEN");
        expect(green.signals.NORTH.desired).toBe("GREEN");
        expect(green.signals.EAST.actual).toBe("RED");
        const versions = events.map((e) => e.version);
        expect([...versions].sort((a, b) => a - b)).toEqual(versions); // pushed in order, never stale
      } finally {
        abort.abort();
        server.closeAllConnections();
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    },
    SLOW,
  );
});
