import { PrismaClient } from "@prisma/client";
import { createJunction, findJunctionById } from "../src/modules/junctions/infrastructure/prisma-junction-repository.js";

/** Idempotent seed: creates the initial deployment's Junction A if it does not exist yet. */
async function main(): Promise<void> {
  const prisma = new PrismaClient();
  try {
    const existing = await findJunctionById(prisma, "junction-a");
    if (existing) {
      console.log('Seed: junction "junction-a" already exists, nothing to do');
      return;
    }
    const junction = await createJunction(prisma, { id: "junction-a", name: "Junction A" });
    console.log(`Seed: created junction "${junction.id}" with ${junction.approaches.length} approaches`);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
