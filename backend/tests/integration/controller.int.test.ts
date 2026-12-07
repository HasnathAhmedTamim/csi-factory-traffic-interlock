import type { PrismaClient } from "@prisma/client";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../../src/app.js";
import { SimulatedPlc, controllerRouter } from "../../src/modules/controller/index.js";
import { createJunction } from "../../src/modules/junctions/infrastructure/prisma-junction-repository.js";
import { PrismaTelemetryRepository, TelemetryIngestionService } from "../../src/modules/telemetry/index.js";
import {
  JunctionControlService,
  PrismaJunctionControlRepository,
  RECOVERY_REASON,
  type Direction,
  type VehicleType,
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
  now = Date.now();
  await prisma.junction.update({ where: { id: J }, data: { aspectSince: new Date(now - 10_000) } });
});

async function arrive(vehicleId: string, direction: Direction, vehicleType: VehicleType = "TRUCK") {
  seq++;
  await telemetry.ingest({
    eventId: `ctl-${seq}`,
    junctionId: J,
    vehicleId,
    vehicleType,
    direction,
    eventType: "VEHICLE_ARRIVED",
    sequenceNo: 1,
    occurredAt: clock(),
  });
}

const pending = () => prisma.controllerCommand.findFirst({ where: { junctionId: J, status: "PENDING" } });
const junction = () => prisma.junction.findUniqueOrThrow({ where: { id: J } });
async function signals() {
  const rows = await prisma.approach.findMany({ where: { junctionId: J } });
  return {
    desired: Object.fromEntries(rows.map((r) => [r.direction, r.desiredState])),
    actual: Object.fromEntries(rows.map((r) => [r.direction, r.actualState])),
  };
}
async function respond(status: "ACK" | "NACK" | "OFFLINE", reported?: Record<Direction, "RED" | "YELLOW" | "GREEN">) {
  const p = await pending();
  if (!p) throw new Error("no pending command");
  return { id: p.id, result: await control.handleControllerResponse({ commandId: p.id, status, reported }) };
}
async function tick(seconds: number) {
  now += seconds * 1000;
  return control.evaluate(J);
}

const ALL_RED = { NORTH: "RED", SOUTH: "RED", EAST: "RED", WEST: "RED" };
const UNVERIFIED = { NORTH: null, SOUTH: null, EAST: null, WEST: null };
const NS_GREEN = { NORTH: "GREEN", SOUTH: "GREEN", EAST: "RED", WEST: "RED" };
const NS_YELLOW = { NORTH: "YELLOW", SOUTH: "YELLOW", EAST: "RED", WEST: "RED" };

/** From a fresh junction: synchronise ALL_RED with the controller, then serve NORTH_SOUTH. */
async function greenNorthSouth() {
  await arrive("t1", "NORTH");
  await tick(0); // fresh junction: actual unverified → ALL_RED sync command, no GREEN yet
  await respond("ACK");
  await tick(2); // ALL_RED held 2 s after the ACK → GREEN commanded
  await respond("ACK");
}

describe("controller commands, ACK and desired vs actual", () => {
  it(
    "synchronises a fresh junction first, then changes actual only on ACK",
    async () => {
      await arrive("t1", "NORTH");
      await tick(0);
      let p = await pending();
      expect(p!.targetSignals).toEqual(ALL_RED); // never a GREEN before ALL_RED is confirmed
      expect(p!.timeoutAt).toEqual(new Date(now + 5_000));
      expect((await signals()).actual).toEqual(UNVERIFIED);

      await respond("ACK");
      expect((await signals()).actual).toEqual(ALL_RED);
      expect((await junction()).controllerStatus).toBe("ONLINE");

      await tick(2);
      expect((await signals()).desired).toEqual(NS_GREEN);
      expect((await signals()).actual).toEqual(ALL_RED); // commanded, not yet executed
      p = await pending();
      expect(p!.targetSignals).toEqual(NS_GREEN);

      await respond("ACK");
      expect((await signals()).actual).toEqual(NS_GREEN);
      const statuses = await prisma.controllerCommand.findMany({ orderBy: { sentAt: "asc" } });
      expect(statuses.map((c) => c.status)).toEqual(["ACKED", "ACKED"]);
      const audit = await prisma.auditLog.findMany({ where: { eventType: { in: ["CONTROLLER_COMMAND_SENT", "CONTROLLER_ACK"] } } });
      expect(audit).toHaveLength(4);
    },
    SLOW,
  );

  it(
    "holds YELLOW until the controller confirms it; a delayed ACK restarts the 5 s from execution",
    async () => {
      await greenNorthSouth();
      await prisma.junction.update({ where: { id: J }, data: { aspectSince: new Date(now - 60_000) } });
      await arrive("e1", "EAST");
      await prisma.vehicle.updateMany({ where: { vehicleId: "t1" }, data: { status: "CLEARED" } });
      await tick(0);
      expect((await signals()).desired).toEqual(NS_YELLOW);

      await tick(4.5); // the YELLOW command is still unacknowledged: nothing else is commanded
      expect((await signals()).desired).toEqual(NS_YELLOW);
      await respond("ACK"); // delayed ACK, 4.5 s after the command
      await tick(4.9);
      expect((await signals()).desired).toEqual(NS_YELLOW); // 4.9 s after the ACK: still YELLOW
      await tick(0.1);
      expect((await signals()).desired).toEqual(ALL_RED);
    },
    SLOW,
  );
});

describe("controller faults → DEGRADED (fail-safe)", () => {
  it(
    "NACK: DEGRADED, clears to ALL_RED, and leaves only on a verified RETURN_TO_AUTOMATIC",
    async () => {
      await greenNorthSouth();
      await control.submitCommand(J, { type: "MANUAL_GREEN_REQUEST", phase: "EAST_WEST" }); // YELLOW commanded
      const { result } = await respond("NACK");
      expect(result).toMatchObject({ kind: "APPLIED" });
      let j = await junction();
      expect(j).toMatchObject({ mode: "DEGRADED", controllerStatus: "ONLINE", targetPhase: null });
      expect(j.degradedReason).toMatch(/^CONTROLLER_NACK/);
      expect((await signals()).actual).toEqual(NS_GREEN); // a NACK never updates actual
      expect((await prisma.operatorCommand.findFirstOrThrow()).status).toBe("SUPERSEDED");

      expect(await control.submitCommand(J, { type: "MANUAL_GREEN_REQUEST", phase: "EAST_WEST" })).toMatchObject({
        kind: "REJECTED",
        code: "JUNCTION_DEGRADED",
      });
      expect(await control.submitCommand(J, { type: "RETURN_TO_AUTOMATIC" })).toMatchObject({
        kind: "REJECTED",
        code: "JUNCTION_DEGRADED",
      });

      await respond("ACK"); // controller answers the re-issued fail-safe YELLOW
      await tick(5);
      await respond("ACK"); // ALL_RED confirmed
      j = await junction();
      expect(j.mode).toBe("DEGRADED"); // a fault never clears itself
      expect((await signals()).actual).toEqual(ALL_RED);

      expect(await control.submitCommand(J, { type: "RETURN_TO_AUTOMATIC" })).toMatchObject({ kind: "ACCEPTED" });
      j = await junction();
      expect(j).toMatchObject({ mode: "AUTOMATIC", degradedReason: null });
    },
    SLOW,
  );

  it(
    "OFFLINE: DEGRADED with the controller OFFLINE",
    async () => {
      await arrive("t1", "NORTH");
      await tick(0);
      await respond("OFFLINE");
      const j = await junction();
      expect(j).toMatchObject({ mode: "DEGRADED", controllerStatus: "OFFLINE" });
      expect(j.degradedReason).toMatch(/^CONTROLLER_OFFLINE/);
      expect(await prisma.controllerCommand.count({ where: { status: "OFFLINE" } })).toBe(1);
    },
    SLOW,
  );

  it(
    "timeout: DEGRADED; the late ACK is ignored and never changes actual",
    async () => {
      await greenNorthSouth();
      await control.submitCommand(J, { type: "MANUAL_GREEN_REQUEST", phase: "EAST_WEST" });
      const late = await pending();

      await tick(4.9);
      expect((await junction()).mode).toBe("MANUAL");
      await tick(0.1);
      const j = await junction();
      expect(j).toMatchObject({ mode: "DEGRADED", controllerStatus: "UNKNOWN" });
      expect(j.degradedReason).toMatch(/^CONTROLLER_TIMEOUT/);
      expect((await prisma.controllerCommand.findUniqueOrThrow({ where: { id: late!.id } })).status).toBe("TIMED_OUT");

      const before = await signals();
      const result = await control.handleControllerResponse({ commandId: late!.id, status: "ACK" });
      expect(result).toMatchObject({ kind: "IGNORED", reason: "LATE" });
      expect(await signals()).toEqual(before);
      expect(await prisma.auditLog.count({ where: { eventType: "CONTROLLER_RESPONSE_IGNORED" } })).toBe(1);
    },
    SLOW,
  );

  it(
    "duplicate ACK is ignored; unknown and mismatched commands are rejected",
    async () => {
      await arrive("t1", "NORTH");
      await tick(0);
      const { id } = await respond("ACK");
      expect(await control.handleControllerResponse({ commandId: id, status: "ACK" })).toMatchObject({
        kind: "IGNORED",
        reason: "DUPLICATE",
      });
      expect(
        await control.handleControllerResponse({ commandId: "00000000-0000-4000-8000-000000000000", status: "ACK" }),
      ).toMatchObject({ kind: "UNKNOWN_COMMAND" });
      expect(await control.handleControllerResponse({ commandId: id, status: "ACK", junctionId: "bay-7" })).toMatchObject({
        kind: "JUNCTION_MISMATCH",
        junctionId: J,
      });
    },
    SLOW,
  );

  it(
    "state mismatch: actual is what the controller reports, and the junction fails safe",
    async () => {
      await greenNorthSouth();
      await control.submitCommand(J, { type: "MANUAL_GREEN_REQUEST", phase: "EAST_WEST" });
      await respond("ACK", { NORTH: "GREEN", SOUTH: "GREEN", EAST: "RED", WEST: "RED" }); // YELLOW not executed
      const j = await junction();
      expect(j.mode).toBe("DEGRADED");
      expect(j.degradedReason).toMatch(/^STATE_MISMATCH/);
      expect((await signals()).actual).toEqual(NS_GREEN);
    },
    SLOW,
  );

  it(
    "a reported conflict is never stored: actual becomes unverified",
    async () => {
      await greenNorthSouth();
      await control.submitCommand(J, { type: "MANUAL_GREEN_REQUEST", phase: "EAST_WEST" });
      await respond("ACK", { NORTH: "GREEN", SOUTH: "RED", EAST: "GREEN", WEST: "RED" });
      expect((await signals()).actual).toEqual(UNVERIFIED);
      expect((await junction()).degradedReason).toMatch(/^CONTROLLER_CONFLICT/);
    },
    SLOW,
  );
});

describe("restart recovery", () => {
  it(
    "does not resume GREEN: fails safe until the controller confirms ALL_RED, then returns to AUTOMATIC",
    async () => {
      await greenNorthSouth();
      await control.submitCommand(J, { type: "MANUAL_GREEN_REQUEST", phase: "EAST_WEST" }); // crash mid-transition
      const stale = await pending();
      const beforeRestart = (await prisma.controllerCommand.findMany({ select: { id: true } })).map((c) => c.id);

      const restarted = makeServices(prisma).control;
      await restarted.recoverAll();
      let j = await junction();
      expect(j).toMatchObject({ mode: "DEGRADED", degradedReason: RECOVERY_REASON, controllerStatus: "UNKNOWN", targetPhase: null });
      expect((await prisma.controllerCommand.findUniqueOrThrow({ where: { id: stale!.id } })).status).toBe("SUPERSEDED");
      expect((await signals()).actual).toEqual(UNVERIFIED);
      expect((await prisma.operatorCommand.findFirstOrThrow()).status).toBe("SUPERSEDED");

      // Drive recovery with the restarted instance.
      control = restarted;
      await respond("ACK"); // YELLOW(NS) confirmed
      await tick(5);
      await respond("ACK"); // ALL_RED confirmed → recovery complete
      j = await junction();
      expect(j).toMatchObject({ mode: "AUTOMATIC", degradedReason: null, controllerStatus: "ONLINE" });

      // Everything commanded after the restart cleared towards ALL_RED; no GREEN was ever sent.
      const afterRestart = await prisma.controllerCommand.findMany({
        where: { id: { notIn: beforeRestart } },
        orderBy: { sentAt: "asc" },
      });
      expect(afterRestart.map((c) => c.targetSignals)).toEqual([NS_YELLOW, ALL_RED]);
      expect(await prisma.auditLog.count({ where: { eventType: "RECOVERY" } })).toBe(2);
    },
    SLOW,
  );
});

describe("timeout window starts at dispatch", () => {
  it(
    "moves the timeout past a slow commit, so the controller keeps its full window",
    async () => {
      // A repository whose commits take 6 s (like a distant database).
      class SlowCommitRepository extends PrismaJunctionControlRepository {
        override async apply(...args: Parameters<PrismaJunctionControlRepository["apply"]>) {
          const result = await super.apply(...args);
          now += 6_000;
          return result;
        }
      }
      const slow = new JunctionControlService(new SlowCommitRepository(prisma), new KeyedSerialQueue(), clock, () => {});
      const decidedAt = now;

      await arrive("t1", "NORTH");
      await slow.evaluate(J); // decided at t, committed and dispatched at t + 6 s
      const command = (await pending())!;
      expect(command.sentAt).toEqual(new Date(decidedAt + 6_000));
      expect(command.timeoutAt).toEqual(new Date(decidedAt + 11_000));
      expect((await junction()).nextEvaluationAt).toEqual(new Date(decidedAt + 11_000));

      // 1 s after dispatch (7 s after the decision) the ACK is still in time.
      now += 1_000;
      const result = await slow.handleControllerResponse({ commandId: command.id, status: "ACK" });
      expect(result.kind).toBe("APPLIED");
      expect((await signals()).actual).toEqual(ALL_RED);
    },
    SLOW,
  );
});

describe("responses waiting in the junction queue", () => {
  it(
    "an ACK that arrived in time wins even if a timeout evaluation was queued before it",
    async () => {
      await greenNorthSouth();
      const queue = new KeyedSerialQueue();
      const svc = new JunctionControlService(new PrismaJunctionControlRepository(prisma), queue, clock, () => {});
      await svc.submitCommand(J, { type: "MANUAL_GREEN_REQUEST", phase: "EAST_WEST" }); // YELLOW, timeout in 5 s
      const command = (await pending())!;

      // Block the junction queue, then queue an evaluation first and the ACK second.
      let release!: () => void;
      const blocker = queue.run(J, () => new Promise<void>((resolve) => (release = resolve)));
      const evaluation = svc.evaluate(J);
      now += 4_000; // the ACK arrives inside the window...
      const ack = svc.handleControllerResponse({ commandId: command.id, status: "ACK" });
      for (let i = 0; i < 40; i++) {
        const row = await prisma.controllerCommand.findUniqueOrThrow({ where: { id: command.id } });
        if (row.responseReceivedAt) break;
        await new Promise((r) => setTimeout(r, 100));
      }
      now += 2_000; // ...but is only processed after the timeout, behind the evaluation
      release();
      await blocker;
      await evaluation;

      expect(await ack).toMatchObject({ kind: "APPLIED" });
      const row = await prisma.controllerCommand.findUniqueOrThrow({ where: { id: command.id } });
      expect(row.status).toBe("ACKED");
      expect(row.responseReceivedAt).toEqual(new Date(now - 2_000));
      expect((await junction()).mode).toBe("MANUAL"); // not DEGRADED
      expect((await signals()).actual).toEqual(NS_YELLOW);
    },
    SLOW,
  );
});

describe("POST /api/controller/ack and the simulated PLC", () => {
  it(
    "applies ACK/NACK, rejects bad input, and delivers a delayed ACK without blocking",
    async () => {
      const plc = new SimulatedPlc((r) => control.handleControllerResponse(r), 0, () => {});
      plc.setMode(J, "MANUAL");
      const app = createApp({ corsOrigins: [], checkDatabase: async () => {}, apiRouters: [controllerRouter(control, plc)] });

      await arrive("t1", "NORTH");
      await tick(0);
      const first = (await pending())!;
      const ok = await request(app).post("/api/controller/ack").send({ command_id: first.id, junction_id: J, status: "ACK" });
      expect(ok.status).toBe(200);
      expect(ok.body).toMatchObject({ applied: true, junction: { controller: { status: "ONLINE" }, actual_signals: ALL_RED } });

      const dup = await request(app).post("/api/controller/ack").send({ command_id: first.id, status: "ACK" });
      expect(dup.status).toBe(200);
      expect(dup.body).toMatchObject({ applied: false, ignored: "DUPLICATE" });

      expect((await request(app).post("/api/controller/ack").send({ command_id: first.id, status: "MAYBE" })).status).toBe(400);
      expect((await request(app).post("/api/controller/ack").send({ command_id: "not-a-uuid", status: "ACK" })).status).toBe(400);
      expect(
        (await request(app).post("/api/controller/ack").send({ command_id: first.id, status: "NACK", reported_signals: ALL_RED }))
          .status,
      ).toBe(400);
      const unknown = await request(app)
        .post("/api/controller/ack")
        .send({ command_id: "00000000-0000-4000-8000-000000000000", status: "ACK" });
      expect(unknown.status).toBe(404);

      await tick(2); // GREEN commanded
      const green = (await pending())!;
      const delayed = await request(app).post("/api/controller/ack").send({ command_id: green.id, status: "ACK", delay_ms: 2_000 });
      expect(delayed.status).toBe(202);
      expect(delayed.body).toMatchObject({ scheduled: true, delay_ms: 2_000 });
      expect((await signals()).actual).toEqual(ALL_RED); // not yet delivered

      for (let i = 0; i < 40 && (await pending()); i++) await new Promise((r) => setTimeout(r, 250));
      expect((await signals()).actual).toEqual(NS_GREEN);
    },
    SLOW,
  );

  it(
    "AUTO_ACK mode acknowledges every committed command by itself",
    async () => {
      const plc = new SimulatedPlc((r) => control.handleControllerResponse(r), 0, () => {});
      control.onCommandIssued((c) => plc.receive(c));
      try {
        await arrive("t1", "NORTH");
        await tick(0);
        for (let i = 0; i < 40 && (await pending()); i++) await new Promise((r) => setTimeout(r, 250));
        expect((await signals()).actual).toEqual(ALL_RED);
        expect((await junction()).controllerStatus).toBe("ONLINE");
      } finally {
        control.onCommandIssued(() => {});
      }
    },
    SLOW,
  );
});

describe("startup recovery under database errors", () => {
  // Fails `apply` for junction-a while `failures` > 0, like a dropped database connection.
  class FlakyRepository extends PrismaJunctionControlRepository {
    failures = 0;
    override async apply(...args: Parameters<PrismaJunctionControlRepository["apply"]>) {
      if (args[0] === J && this.failures > 0) {
        this.failures--;
        throw new Error("Server has closed the connection.");
      }
      return super.apply(...args);
    }
  }
  const J2 = "junction-b";
  const restartWith = (repo: FlakyRepository) =>
    new JunctionControlService(repo, new KeyedSerialQueue(), clock, () => {}, [0, 0, 0]);

  async function crashMidCommand() {
    await createJunction(prisma, { id: J2, name: "Junction B" });
    await greenNorthSouth();
    await control.submitCommand(J, { type: "MANUAL_GREEN_REQUEST", phase: "EAST_WEST" }); // YELLOW pending
    return (await pending())!;
  }

  it(
    "retries a transient error and recovers every junction",
    async () => {
      const stale = await crashMidCommand();
      const repo = new FlakyRepository(prisma);
      repo.failures = 2;
      const restarted = restartWith(repo);

      const result = await restarted.recoverAll();
      expect(result.recovered.sort()).toEqual([J, J2]);
      expect(result.pending).toEqual([]);
      expect(restarted.pendingRecovery()).toEqual([]);
      expect(await junction()).toMatchObject({ mode: "DEGRADED", degradedReason: RECOVERY_REASON });
      expect((await prisma.controllerCommand.findUniqueOrThrow({ where: { id: stale.id } })).status).toBe("SUPERSEDED");
    },
    SLOW,
  );

  it(
    "does not stop: a junction that keeps failing stays unrecovered, the others recover, and it recovers before any other work",
    async () => {
      const stale = await crashMidCommand();
      const repo = new FlakyRepository(prisma);
      repo.failures = 100;
      const restarted = restartWith(repo);

      const result = await restarted.recoverAll(); // does not throw
      expect(result).toEqual({ recovered: [J2], pending: [J] });
      expect((await prisma.junction.findUniqueOrThrow({ where: { id: J2 } })).degradedReason).toBe(RECOVERY_REASON);
      // junction-a was not touched: no command was sent from its stale state.
      expect((await prisma.controllerCommand.findUniqueOrThrow({ where: { id: stale.id } })).status).toBe("PENDING");
      const commandsBefore = await prisma.controllerCommand.count({ where: { junctionId: J } });

      // The database comes back; the next piece of work for junction-a (here a controller response
      // for its stale command) runs recovery first, so the stale command is superseded, not applied.
      repo.failures = 0;
      const response = await restarted.handleControllerResponse({ commandId: stale.id, status: "ACK" });
      expect(response.kind).not.toBe("APPLIED");
      expect(restarted.pendingRecovery()).toEqual([]);
      expect(await junction()).toMatchObject({ mode: "DEGRADED", degradedReason: RECOVERY_REASON });
      expect((await prisma.controllerCommand.findUniqueOrThrow({ where: { id: stale.id } })).status).toBe("SUPERSEDED");
      expect((await signals()).actual).toEqual(UNVERIFIED);
      const sentAfter = await prisma.controllerCommand.findMany({ where: { junctionId: J }, orderBy: { sentAt: "asc" }, skip: commandsBefore });
      for (const c of sentAfter) expect(Object.values(c.targetSignals as Record<string, string>)).not.toContain("GREEN");
    },
    SLOW,
  );

  it(
    "the poller retries a pending recovery",
    async () => {
      await crashMidCommand();
      const repo = new FlakyRepository(prisma);
      repo.failures = 100;
      const restarted = restartWith(repo);
      expect((await restarted.recoverAll()).pending).toEqual([J]);

      repo.failures = 0;
      await restarted.pollOnce();
      await restarted.drain();
      expect(restarted.pendingRecovery()).toEqual([]);
      expect(await junction()).toMatchObject({ mode: "DEGRADED", degradedReason: RECOVERY_REASON });
    },
    SLOW,
  );
});
