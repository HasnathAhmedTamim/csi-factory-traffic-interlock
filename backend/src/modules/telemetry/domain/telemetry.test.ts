import { describe, expect, it } from "vitest";
import {
  decideVehicleUpdate,
  emptyQueueSnapshot,
  vehiclePriority,
  type TelemetryEvent,
  type VehicleState,
} from "./telemetry.js";

const t = (s: number) => new Date(Date.UTC(2026, 0, 1, 8, 0, s));

function event(overrides: Partial<TelemetryEvent> = {}): TelemetryEvent {
  return {
    eventId: "e1",
    junctionId: "junction-a",
    vehicleId: "truck-1",
    vehicleType: "TRUCK",
    direction: "NORTH",
    eventType: "VEHICLE_ARRIVED",
    sequenceNo: 1,
    occurredAt: t(0),
    ...overrides,
  };
}

function waiting(overrides: Partial<VehicleState> = {}): VehicleState {
  return {
    vehicleId: "truck-1",
    vehicleType: "TRUCK",
    direction: "NORTH",
    status: "WAITING",
    arrivedAt: t(0),
    clearedAt: null,
    lastSequenceNo: 1,
    ...overrides,
  };
}

/** Applies events in order and returns each outcome plus the final vehicle state. */
function replay(events: TelemetryEvent[]) {
  let state: VehicleState | null = null;
  const outcomes = events.map((e) => {
    const d = decideVehicleUpdate(state, e);
    if (d.next) state = d.next;
    return d.outcome;
  });
  return { outcomes, state: state as VehicleState | null };
}

describe("vehicle priority", () => {
  it("orders EMERGENCY > TRUCK > FORKLIFT > EMPLOYEE_VEHICLE", () => {
    expect(vehiclePriority("EMERGENCY")).toBeLessThan(vehiclePriority("TRUCK"));
    expect(vehiclePriority("TRUCK")).toBeLessThan(vehiclePriority("FORKLIFT"));
    expect(vehiclePriority("FORKLIFT")).toBeLessThan(vehiclePriority("EMPLOYEE_VEHICLE"));
  });
});

describe("VEHICLE_ARRIVED", () => {
  it("adds a new vehicle to the queue at the event's time", () => {
    const d = decideVehicleUpdate(null, event({ occurredAt: t(5) }));
    expect(d.outcome).toBe("APPLIED");
    expect(d.next).toMatchObject({ status: "WAITING", direction: "NORTH", arrivedAt: t(5), lastSequenceNo: 1 });
  });

  it("re-queues a vehicle that had cleared earlier", () => {
    const d = decideVehicleUpdate(
      waiting({ status: "CLEARED", clearedAt: t(3), lastSequenceNo: 2 }),
      event({ sequenceNo: 3, occurredAt: t(9) }),
    );
    expect(d.outcome).toBe("APPLIED");
    expect(d.next).toMatchObject({ status: "WAITING", arrivedAt: t(9), clearedAt: null, lastSequenceNo: 3 });
  });

  it("does not count a vehicle twice when it is already waiting at the same approach", () => {
    const d = decideVehicleUpdate(waiting(), event({ sequenceNo: 2, occurredAt: t(30) }));
    expect(d.outcome).toBe("IGNORED_NO_EFFECT");
    expect(d.next).toMatchObject({ status: "WAITING", arrivedAt: t(0), lastSequenceNo: 2 });
  });

  it("moves a waiting vehicle to the newly reported approach", () => {
    const d = decideVehicleUpdate(waiting(), event({ sequenceNo: 2, direction: "EAST", occurredAt: t(30) }));
    expect(d.outcome).toBe("APPLIED");
    expect(d.next).toMatchObject({ direction: "EAST", status: "WAITING", arrivedAt: t(30) });
  });
});

describe("VEHICLE_CLEARED", () => {
  it("clears a waiting vehicle", () => {
    const d = decideVehicleUpdate(waiting(), event({ eventType: "VEHICLE_CLEARED", sequenceNo: 2, occurredAt: t(8) }));
    expect(d.outcome).toBe("APPLIED");
    expect(d.next).toMatchObject({ status: "CLEARED", clearedAt: t(8), lastSequenceNo: 2 });
  });

  it("clears by vehicle id even if the reported direction differs, and notes it", () => {
    const d = decideVehicleUpdate(waiting(), event({ eventType: "VEHICLE_CLEARED", sequenceNo: 2, direction: "WEST" }));
    expect(d.outcome).toBe("APPLIED");
    expect(d.next!.direction).toBe("NORTH");
    expect(d.note).toMatch(/reported WEST/);
  });

  it("never removes a vehicle that was not waiting (queue cannot go negative)", () => {
    const unknown = decideVehicleUpdate(null, event({ eventType: "VEHICLE_CLEARED" }));
    expect(unknown.outcome).toBe("IGNORED_NO_EFFECT");
    expect(unknown.next!.status).toBe("CLEARED");

    const twice = decideVehicleUpdate(
      waiting({ status: "CLEARED", lastSequenceNo: 2 }),
      event({ eventType: "VEHICLE_CLEARED", sequenceNo: 3 }),
    );
    expect(twice.outcome).toBe("IGNORED_NO_EFFECT");
    expect(twice.next!.status).toBe("CLEARED");
  });
});

describe("sequence_no ordering", () => {
  it("ignores events whose sequence_no is not newer (equal or lower)", () => {
    for (const sequenceNo of [5, 4, 0]) {
      const d = decideVehicleUpdate(waiting({ lastSequenceNo: 5 }), event({ eventType: "VEHICLE_CLEARED", sequenceNo }));
      expect(d.outcome).toBe("IGNORED_STALE");
      expect(d.next).toBeNull();
    }
  });

  it("CLEARED arriving before its ARRIVED: the late ARRIVED is stale and the vehicle is never counted", () => {
    const { outcomes, state } = replay([
      event({ eventId: "c", eventType: "VEHICLE_CLEARED", sequenceNo: 2 }),
      event({ eventId: "a", eventType: "VEHICLE_ARRIVED", sequenceNo: 1 }),
    ]);
    expect(outcomes).toEqual(["IGNORED_NO_EFFECT", "IGNORED_STALE"]);
    expect(state!.status).toBe("CLEARED");
  });

  it("gives the same final state for any delivery order of one arrive/clear pair", () => {
    const arrive = event({ eventId: "a", sequenceNo: 1 });
    const clear = event({ eventId: "c", eventType: "VEHICLE_CLEARED", sequenceNo: 2 });
    expect(replay([arrive, clear]).state!.status).toBe("CLEARED");
    expect(replay([clear, arrive]).state!.status).toBe("CLEARED");
  });

  it("handles a long out-of-order stream and ends in the state of the highest sequence_no", () => {
    const stream = [3, 1, 4, 2, 6, 5].map((n) =>
      event({ eventId: `e${n}`, sequenceNo: n, eventType: n % 2 === 1 ? "VEHICLE_ARRIVED" : "VEHICLE_CLEARED" }),
    );
    const { state } = replay(stream);
    expect(state!.lastSequenceNo).toBe(6);
    expect(state!.status).toBe("CLEARED"); // seq 6 is a clearance
  });
});

describe("emptyQueueSnapshot", () => {
  it("has every direction with zero vehicles of every type", () => {
    const snapshot = emptyQueueSnapshot();
    expect(Object.keys(snapshot).sort()).toEqual(["EAST", "NORTH", "SOUTH", "WEST"]);
    expect(snapshot.NORTH).toEqual({
      total: 0,
      byType: { EMERGENCY: 0, TRUCK: 0, FORKLIFT: 0, EMPLOYEE_VEHICLE: 0 },
      oldestArrivedAt: null,
    });
  });
});
