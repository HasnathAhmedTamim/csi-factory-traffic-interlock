import type { AddressInfo } from "node:net";
import { createServer, type Server } from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import { createApp } from "../../../app.js";
import { JunctionChangeBus } from "../application/junction-change-bus.js";
import { streamRouter, type StreamSource } from "./stream-routes.js";

interface SseEvent {
  event: string;
  data: unknown;
}

/** Opens an SSE stream and collects parsed events. */
async function open(url: string) {
  const controller = new AbortController();
  const res = await fetch(url, { signal: controller.signal });
  const events: SseEvent[] = [];
  let buffer = "";
  const done = (async () => {
    if (!res.body) return;
    const decoder = new TextDecoder();
    try {
      for await (const chunk of res.body) {
        buffer += decoder.decode(chunk as Uint8Array, { stream: true });
        let end: number;
        while ((end = buffer.indexOf("\n\n")) >= 0) {
          const block = buffer.slice(0, end);
          buffer = buffer.slice(end + 2);
          const event = /^event: (.*)$/m.exec(block)?.[1];
          const data = /^data: (.*)$/m.exec(block)?.[1];
          if (event && data) events.push({ event, data: JSON.parse(data) });
        }
      }
    } catch {
      // aborted
    }
  })();
  const waitFor = async (count: number, timeoutMs = 2_000) => {
    const start = Date.now();
    while (events.length < count) {
      if (Date.now() - start > timeoutMs) throw new Error(`expected ${count} events, got ${events.length}`);
      await new Promise((r) => setTimeout(r, 10));
    }
  };
  return { res, events, waitFor, close: async () => (controller.abort(), done) };
}

let server: Server | null = null;
afterEach(async () => {
  // Close open streams first, otherwise close() waits for them forever.
  server?.closeAllConnections();
  await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
  server = null;
});

function start(source: StreamSource, bus: JunctionChangeBus, pollMs = 60_000) {
  const app = createApp({
    corsOrigins: [],
    checkDatabase: async () => {},
    apiRouters: [streamRouter(bus, source, { debounceMs: 20, pollMs, heartbeatMs: 60_000 })],
  });
  server = createServer(app).listen(0);
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/junctions`;
}

function fakeJunction() {
  const state = { version: 1, label: "v1", snapshots: 0 };
  const source: StreamSource = {
    snapshot: async (id) => {
      if (id !== "junction-a") return null;
      state.snapshots++;
      return { version: state.version, body: { id, version: state.version, label: state.label } };
    },
    version: async (id) => (id === "junction-a" ? state.version : null),
  };
  return { state, source };
}

describe("GET /api/junctions/:id/stream (SSE)", () => {
  it("sends the current state at once, then again after a published change", async () => {
    const bus = new JunctionChangeBus();
    const { state, source } = fakeJunction();
    const stream = await open(`${start(source, bus)}/junction-a/stream`);
    expect(stream.res.headers.get("content-type")).toMatch(/^text\/event-stream/);
    expect(stream.res.headers.get("cache-control")).toContain("no-cache");

    await stream.waitFor(1);
    expect(stream.events[0]).toEqual({ event: "junction", data: { id: "junction-a", version: 1, label: "v1" } });

    state.version = 2;
    state.label = "v2";
    bus.publish("junction-a");
    await stream.waitFor(2);
    expect(stream.events[1]!.data).toMatchObject({ version: 2, label: "v2" });
    await stream.close();
  });

  it("coalesces a burst of notifications and skips unchanged versions", async () => {
    const bus = new JunctionChangeBus();
    const { state, source } = fakeJunction();
    const stream = await open(`${start(source, bus)}/junction-a/stream`);
    await stream.waitFor(1);
    const before = state.snapshots;

    state.version = 3;
    for (let i = 0; i < 20; i++) bus.publish("junction-a");
    await stream.waitFor(2);
    await new Promise((r) => setTimeout(r, 100));
    expect(state.snapshots - before).toBe(1); // one re-read for the whole burst

    bus.publish("junction-a"); // nothing changed
    await new Promise((r) => setTimeout(r, 100));
    expect(stream.events).toHaveLength(2);
    await stream.close();
  });

  it("notices changes made elsewhere through version polling", async () => {
    const bus = new JunctionChangeBus();
    const { state, source } = fakeJunction();
    const stream = await open(`${start(source, bus, 30)}/junction-a/stream`);
    await stream.waitFor(1);
    state.version = 7; // no notification on this instance
    await stream.waitFor(2);
    expect(stream.events[1]!.data).toMatchObject({ version: 7 });
    await stream.close();
  });

  it("returns 404 for an unknown junction", async () => {
    const res = await fetch(`${start(fakeJunction().source, new JunctionChangeBus())}/nowhere/stream`);
    expect(res.status).toBe(404);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("JUNCTION_NOT_FOUND");
  });

  it("stops listening when the client disconnects", async () => {
    const bus = new JunctionChangeBus();
    const { state, source } = fakeJunction();
    const stream = await open(`${start(source, bus)}/junction-a/stream`);
    await stream.waitFor(1);
    await stream.close();
    await new Promise((r) => setTimeout(r, 50));

    const before = state.snapshots;
    state.version = 9;
    bus.publish("junction-a");
    await new Promise((r) => setTimeout(r, 100));
    expect(state.snapshots).toBe(before); // no reads for a closed stream
  });
});
