import { describe, expect, it } from "vitest";
import { KeyedSerialQueue } from "./keyed-serial-queue.js";

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("KeyedSerialQueue", () => {
  it("runs tasks for the same key one at a time, in submission order", async () => {
    const queue = new KeyedSerialQueue();
    const log: string[] = [];
    let running = 0;
    let maxRunning = 0;

    const task = (name: string, ms: number) => async () => {
      running++;
      maxRunning = Math.max(maxRunning, running);
      log.push(`start ${name}`);
      await delay(ms);
      log.push(`end ${name}`);
      running--;
      return name;
    };

    const results = await Promise.all([
      queue.run("j1", task("a", 30)),
      queue.run("j1", task("b", 5)),
      queue.run("j1", task("c", 15)),
    ]);

    expect(results).toEqual(["a", "b", "c"]);
    expect(maxRunning).toBe(1);
    expect(log).toEqual(["start a", "end a", "start b", "end b", "start c", "end c"]);
  });

  it("runs different keys in parallel", async () => {
    const queue = new KeyedSerialQueue();
    let running = 0;
    let maxRunning = 0;
    const task = async () => {
      running++;
      maxRunning = Math.max(maxRunning, running);
      await delay(20);
      running--;
    };
    await Promise.all([queue.run("j1", task), queue.run("j2", task), queue.run("j3", task)]);
    expect(maxRunning).toBe(3);
  });

  it("keeps processing after a task fails and returns the failure to its caller", async () => {
    const queue = new KeyedSerialQueue();
    const failing = queue.run("j1", async () => {
      throw new Error("boom");
    });
    const next = queue.run("j1", async () => "ok");
    await expect(failing).rejects.toThrow("boom");
    await expect(next).resolves.toBe("ok");
  });

  it("idle() waits for all work, including work queued while waiting", async () => {
    const queue = new KeyedSerialQueue();
    const done: string[] = [];
    void queue.run("j1", async () => {
      await delay(20);
      done.push("a");
      void queue.run("j2", async () => {
        await delay(20);
        done.push("b");
      });
    });
    await queue.idle();
    expect(done).toEqual(["a", "b"]);
    expect(queue.activeKeys).toBe(0);
  });

  it("forgets idle keys", async () => {
    const queue = new KeyedSerialQueue();
    await queue.run("j1", async () => undefined);
    await delay(0);
    expect(queue.activeKeys).toBe(0);
  });
});
