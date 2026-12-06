import request from "supertest";
import { describe, expect, it } from "vitest";
import { createApp } from "../../../app.js";
import {
  TelemetryIngestionService,
  type IngestResult,
  type TelemetryRepository,
} from "../application/ingest-telemetry-event.js";
import { emptyQueueSnapshot, type TelemetryEvent } from "../domain/telemetry.js";
import { telemetryRouter } from "./telemetry-routes.js";

/** Fake repository: records what it received and returns a scripted result. */
function appWith(result: (event: TelemetryEvent) => IngestResult) {
  const received: TelemetryEvent[] = [];
  const repository: TelemetryRepository = {
    record: async (event) => {
      received.push(event);
      return result(event);
    },
  };
  const app = createApp({
    corsOrigins: [],
    checkDatabase: async () => {},
    apiRouters: [telemetryRouter(new TelemetryIngestionService(repository))],
  });
  return { app, received };
}

const valid = {
  event_id: "evt-1",
  junction_id: "junction-a",
  vehicle_id: "truck-7",
  vehicle_type: "TRUCK",
  direction: "NORTH",
  event_type: "VEHICLE_ARRIVED",
  sequence_no: 1,
  timestamp: "2026-01-01T08:00:00.000Z",
};

const recorded = (event: TelemetryEvent): IngestResult => ({
  kind: "RECORDED",
  eventId: event.eventId,
  outcome: "APPLIED",
  note: "vehicle joined the NORTH queue",
  queues: emptyQueueSnapshot(),
  junctionVersion: 3,
});

describe("POST /api/telemetry/events", () => {
  it("maps a valid payload to a domain event and returns 201", async () => {
    const { app, received } = appWith(recorded);
    const res = await request(app).post("/api/telemetry/events").send(valid);

    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ event_id: "evt-1", duplicate: false, outcome: "APPLIED", junction_version: 3 });
    expect(res.body.queues.NORTH).toEqual({
      total: 0,
      by_type: { EMERGENCY: 0, TRUCK: 0, FORKLIFT: 0, EMPLOYEE_VEHICLE: 0 },
      oldest_arrived_at: null,
    });
    expect(received).toEqual([
      {
        eventId: "evt-1",
        junctionId: "junction-a",
        vehicleId: "truck-7",
        vehicleType: "TRUCK",
        direction: "NORTH",
        eventType: "VEHICLE_ARRIVED",
        sequenceNo: 1,
        occurredAt: new Date("2026-01-01T08:00:00.000Z"),
      },
    ]);
  });

  it("returns 200 with duplicate=true for a repeated event", async () => {
    const { app } = appWith((e) => ({ kind: "DUPLICATE", eventId: e.eventId, outcome: "APPLIED", note: null }));
    const res = await request(app).post("/api/telemetry/events").send(valid);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ event_id: "evt-1", duplicate: true, outcome: "APPLIED", note: null });
  });

  it("returns 409 when an event_id is reused for a different event", async () => {
    const { app } = appWith((e) => ({ kind: "EVENT_ID_CONFLICT", eventId: e.eventId }));
    const res = await request(app).post("/api/telemetry/events").send(valid);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("EVENT_ID_CONFLICT");
  });

  it("returns 404 for an unknown junction", async () => {
    const { app } = appWith((e) => ({ kind: "JUNCTION_NOT_FOUND", junctionId: e.junctionId }));
    const res = await request(app).post("/api/telemetry/events").send(valid);
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe("JUNCTION_NOT_FOUND");
  });

  const invalid: Array<[string, Record<string, unknown>]> = [
    ["missing event_id", { ...valid, event_id: undefined }],
    ["empty vehicle_id", { ...valid, vehicle_id: "  " }],
    ["unknown vehicle_type", { ...valid, vehicle_type: "BICYCLE" }],
    ["lower-case direction", { ...valid, direction: "north" }],
    ["unknown event_type", { ...valid, event_type: "VEHICLE_PARKED" }],
    ["negative sequence_no", { ...valid, sequence_no: -1 }],
    ["fractional sequence_no", { ...valid, sequence_no: 1.5 }],
    ["string sequence_no", { ...valid, sequence_no: "1" }],
    ["sequence_no beyond INTEGER", { ...valid, sequence_no: 2_147_483_648 }],
    ["timestamp without timezone", { ...valid, timestamp: "2026-01-01T08:00:00" }],
    ["non-date timestamp", { ...valid, timestamp: "yesterday" }],
    ["timestamp far in the future", { ...valid, timestamp: new Date(Date.now() + 3_600_000).toISOString() }],
    ["unexpected field", { ...valid, signal_state: "GREEN" }],
  ];

  it.each(invalid)("rejects %s with 400 and does not reach the repository", async (_name, body) => {
    const { app, received } = appWith(recorded);
    const res = await request(app).post("/api/telemetry/events").send(body);
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("VALIDATION_ERROR");
    expect(res.body.error.details.length).toBeGreaterThan(0);
    expect(received).toHaveLength(0);
  });

  it("rejects a non-object body", async () => {
    const { app } = appWith(recorded);
    const res = await request(app).post("/api/telemetry/events").send([valid]);
    expect(res.status).toBe(400);
  });
});
