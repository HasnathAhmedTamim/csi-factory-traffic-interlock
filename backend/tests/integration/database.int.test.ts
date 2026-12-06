import { Prisma, type PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  createJunction,
  findJunctionById,
} from "../../src/modules/junctions/infrastructure/prisma-junction-repository.js";
import { createTestPrisma, truncateAll } from "../helpers/test-prisma.js";

let prisma: PrismaClient;

beforeAll(() => {
  prisma = createTestPrisma();
});

afterAll(async () => {
  await prisma.$disconnect();
});

beforeEach(async () => {
  await truncateAll(prisma);
});

const SIGNALS_ALL_RED = { NORTH: "RED", SOUTH: "RED", EAST: "RED", WEST: "RED" };

async function setDesired(junctionId: string, directions: string[], state: "GREEN" | "YELLOW" | "RED") {
  await prisma.approach.updateMany({
    where: { junctionId, direction: { in: directions as never } },
    data: { desiredState: state },
  });
}

describe("junction creation", () => {
  it("persists a junction with four approaches, unverified actual state and an audit entry", async () => {
    await createJunction(prisma, { id: "junction-a", name: "Junction A" });

    const junction = await findJunctionById(prisma, "junction-a");
    expect(junction).not.toBeNull();
    expect(junction!.mode).toBe("AUTOMATIC");
    expect(junction!.controllerStatus).toBe("UNKNOWN");
    expect(junction!.activePhase).toBeNull();
    expect(junction!.version).toBe(0);
    expect(junction!.approaches.map((a) => a.direction).sort()).toEqual(["EAST", "NORTH", "SOUTH", "WEST"]);
    for (const approach of junction!.approaches) {
      expect(approach.desiredState).toBe("RED");
      expect(approach.actualState).toBeNull();
    }

    const audit = await prisma.auditLog.findMany({ where: { junctionId: "junction-a" } });
    expect(audit).toHaveLength(1);
    expect(audit[0]!.eventType).toBe("JUNCTION_CREATED");
  });

  it("supports several junctions without sharing state", async () => {
    await createJunction(prisma, { id: "junction-a", name: "Junction A" });
    await createJunction(prisma, { id: "bay-7", name: "Bay 7", minGreenSeconds: 15 });

    await setDesired("bay-7", ["NORTH", "SOUTH"], "GREEN");

    const a = await findJunctionById(prisma, "junction-a");
    const b = await findJunctionById(prisma, "bay-7");
    expect(b!.minGreenSeconds).toBe(15);
    expect(a!.approaches.every((x) => x.desiredState === "RED")).toBe(true);
    expect(b!.approaches.filter((x) => x.desiredState === "GREEN")).toHaveLength(2);
  });

  it("rejects a duplicate junction id and rolls back the whole creation", async () => {
    await createJunction(prisma, { id: "junction-a", name: "Junction A" });
    await expect(createJunction(prisma, { id: "junction-a", name: "Again" })).rejects.toMatchObject({ code: "P2002" });
    expect(await prisma.approach.count()).toBe(4);
    expect(await prisma.auditLog.count()).toBe(1);
  });

  it("rejects malformed junction ids and non-positive configuration", async () => {
    await expect(createJunction(prisma, { id: "Junction A!", name: "Bad" })).rejects.toThrow(/junctions_id_format/);
    await expect(createJunction(prisma, { id: "j-1", name: "Bad", minGreenSeconds: 0 })).rejects.toThrow(
      /junctions_config_positive/,
    );
    expect(await prisma.junction.count()).toBe(0);
  });
});

describe("signal safety invariant (database level)", () => {
  beforeEach(async () => {
    await createJunction(prisma, { id: "junction-a", name: "Junction A" });
  });

  it("allows one phase to be GREEN", async () => {
    await setDesired("junction-a", ["NORTH", "SOUTH"], "GREEN");
    const greens = await prisma.approach.count({ where: { junctionId: "junction-a", desiredState: "GREEN" } });
    expect(greens).toBe(2);
  });

  it("rejects conflicting desired GREEN phases", async () => {
    await setDesired("junction-a", ["NORTH", "SOUTH"], "GREEN");
    await expect(setDesired("junction-a", ["EAST"], "GREEN")).rejects.toThrow(/conflicting desired signals/);
    expect(await prisma.approach.count({ where: { desiredState: "GREEN", direction: "EAST" } })).toBe(0);
  });

  it("rejects GREEN on one phase while the other is still YELLOW", async () => {
    await setDesired("junction-a", ["NORTH", "SOUTH"], "YELLOW");
    await expect(setDesired("junction-a", ["EAST", "WEST"], "GREEN")).rejects.toThrow(/conflicting desired signals/);
  });

  it("rejects conflicting actual states", async () => {
    await prisma.approach.updateMany({
      where: { junctionId: "junction-a", direction: { in: ["NORTH", "SOUTH"] } },
      data: { actualState: "GREEN" },
    });
    await expect(
      prisma.approach.update({
        where: { junctionId_direction: { junctionId: "junction-a", direction: "WEST" } },
        data: { actualState: "GREEN" },
      }),
    ).rejects.toThrow(/conflicting actual signals/);
  });

  it("checks at commit, so a transaction may hand over through ALL_RED", async () => {
    await setDesired("junction-a", ["NORTH", "SOUTH"], "GREEN");
    await prisma.$transaction(async (tx) => {
      await tx.approach.updateMany({ where: { junctionId: "junction-a" }, data: { desiredState: "RED" } });
      await tx.approach.updateMany({
        where: { junctionId: "junction-a", direction: { in: ["EAST", "WEST"] } },
        data: { desiredState: "GREEN" },
      });
    });
    const greens = await prisma.approach.findMany({ where: { junctionId: "junction-a", desiredState: "GREEN" } });
    expect(greens.map((g) => g.direction).sort()).toEqual(["EAST", "WEST"]);
  });

  it("rolls back a whole transaction that would end with conflicting greens", async () => {
    await expect(
      prisma.$transaction(async (tx) => {
        await tx.approach.updateMany({ where: { junctionId: "junction-a" }, data: { desiredState: "GREEN" } });
      }),
    ).rejects.toThrow(/conflicting desired signals/);
    expect(await prisma.approach.count({ where: { desiredState: "GREEN" } })).toBe(0);
  });
});

describe("telemetry and vehicles", () => {
  beforeEach(async () => {
    await createJunction(prisma, { id: "junction-a", name: "Junction A" });
  });

  const event = (eventId: string, sequenceNo = 1): Prisma.TelemetryEventUncheckedCreateInput => ({
    eventId,
    junctionId: "junction-a",
    vehicleId: "truck-1",
    vehicleType: "TRUCK",
    direction: "NORTH",
    eventType: "VEHICLE_ARRIVED",
    sequenceNo,
    occurredAt: new Date(),
    outcome: "APPLIED",
  });

  it("enforces event_id uniqueness in the database", async () => {
    await prisma.telemetryEvent.create({ data: event("evt-1") });
    await expect(prisma.telemetryEvent.create({ data: event("evt-1", 2) })).rejects.toMatchObject({ code: "P2002" });
    expect(await prisma.telemetryEvent.count()).toBe(1);
  });

  it("rejects negative sequence numbers", async () => {
    await expect(prisma.telemetryEvent.create({ data: event("evt-neg", -1) })).rejects.toThrow(
      /telemetry_events_sequence_non_negative/,
    );
  });

  it("keeps one row per vehicle per junction and derives queue counts from WAITING vehicles", async () => {
    const base = { junctionId: "junction-a", arrivedAt: new Date(), lastSequenceNo: 1, status: "WAITING" as const };
    await prisma.vehicle.createMany({
      data: [
        { ...base, vehicleId: "truck-1", vehicleType: "TRUCK", direction: "NORTH" },
        { ...base, vehicleId: "fork-1", vehicleType: "FORKLIFT", direction: "NORTH" },
        { ...base, vehicleId: "car-1", vehicleType: "EMPLOYEE_VEHICLE", direction: "EAST", status: "CLEARED" },
      ],
    });
    await expect(
      prisma.vehicle.create({ data: { ...base, vehicleId: "truck-1", vehicleType: "TRUCK", direction: "SOUTH" } }),
    ).rejects.toMatchObject({ code: "P2002" });

    const queues = await prisma.vehicle.groupBy({
      by: ["direction"],
      where: { junctionId: "junction-a", status: "WAITING" },
      _count: { _all: true },
    });
    expect(queues).toEqual([{ direction: "NORTH", _count: { _all: 2 } }]);
  });
});

describe("transitions and controller commands", () => {
  beforeEach(async () => {
    await createJunction(prisma, { id: "junction-a", name: "Junction A" });
  });

  const transition = (): Prisma.PhaseTransitionUncheckedCreateInput => ({
    junctionId: "junction-a",
    fromPhase: "NORTH_SOUTH",
    toPhase: "EAST_WEST",
    reason: "SCHEDULED",
    stage: "YELLOW",
    stageDueAt: new Date(Date.now() + 5_000),
  });

  it("allows only one in-progress transition per junction", async () => {
    const first = await prisma.phaseTransition.create({ data: transition() });
    await expect(prisma.phaseTransition.create({ data: transition() })).rejects.toMatchObject({ code: "P2002" });

    await prisma.phaseTransition.update({ where: { id: first.id }, data: { status: "COMPLETED" } });
    await expect(prisma.phaseTransition.create({ data: transition() })).resolves.toBeDefined();
  });

  it("allows a fail-safe transition without a destination phase", async () => {
    await expect(prisma.phaseTransition.create({ data: { ...transition(), toPhase: null } })).resolves.toBeDefined();
  });

  it("keeps the junction aspect consistent: ALL_RED exactly when no phase is active", async () => {
    await expect(
      prisma.junction.update({ where: { id: "junction-a" }, data: { aspectStage: "GREEN" } }),
    ).rejects.toThrow(/junctions_aspect_consistent/);
    await expect(
      prisma.junction.update({ where: { id: "junction-a" }, data: { activePhase: "EAST_WEST" } }),
    ).rejects.toThrow(/junctions_aspect_consistent/);
    await expect(
      prisma.junction.update({
        where: { id: "junction-a" },
        data: { aspectStage: "GREEN", activePhase: "EAST_WEST" },
      }),
    ).resolves.toBeDefined();
  });

  it("allows only one pending controller command per junction and links it to its transition", async () => {
    const t = await prisma.phaseTransition.create({ data: transition() });
    const command = {
      junctionId: "junction-a",
      transitionId: t.id,
      targetSignals: SIGNALS_ALL_RED,
      timeoutAt: new Date(Date.now() + 5_000),
    };
    const first = await prisma.controllerCommand.create({ data: command });
    await expect(prisma.controllerCommand.create({ data: command })).rejects.toMatchObject({ code: "P2002" });

    await prisma.controllerCommand.update({ where: { id: first.id }, data: { status: "ACKED" } });
    await prisma.controllerCommand.create({ data: command });

    const withCommands = await prisma.phaseTransition.findUnique({
      where: { id: t.id },
      include: { controllerCommands: true },
    });
    expect(withCommands!.controllerCommands).toHaveLength(2);
    expect(withCommands!.controllerCommands[0]!.targetSignals).toEqual(SIGNALS_ALL_RED);
  });
});

describe("audit history", () => {
  beforeEach(async () => {
    await createJunction(prisma, { id: "junction-a", name: "Junction A" });
  });

  it("is append-only: updates and deletes are rejected", async () => {
    const entry = await prisma.auditLog.findFirstOrThrow({ where: { junctionId: "junction-a" } });
    await expect(prisma.auditLog.update({ where: { id: entry.id }, data: { message: "tampered" } })).rejects.toThrow(
      /append-only/,
    );
    await expect(prisma.auditLog.delete({ where: { id: entry.id } })).rejects.toThrow(/append-only/);

    const unchanged = await prisma.auditLog.findUniqueOrThrow({ where: { id: entry.id } });
    expect(unchanged.message).toBe(entry.message);
  });

  it("can be filtered by event type, direction and mode", async () => {
    await prisma.auditLog.createMany({
      data: [
        { junctionId: "junction-a", eventType: "TELEMETRY_APPLIED", direction: "NORTH", mode: "AUTOMATIC", message: "a" },
        { junctionId: "junction-a", eventType: "TELEMETRY_APPLIED", direction: "EAST", mode: "MANUAL", message: "b" },
        { junctionId: "junction-a", eventType: "MODE_CHANGED", mode: "MANUAL", message: "c" },
      ],
    });
    const rows = await prisma.auditLog.findMany({
      where: { junctionId: "junction-a", eventType: "TELEMETRY_APPLIED", mode: "MANUAL" },
    });
    expect(rows.map((r) => r.message)).toEqual(["b"]);
    expect(await prisma.auditLog.count({ where: { junctionId: "junction-a", direction: "NORTH" } })).toBe(1);
  });

  it("prevents deleting a junction that has history", async () => {
    await expect(prisma.junction.delete({ where: { id: "junction-a" } })).rejects.toThrow();
    expect(await prisma.junction.count()).toBe(1);
  });
});
