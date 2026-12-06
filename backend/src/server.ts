import { createApp } from "./app.js";
import { loadEnv } from "./config/env.js";
import { PrismaTelemetryRepository, TelemetryIngestionService, telemetryRouter } from "./modules/telemetry/index.js";
import { createPrismaClient } from "./shared/infrastructure/prisma.js";

async function main(): Promise<void> {
  const env = loadEnv();
  const prisma = createPrismaClient(env.DATABASE_URL);

  const telemetry = new TelemetryIngestionService(new PrismaTelemetryRepository(prisma));

  const app = createApp({
    corsOrigins: env.CORS_ORIGIN,
    checkDatabase: async () => {
      await prisma.$queryRaw`SELECT 1`;
    },
    apiRouters: [telemetryRouter(telemetry)],
  });

  const server = app.listen(env.PORT, () => {
    console.log(`API server listening on http://localhost:${env.PORT}`);
  });

  const shutdown = (signal: string) => {
    console.log(`${signal} received, shutting down`);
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
