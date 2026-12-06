import { Direction, Prisma, type PrismaClient } from "@prisma/client";
import { readQueueSnapshot } from "../../telemetry/index.js";
import type { SignalSet } from "../../traffic-control/index.js";
import type {
  JunctionRepository,
  JunctionSummary,
  JunctionView,
  NewJunction,
} from "../application/junction-service.js";

export type { NewJunction } from "../application/junction-service.js";

const junctionWithApproaches = {
  include: { approaches: { orderBy: { direction: "asc" } } },
} satisfies Prisma.JunctionDefaultArgs;

export type JunctionWithApproaches = Prisma.JunctionGetPayload<typeof junctionWithApproaches>;

/**
 * Creates a junction with its four approaches in one transaction. Every approach starts with
 * desired RED and an unverified (null) actual state until the controller confirms it.
 */
export async function createJunction(prisma: PrismaClient, input: NewJunction): Promise<JunctionWithApproaches> {
  return prisma.$transaction(async (tx) => {
    const junction = await tx.junction.create({
      data: {
        ...input,
        approaches: { create: Object.values(Direction).map((direction) => ({ direction })) },
      },
      ...junctionWithApproaches,
    });

    await tx.auditLog.create({
      data: {
        junctionId: junction.id,
        eventType: "JUNCTION_CREATED",
        mode: junction.mode,
        message: `Junction "${junction.name}" created`,
        data: {
          minGreenSeconds: junction.minGreenSeconds,
          starvationThresholdSeconds: junction.starvationThresholdSeconds,
          manualOverrideSeconds: junction.manualOverrideSeconds,
          commandTimeoutSeconds: junction.commandTimeoutSeconds,
        },
      },
    });

    return junction;
  });
}

export function findJunctionById(prisma: PrismaClient, id: string): Promise<JunctionWithApproaches | null> {
  return prisma.junction.findUnique({ where: { id }, ...junctionWithApproaches });
}

/** Waiting vehicles shown with the junction (oldest first), capped to keep the payload small. */
export const MAX_LISTED_VEHICLES = 100;

const viewInclude = {
  approaches: true,
  controllerCommands: { where: { status: "PENDING" }, take: 1 },
  vehicles: { where: { status: "WAITING" }, orderBy: [{ arrivedAt: "asc" }, { vehicleId: "asc" }], take: MAX_LISTED_VEHICLES },
} satisfies Prisma.JunctionInclude;

type JunctionRow = Prisma.JunctionGetPayload<{ include: typeof viewInclude }>;

function aspectOf(row: { aspectStage: "GREEN" | "YELLOW" | "ALL_RED"; activePhase: JunctionSummary["aspect"]["phase"] }) {
  return { stage: row.aspectStage, phase: row.aspectStage === "ALL_RED" ? null : row.activePhase };
}

export class PrismaJunctionRepository implements JunctionRepository {
  constructor(private readonly prisma: PrismaClient) {}

  async create(input: NewJunction): Promise<JunctionView | null> {
    try {
      await createJunction(this.prisma, input);
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") return null;
      throw error;
    }
    return this.view(input.id);
  }

  async list(): Promise<JunctionSummary[]> {
    const [rows, waiting] = await Promise.all([
      this.prisma.junction.findMany({ orderBy: { createdAt: "asc" } }),
      this.prisma.vehicle.groupBy({ by: ["junctionId"], where: { status: "WAITING" }, _count: { _all: true } }),
    ]);
    const waitingBy = new Map(waiting.map((w) => [w.junctionId, w._count._all]));
    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      mode: row.mode,
      controllerStatus: row.controllerStatus,
      aspect: aspectOf(row),
      waitingVehicles: waitingBy.get(row.id) ?? 0,
      version: row.version,
      createdAt: row.createdAt,
    }));
  }

  async view(id: string): Promise<JunctionView | null> {
    const [row, queues] = await Promise.all([
      this.prisma.junction.findUnique({ where: { id }, include: viewInclude }),
      readQueueSnapshot(this.prisma, id),
    ]);
    return row ? toView(row, queues) : null;
  }

  async version(id: string): Promise<number | null> {
    const row = await this.prisma.junction.findUnique({ where: { id }, select: { version: true } });
    return row?.version ?? null;
  }
}

function toView(row: JunctionRow, queues: JunctionView["queues"]): JunctionView {
  const signals = {} as JunctionView["signals"];
  for (const a of row.approaches) {
    signals[a.direction] = { desired: a.desiredState, actual: a.actualState, actualConfirmedAt: a.actualConfirmedAt };
  }
  const pending = row.controllerCommands[0];
  const waitingVehicles = Object.values(queues).reduce((sum, q) => sum + q.total, 0);
  return {
    id: row.id,
    name: row.name,
    mode: row.mode,
    controllerStatus: row.controllerStatus,
    aspect: aspectOf(row),
    waitingVehicles,
    version: row.version,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    config: {
      minGreenSeconds: row.minGreenSeconds,
      starvationThresholdSeconds: row.starvationThresholdSeconds,
      manualOverrideSeconds: row.manualOverrideSeconds,
      commandTimeoutSeconds: row.commandTimeoutSeconds,
    },
    aspectSince: row.aspectSince,
    targetPhase: row.targetPhase,
    nextEvaluationAt: row.nextEvaluationAt,
    signals,
    queues,
    pendingCommand: pending
      ? {
          id: pending.id,
          targetSignals: pending.targetSignals as unknown as SignalSet,
          sentAt: pending.sentAt,
          timeoutAt: pending.timeoutAt,
          responseReceivedAt: pending.responseReceivedAt,
        }
      : null,
    degradedReason: row.degradedReason,
    waiting: row.vehicles.map((v) => ({
      vehicleId: v.vehicleId,
      vehicleType: v.vehicleType,
      direction: v.direction,
      arrivedAt: v.arrivedAt,
      lastSequenceNo: v.lastSequenceNo,
    })),
    manual: row.manualPhase ? { phase: row.manualPhase, expiresAt: row.manualExpiresAt } : null,
  };
}
