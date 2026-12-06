import { createApp } from "./app.js";
import { loadEnv } from "./config/env.js";
import { SimulatedPlc, controllerRouter } from "./modules/controller/index.js";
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

  // One queue per process: telemetry, commands, controller responses and timers for a junction never overlap.
  const junctionQueue = new KeyedSerialQueue();
  const control = new JunctionControlService(new PrismaJunctionControlRepository(prisma), junctionQueue);
  const telemetry = new TelemetryIngestionService(new PrismaTelemetryRepository(prisma), junctionQueue, (id) =>
    control.poke(id),
  );
  // Simulated PLC link: receives committed controller commands and answers through the same use case.
  const plc = new SimulatedPlc((response) => control.handleControllerResponse(response));
  control.onCommandIssued((command) => plc.receive(command));

  // Crash recovery: never resume a GREEN blindly. Every junction fails safe until the controller
  // confirms ALL_RED (see junction-control.ts, startRecovery).
  const recovered = await control.recoverAll();
  console.log(`Recovery started for ${recovered.length} junction(s)`);

  const app = createApp({
    corsOrigins: env.CORS_ORIGIN,
    checkDatabase: async () => {
      await prisma.$queryRaw`SELECT 1`;
    },
    apiRouters: [telemetryRouter(telemetry), commandRouter(control), controllerRouter(control, plc)],
  });

  const server = app.listen(env.PORT, () => {
    console.log(`API server listening on http://localhost:${env.PORT}`);
  });
  // Timers are persisted (nextEvaluationAt), so polling picks up due junctions after any restart.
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
