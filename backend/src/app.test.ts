import request from "supertest";
import { describe, expect, it } from "vitest";
import { createApp } from "./app.js";
import { loadEnv } from "./config/env.js";

const corsOrigins = ["http://localhost:3000"];

describe("GET /api/health", () => {
  it("returns 200 when the database is reachable", async () => {
    const app = createApp({ corsOrigins, checkDatabase: async () => {} });
    const res = await request(app).get("/api/health");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: "ok", database: "up" });
  });

  it("returns 503 when the database is unreachable", async () => {
    const app = createApp({
      corsOrigins,
      checkDatabase: async () => {
        throw new Error("connection refused");
      },
    });
    const res = await request(app).get("/api/health");
    expect(res.status).toBe(503);
    expect(res.body).toEqual({ status: "degraded", database: "down" });
  });

  it("allows the configured CORS origin", async () => {
    const app = createApp({ corsOrigins, checkDatabase: async () => {} });
    const res = await request(app).get("/api/health").set("Origin", "http://localhost:3000");
    expect(res.headers["access-control-allow-origin"]).toBe("http://localhost:3000");
  });
});

describe("error handling", () => {
  const app = createApp({ corsOrigins, checkDatabase: async () => {} });

  it("returns a JSON 404 for unknown routes", async () => {
    const res = await request(app).get("/api/does-not-exist");
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe("NOT_FOUND");
  });

  it("returns 400 for malformed JSON bodies", async () => {
    const res = await request(app)
      .post("/api/health")
      .set("Content-Type", "application/json")
      .send("{ not json");
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("MALFORMED_JSON");
  });
});

describe("loadEnv", () => {
  it("parses valid configuration", () => {
    const env = loadEnv({
      DATABASE_URL: "postgresql://u:p@localhost:5432/db",
      PORT: "4100",
      CORS_ORIGIN: "http://a.test, http://b.test",
    });
    expect(env.PORT).toBe(4100);
    expect(env.CORS_ORIGIN).toEqual(["http://a.test", "http://b.test"]);
  });

  it("rejects a missing DATABASE_URL", () => {
    expect(() => loadEnv({})).toThrow(/DATABASE_URL/);
  });
});
