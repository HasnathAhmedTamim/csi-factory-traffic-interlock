import cors from "cors";
import express, { type Express, type Router } from "express";
import { errorHandler, notFoundHandler } from "./shared/presentation/errors.js";

export interface AppDependencies {
  corsOrigins: string[];
  /** Resolves when the database is reachable, rejects otherwise. */
  checkDatabase: () => Promise<void>;
  /** Feature-module routers, mounted under /api. */
  apiRouters?: Router[];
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

  for (const router of deps.apiRouters ?? []) {
    app.use("/api", router);
  }

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
