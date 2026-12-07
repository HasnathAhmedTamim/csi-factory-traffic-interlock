import { PrismaClient } from "@prisma/client";

export function createPrismaClient(databaseUrl: string): PrismaClient {
  return new PrismaClient({
    datasources: { db: { url: databaseUrl } },
    // Query errors are not logged here: expected ones (e.g. a duplicate id → 409) are handled by the
    // caller, and unexpected ones reach the app's error handler, which logs them.
    log: ["warn"],
  });
}
