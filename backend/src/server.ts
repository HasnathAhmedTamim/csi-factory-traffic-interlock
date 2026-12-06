import { createApp } from "./app.js";
import { loadEnv } from "./config/env.js";
import { PrismaTelemetryRepository, TelemetryIngestionService, telemetryRouter } from "./modules/telemetry/index.js";
import {
  JunctionControlService,
  PrismaJunctionControlRepository,
  commandRouter,
} from "./modules/traffic-control/index.js";
import { KeyedSerialQueue } from "./shared/application/keyed-serial-queue.js";
import { createPrismaClient } from "./shared/infrastructure/prisma.js";

async function main(): Promise<void> {
  const env = loadEnv();
  const prisma = createPrismaClient(env.DATABASE_URL);

  // One queue per process: telemetry, commands and timer evaluations for a junction never overlap.
  const junctionQueue = new KeyedSerialQueue();
  const control = new JunctionControlService(new PrismaJunctionControlRepository(prisma), junctionQueue);
  const telemetry = new TelemetryIngestionService(new PrismaTelemetryRepository(prisma), junctionQueue, (id) =>
    control.poke(id),
  );

  const app = createApp({
    corsOrigins: env.CORS_ORIGIN,
    checkDatabase: async () => {
      await prisma.$queryRaw`SELECT 1`;
    },
    apiRouters: [telemetryRouter(telemetry), commandRouter(control)],
  });

  const server = app.listen(env.PORT, () => {
    console.log(`API server listening on http://localhost:${env.PORT}`);
  });
  // Timers are persisted (nextEvaluationAt), so polling resumes pending transitions after a restart.
  control.start();

  const shutdown = (signal: string) => {
    console.log(`${signal} received, shutting down`);
    control.stop();
    server.close(() => {
      void prisma.$disconnect().finally(() => process.exit(0));
    });
  };
  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
