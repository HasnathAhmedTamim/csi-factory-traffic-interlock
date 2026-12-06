import { createSystem } from "./composition.js";
import { loadEnv } from "./config/env.js";
import { createPrismaClient } from "./shared/infrastructure/prisma.js";

async function main(): Promise<void> {
  const env = loadEnv();
  const prisma = createPrismaClient(env.DATABASE_URL);
  const { app, control } = createSystem({ prisma, corsOrigins: env.CORS_ORIGIN });

  // Crash recovery: never resume a GREEN blindly. Every junction fails safe until the controller
  // confirms ALL_RED (see junction-control.ts, startRecovery).
  const recovered = await control.recoverAll();
  console.log(`Recovery started for ${recovered.length} junction(s)`);

  const server = app.listen(env.PORT, () => {
    console.log(`API server listening on http://localhost:${env.PORT}`);
  });
  // Timers are persisted (nextEvaluationAt), so polling picks up due junctions after any restart.
  control.start();

  const shutdown = (signal: string) => {
    console.log(`${signal} received, shutting down`);
    control.stop();
    server.closeAllConnections(); // open SSE streams would otherwise keep the server alive
    server.close(() => {
      // Finish in-flight junction work, so no transaction is cut off half-way.
      void control
        .drain()
        .then(() => prisma.$disconnect())
        .finally(() => process.exit(0));
    });
  };
  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
