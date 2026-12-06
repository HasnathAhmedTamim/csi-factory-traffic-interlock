import type { PrismaClient } from "@prisma/client";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../../src/app.js";
import { createJunction } from "../../src/modules/junctions/infrastructure/prisma-junction-repository.js";
import {
  PrismaTelemetryRepository,
  TelemetryIngestionService,
  type VehicleType,
} from "../../src/modules/telemetry/index.js";
import {
  JunctionControlService,
  PrismaJunctionControlRepository,
  commandRouter,
  findSignalConflict,
  type CommandResult,
  type Direction,
} from "../../src/modules/traffic-control/index.js";
import { KeyedSerialQueue } from "../../src/shared/application/keyed-serial-queue.js";
import { createTestPrisma, truncateAll } from "../helpers/test-prisma.js";

const SLOW = 240_000;
const J = "junction-a";

let prisma: PrismaClient;
let now: number;
const clock = () => new Date(now);
let control: JunctionControlService;
let telemetry: TelemetryIngestionService;
let seq = 0;

function makeServices(db: PrismaClient) {
  const queue = new KeyedSerialQueue();
  return {
    control: new JunctionControlService(new PrismaJunctionControlRepository(db), queue, clock, () => {}),
    telemetry: new TelemetryIngestionService(new PrismaTelemetryRepository(db), queue),
  };
}

beforeAll(() => {
  prisma = createTestPrisma();
  ({ control, telemetry } = makeServices(prisma));
});

afterAll(async () => {
  await prisma.$disconnect();
});

beforeEach(async () => {
  await truncateAll(prisma);
  await createJunction(prisma, { id: J, name: "Junction A" });
  // The test controls time. ALL_RED has been shown for 10 s at the start of each test.
  now = Date.now();
  await prisma.junction.update({
    where: { id: J },
    data: { aspectSince: new Date(now - 10_000), controllerStatus: "ONLINE" },
  });
  await prisma.approach.updateMany({ where: { junctionId: J }, data: { actualState: "RED", actualConfirmedAt: new Date(now) } });
});

/** An instantly acknowledging controller: ACKs whatever command is pending. */
async function settle() {
  for (let i = 0; i < 3; i++) {
    const pending = await prisma.controllerCommand.findFirst({ where: { junctionId: J, status: "PENDING" } });
    if (!pending) return;
    await control.handleControllerResponse({ commandId: pending.id, status: "ACK" });
  }
}

async function submit(...args: Parameters<JunctionControlService["submitCommand"]>) {
  const result = await control.submitCommand(...args);
  await settle();
  return result;
}

async function arrive(vehicleId: string, direction: Direction, vehicleType: VehicleType = "TRUCK") {
  seq++;
  await telemetry.ingest({
    eventId: `ev-${seq}`,
    junctionId: J,
    vehicleId,
    vehicleType,
    direction,
    eventType: "VEHICLE_ARRIVED",
    sequenceNo: 1,
    occurredAt: clock(),
  });
}

async function clear(vehicleId: string, direction: Direction) {
  seq++;
  await telemetry.ingest({
    eventId: `ev-${seq}`,
    junctionId: J,
    vehicleId,
    vehicleType: "TRUCK",
    direction,
    eventType: "VEHICLE_CLEARED",
    sequenceNo: 2,
    occurredAt: clock(),
  });
}

/** Moves the test clock forward, evaluates the junction and lets the controller acknowledge. */
async function tick(seconds: number) {
  now += seconds * 1000;
  const result = await control.evaluate(J);
  await settle();
  return result;
}

async function actualMap() {
  const rows = await prisma.approach.findMany({ where: { junctionId: J } });
  return Object.fromEntries(rows.map((r) => [r.direction, r.actualState]));
}

async function desired() {
  const rows = await prisma.approach.findMany({ where: { junctionId: J } });
  return Object.fromEntries(rows.map((r) => [r.direction, r.desiredState]));
}


const junction = () => prisma.junction.findUniqueOrThrow({ where: { id: J } });
const NS_GREEN = { NORTH: "GREEN", SOUTH: "GREEN", EAST: "RED", WEST: "RED" };
const NS_YELLOW = { NORTH: "YELLOW", SOUTH: "YELLOW", EAST: "RED", WEST: "RED" };
const EW_GREEN = { NORTH: "RED", SOUTH: "RED", EAST: "GREEN", WEST: "GREEN" };
const ALL_RED = { NORTH: "RED", SOUTH: "RED", EAST: "RED", WEST: "RED" };

describe("automatic scheduling with persisted, non-blocking transitions", () => {
  it(
    "serves demand, holds minimum GREEN, and changes phase only via YELLOW 5 s and ALL_RED 2 s",
    async () => {
      await arrive("t1", "NORTH");
      await control.evaluate(J);
      expect(await desired()).toEqual(NS_GREEN);
      expect(await actualMap()).toEqual(ALL_RED); // a command is not proof of execution
      await settle();
      expect(await actualMap()).toEqual(NS_GREEN); // confirmed by the controller ACK
      expect(await prisma.phaseTransition.count({ where: { status: "COMPLETED", toPhase: "NORTH_SOUTH" } })).toBe(1);

      // Competing demand during the minimum GREEN: no change, but a timer is persisted.
      await arrive("e1", "EAST");
      expect((await tick(1)).kind === "EVALUATED" && (await desired())).toEqual(NS_GREEN);
      expect((await junction()).nextEvaluationAt).toEqual(new Date(now + 9_000));

      // NORTH clears; once the minimum GREEN has passed, EAST_WEST wins on score.
      await clear("t1", "NORTH");
      await tick(9);
      expect(await desired()).toEqual(NS_YELLOW);
      const transition = await prisma.phaseTransition.findFirstOrThrow({ where: { status: "IN_PROGRESS" } });
      expect(transition).toMatchObject({ fromPhase: "NORTH_SOUTH", toPhase: "EAST_WEST", stage: "YELLOW" });
      expect(transition.stageDueAt).toEqual(new Date(now + 5_000));
      expect((await junction()).nextEvaluationAt).toEqual(new Date(now + 5_000));

      await tick(4.9);
      expect(await desired()).toEqual(NS_YELLOW); // YELLOW is never cut short
      await tick(0.1);
      expect(await desired()).toEqual(ALL_RED);
      await tick(1.9);
      expect(await desired()).toEqual(ALL_RED);
      await tick(0.1);
      expect(await desired()).toEqual(EW_GREEN);

      expect(await prisma.phaseTransition.count({ where: { status: "IN_PROGRESS" } })).toBe(0);
      const audit = await prisma.auditLog.findMany({ where: { junctionId: J }, orderBy: { id: "asc" } });
      expect(audit.map((a) => a.eventType)).toEqual(
        expect.arrayContaining(["TRANSITION_STARTED", "TRANSITION_STAGE_CHANGED", "TRANSITION_COMPLETED"]),
      );
    },
    SLOW,
  );

  it(
    "another instance picks up a persisted timer (found by polling)",
    async () => {
      await arrive("t1", "NORTH");
      await tick(0); // GREEN NS
      await prisma.junction.update({ where: { id: J }, data: { aspectSince: new Date(now - 60_000) } });
      await arrive("e1", "EAST");
      await clear("t1", "NORTH");
      await tick(0); // → YELLOW NS
      expect(await desired()).toEqual(NS_YELLOW);

      // A second instance with no in-memory state.
      const restarted = makeServices(prisma).control;
      const repo = new PrismaJunctionControlRepository(prisma);
      now += 4_000;
      expect(await repo.findDueJunctionIds(clock())).toEqual([]);
      now += 1_000;
      expect(await repo.findDueJunctionIds(clock())).toEqual([J]);
      await restarted.evaluate(J);
      expect(await desired()).toEqual(ALL_RED);
    },
    SLOW,
  );
});

describe("emergency pre-emption and manual override", () => {
  it(
    "an emergency during MANUAL supersedes the override, clears via YELLOW/ALL_RED, then returns to AUTOMATIC",
    async () => {
      const manual = await submit(J, { type: "MANUAL_GREEN_REQUEST", phase: "NORTH_SOUTH" });
      expect(manual.kind).toBe("ACCEPTED");
      expect(await desired()).toEqual(NS_GREEN); // ALL_RED had been held, so GREEN immediately
      expect((await junction()).mode).toBe("MANUAL");

      await arrive("amb-1", "EAST", "EMERGENCY");
      await tick(0);
      expect((await junction()).mode).toBe("EMERGENCY");
      expect(await desired()).toEqual(NS_YELLOW);
      const manualRow = await prisma.operatorCommand.findFirstOrThrow({ where: { type: "MANUAL_GREEN_REQUEST" } });
      expect(manualRow.status).toBe("SUPERSEDED");
      expect(await prisma.auditLog.count({ where: { eventType: "EMERGENCY_PREEMPTION" } })).toBeGreaterThan(0);

      const rejected = await submit(J, { type: "MANUAL_GREEN_REQUEST", phase: "NORTH_SOUTH" });
      expect(rejected).toMatchObject({ kind: "REJECTED", code: "EMERGENCY_ACTIVE" });

      await tick(5);
      expect(await desired()).toEqual(ALL_RED);
      await tick(2);
      expect(await desired()).toEqual(EW_GREEN);

      await clear("amb-1", "EAST");
      await tick(0);
      expect((await junction()).mode).toBe("AUTOMATIC");
      expect((await junction()).manualPhase).toBeNull();
    },
    SLOW,
  );

  it(
    "a manual override expires back to AUTOMATIC",
    async () => {
      await submit(J, { type: "MANUAL_GREEN_REQUEST", phase: "EAST_WEST" });
      expect(await desired()).toEqual(EW_GREEN);
      const j = await junction();
      expect(j.manualExpiresAt).toEqual(new Date(now + 120_000));
      expect(j.nextEvaluationAt).toEqual(new Date(now + 120_000));

      await tick(119);
      expect((await junction()).mode).toBe("MANUAL");
      await tick(1);
      expect((await junction()).mode).toBe("AUTOMATIC");
      expect((await prisma.operatorCommand.findFirstOrThrow()).status).toBe("EXPIRED");
      expect(await prisma.auditLog.count({ where: { eventType: "MANUAL_OVERRIDE_EXPIRED" } })).toBe(1);
    },
    SLOW,
  );
});

describe("conflicting operator commands", () => {
  it(
    "rejects a conflicting request during a transition and records it",
    async () => {
      await arrive("t1", "NORTH");
      await tick(0); // GREEN NS, AUTOMATIC

      expect((await submit(J, { type: "MANUAL_GREEN_REQUEST", phase: "EAST_WEST" })).kind).toBe("ACCEPTED");
      expect(await desired()).toEqual(NS_YELLOW); // the first safe step was applied at once

      const conflicting = await submit(J, { type: "MANUAL_GREEN_REQUEST", phase: "NORTH_SOUTH" });
      expect(conflicting).toMatchObject({ kind: "REJECTED", code: "TRANSITION_IN_PROGRESS" });
      const same = await submit(J, { type: "MANUAL_GREEN_REQUEST", phase: "EAST_WEST" });
      expect(same.kind).toBe("ACCEPTED");

      const rows = await prisma.operatorCommand.findMany({ orderBy: { createdAt: "asc" } });
      expect(rows.map((r) => r.status)).toEqual(["SUPERSEDED", "REJECTED", "ACCEPTED"]);
      expect(await prisma.auditLog.count({ where: { eventType: "OPERATOR_COMMAND_REJECTED" } })).toBe(1);
    },
    SLOW,
  );

  it(
    "serializes simultaneous conflicting requests from two backend instances",
    async () => {
      await arrive("t1", "NORTH");
      await tick(0); // GREEN NS at rest
      const other = createTestPrisma();
      try {
        const instanceB = makeServices(other).control;
        const [a, b] = await Promise.all([
          control.submitCommand(J, { type: "MANUAL_GREEN_REQUEST", phase: "EAST_WEST" }),
          instanceB.submitCommand(J, { type: "MANUAL_GREEN_REQUEST", phase: "NORTH_SOUTH" }),
        ]);
        const results: Array<[CommandResult, string]> = [
          [a, "EAST_WEST"],
          [b, "NORTH_SOUTH"],
        ];
        // Either order is valid; the junction must end targeting the last accepted request.
        const accepted = results.filter(([r]) => r.kind === "ACCEPTED");
        expect(accepted.length).toBeGreaterThanOrEqual(1);
        const rows = await prisma.operatorCommand.findMany({ orderBy: { createdAt: "asc" } });
        expect(rows).toHaveLength(2);
        const lastAccepted = rows.filter((r) => r.status !== "REJECTED").at(-1)!;
        expect((await junction()).targetPhase).toBe(lastAccepted.requestedPhase);
        expect(findSignalConflict((await desired()) as never)).toBeNull();
        expect(await prisma.phaseTransition.count({ where: { status: "IN_PROGRESS" } })).toBeLessThanOrEqual(1);
      } finally {
        await other.$disconnect();
      }
    },
    SLOW,
  );

  it(
    "makes commands idempotent by request_id, also across instances",
    async () => {
      const first = await submit(J, { type: "MANUAL_GREEN_REQUEST", phase: "EAST_WEST" }, "req-1");
      const retry = await submit(J, { type: "MANUAL_GREEN_REQUEST", phase: "EAST_WEST" }, "req-1");
      expect(first).toMatchObject({ kind: "ACCEPTED", replayed: false });
      expect(retry).toMatchObject({ kind: "ACCEPTED", replayed: true });
      expect(retry.kind === "ACCEPTED" && first.kind === "ACCEPTED" && retry.commandId === first.commandId).toBe(true);

      const other = createTestPrisma();
      try {
        const instanceB = makeServices(other).control;
        const [x, y] = await Promise.all([
          control.submitCommand(J, { type: "RETURN_TO_AUTOMATIC" }, "req-2"),
          instanceB.submitCommand(J, { type: "RETURN_TO_AUTOMATIC" }, "req-2"),
        ]);
        expect(x.kind === "ACCEPTED" && y.kind === "ACCEPTED" && x.commandId === y.commandId).toBe(true);
        expect([x, y].filter((r) => r.kind === "ACCEPTED" && r.replayed)).toHaveLength(1);
      } finally {
        await other.$disconnect();
      }
      expect(await prisma.operatorCommand.count()).toBe(2);
    },
    SLOW,
  );
});

describe("POST /api/junctions/:id/commands", () => {
  it(
    "accepts intents with 202, rejects raw state writes with 400 and conflicts with 409",
    async () => {
      const app = createApp({ corsOrigins: [], checkDatabase: async () => {}, apiRouters: [commandRouter(control)] });
      const url = `/api/junctions/${J}/commands`;

      const accepted = await request(app).post(url).send({ type: "MANUAL_GREEN_REQUEST", direction: "EAST" });
      expect(accepted.status).toBe(202);
      expect(accepted.body).toMatchObject({ status: "ACCEPTED", type: "MANUAL_GREEN_REQUEST" });
      expect(accepted.body.junction).toMatchObject({ mode: "MANUAL", target_phase: "EAST_WEST" });

      for (const body of [
        { type: "SET_SIGNALS", signals: { NORTH: "GREEN", EAST: "GREEN" } },
        { type: "MANUAL_GREEN_REQUEST", phase: "NORTH_SOUTH", desired_state: "GREEN" },
        { type: "MANUAL_GREEN_REQUEST" },
        { type: "MANUAL_GREEN_REQUEST", phase: "NORTH_SOUTH", direction: "EAST" },
        { type: "MANUAL_GREEN_REQUEST", phase: "DIAGONAL" },
      ]) {
        const res = await request(app).post(url).send(body);
        expect(res.status, JSON.stringify(body)).toBe(400);
      }

      expect((await request(app).post(`/api/junctions/nope/commands`).send({ type: "RETURN_TO_AUTOMATIC" })).status).toBe(404);

      await arrive("amb", "NORTH", "EMERGENCY");
      await tick(0);
      const conflict = await request(app).post(url).send({ type: "RETURN_TO_AUTOMATIC" });
      expect(conflict.status).toBe(409);
      expect(conflict.body.error.code).toBe("EMERGENCY_ACTIVE");
    },
    SLOW,
  );
});
