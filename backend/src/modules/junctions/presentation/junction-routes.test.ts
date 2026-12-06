import request from "supertest";
import { describe, expect, it } from "vitest";
import { createApp } from "../../../app.js";
import { emptyQueueSnapshot } from "../../telemetry/index.js";
import { JunctionService, type JunctionRepository, type JunctionView, type NewJunction } from "../application/junction-service.js";
import { junctionRouter } from "./junction-routes.js";

const T = new Date("2026-01-01T08:00:00.000Z");

function view(id: string, name = "Junction"): JunctionView {
  const red = { desired: "RED" as const, actual: null, actualConfirmedAt: null };
  return {
    id,
    name,
    mode: "AUTOMATIC",
    controllerStatus: "UNKNOWN",
    aspect: { stage: "ALL_RED", phase: null },
    waitingVehicles: 0,
    version: 0,
    createdAt: T,
    updatedAt: T,
    config: { minGreenSeconds: 10, starvationThresholdSeconds: 60, manualOverrideSeconds: 120, commandTimeoutSeconds: 5 },
    aspectSince: T,
    targetPhase: null,
    nextEvaluationAt: null,
    signals: { NORTH: red, SOUTH: red, EAST: red, WEST: red },
    queues: emptyQueueSnapshot(),
    pendingCommand: null,
    degradedReason: null,
    waiting: [],
    manual: null,
  };
}

function setup() {
  const store = new Map<string, JunctionView>([["junction-a", view("junction-a", "Junction A")]]);
  const created: NewJunction[] = [];
  const pokes: string[] = [];
  const repository: JunctionRepository = {
    create: async (input) => {
      if (store.has(input.id)) return null;
      created.push(input);
      store.set(input.id, view(input.id, input.name));
      return store.get(input.id)!;
    },
    list: async () => [...store.values()],
    view: async (id) => store.get(id) ?? null,
    version: async (id) => store.get(id)?.version ?? null,
  };
  const app = createApp({
    corsOrigins: [],
    checkDatabase: async () => {},
    apiRouters: [junctionRouter(new JunctionService(repository, (id) => pokes.push(id)))],
  });
  return { app, created, pokes };
}

describe("junction routes", () => {
  it("POST /api/junctions creates a junction (201, Location) and starts its controller sync", async () => {
    const { app, created, pokes } = setup();
    const res = await request(app)
      .post("/api/junctions")
      .send({ id: "bay-7", name: "Bay 7", min_green_seconds: 15, command_timeout_seconds: 3 });
    expect(res.status).toBe(201);
    expect(res.headers.location).toBe("/api/junctions/bay-7");
    expect(res.body).toMatchObject({ id: "bay-7", name: "Bay 7", mode: "AUTOMATIC", controller: { status: "UNKNOWN" } });
    expect(created[0]).toMatchObject({ id: "bay-7", minGreenSeconds: 15, commandTimeoutSeconds: 3 });
    expect(pokes).toEqual(["bay-7"]);
  });

  it("returns 409 for an existing id", async () => {
    const res = await request(setup().app).post("/api/junctions").send({ id: "junction-a", name: "Again" });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("JUNCTION_EXISTS");
  });

  it.each([
    ["an id with spaces", { id: "bay 7", name: "Bay 7" }],
    ["an upper-case id", { id: "Bay-7", name: "Bay 7" }],
    ["a one-character id", { id: "b", name: "Bay" }],
    ["a missing name", { id: "bay-7" }],
    ["a zero minimum green", { id: "bay-7", name: "Bay 7", min_green_seconds: 0 }],
    ["a fractional timeout", { id: "bay-7", name: "Bay 7", command_timeout_seconds: 2.5 }],
    ["an attempt to set signal state", { id: "bay-7", name: "Bay 7", mode: "MANUAL" }],
  ])("rejects %s with 400", async (_label, body) => {
    const { app, created } = setup();
    const res = await request(app).post("/api/junctions").send(body);
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("VALIDATION_ERROR");
    expect(created).toHaveLength(0);
  });

  it("GET /api/junctions lists junctions", async () => {
    const res = await request(setup().app).get("/api/junctions");
    expect(res.status).toBe(200);
    expect(res.body.items).toEqual([
      expect.objectContaining({ id: "junction-a", name: "Junction A", waiting_vehicles: 0, controller_status: "UNKNOWN" }),
    ]);
  });

  it("GET /api/junctions/:id returns the full state, and 404 for an unknown junction", async () => {
    const { app } = setup();
    const ok = await request(app).get("/api/junctions/junction-a");
    expect(ok.status).toBe(200);
    expect(ok.body.signals.NORTH).toEqual({ desired: "RED", actual: null, actual_confirmed_at: null });
    expect(ok.body.config).toMatchObject({ yellow_seconds: 5, all_red_seconds: 2 });
    expect(ok.body.queues.EAST.total).toBe(0);

    const missing = await request(app).get("/api/junctions/nowhere");
    expect(missing.status).toBe(404);
    expect(missing.body.error.code).toBe("JUNCTION_NOT_FOUND");
  });
});
