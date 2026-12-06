import cors from "cors";
import express, { type Express } from "express";
import { errorHandler, notFoundHandler } from "./shared/presentation/errors.js";

export interface AppDependencies {
  corsOrigins: string[];
  /** Resolves when the database is reachable, rejects otherwise. */
  checkDatabase: () => Promise<void>;
}

/** Builds the Express app. Feature modules register their routers here as they are implemented. */
export function createApp(deps: AppDependencies): Express {
  const app = express();

  app.disable("x-powered-by");
  app.use(cors({ origin: deps.corsOrigins }));
  app.use(express.json({ limit: "100kb" }));

  app.get("/api/health", async (_req, res) => {
    try {
      await deps.checkDatabase();
      res.json({ status: "ok", database: "up" });
    } catch {
      res.status(503).json({ status: "degraded", database: "down" });
    }
  });

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
