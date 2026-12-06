import { Direction, type Prisma, type PrismaClient } from "@prisma/client";

export interface NewJunction {
  id: string;
  name: string;
  minGreenSeconds?: number;
  starvationThresholdSeconds?: number;
  manualOverrideSeconds?: number;
  commandTimeoutSeconds?: number;
}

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
