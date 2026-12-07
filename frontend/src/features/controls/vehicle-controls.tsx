"use client";

import { Siren, Truck, LogOut } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { ConfirmAction } from "@/components/ui/confirm-action";
import { Label } from "@/components/ui/label";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { api } from "@/lib/api";
import { DIRECTIONS, VEHICLE_TYPES, type Direction, type Junction, type VehicleType } from "@/lib/types";
import type { useAction } from "./use-action";

const newId = () => crypto.randomUUID().slice(0, 8);

export function arrival(junctionId: string, direction: Direction, vehicleType: VehicleType) {
  return api.telemetry({
    event_id: `ui-${crypto.randomUUID()}`,
    junction_id: junctionId,
    vehicle_id: `${vehicleType.toLowerCase().replace("_vehicle", "")}-${newId()}`,
    vehicle_type: vehicleType,
    direction,
    event_type: "VEHICLE_ARRIVED",
    sequence_no: 1,
    timestamp: new Date().toISOString(),
  });
}

export function VehicleControls({ junction, action }: { junction: Junction; action: ReturnType<typeof useAction> }) {
  const [direction, setDirection] = useState<Direction>("NORTH");
  const [vehicleType, setVehicleType] = useState<VehicleType>("TRUCK");
  const oldest = junction.waiting.find((v) => v.direction === direction);

  const clear = () =>
    oldest &&
    action.run(
      "clear",
      `Cleared ${oldest.vehicle_id}`,
      () =>
        api.telemetry({
          event_id: `ui-${crypto.randomUUID()}`,
          junction_id: junction.id,
          vehicle_id: oldest.vehicle_id,
          vehicle_type: oldest.vehicle_type,
          direction: oldest.direction,
          event_type: "VEHICLE_CLEARED",
          sequence_no: oldest.last_sequence_no + 1,
          timestamp: new Date().toISOString(),
        }),
      (d) => `${d.outcome}: ${d.note ?? ""}`,
    );

  return (
    <section className="space-y-3" aria-labelledby="vehicles-title">
      <h3 id="vehicles-title" className="text-sm font-semibold">
        Vehicles
      </h3>
      <div className="space-y-1.5">
        <Label>Direction</Label>
        <div className="grid grid-cols-4 gap-1" role="radiogroup" aria-label="Direction">
          {DIRECTIONS.map((d) => (
            <Button
              key={d}
              size="sm"
              variant={d === direction ? "default" : "outline"}
              role="radio"
              aria-checked={d === direction}
              onClick={() => setDirection(d)}
            >
              {d}
              <span className="text-[10px] opacity-70">({junction.queues[d].total})</span>
            </Button>
          ))}
        </div>
      </div>
      <div className="flex flex-wrap items-end gap-2">
        <div className="space-y-1.5">
          <Label htmlFor="vehicle-type">Vehicle type</Label>
          <NativeSelect
            id="vehicle-type"
            value={vehicleType}
            onChange={(e) => setVehicleType(e.target.value as VehicleType)}
          >
            {VEHICLE_TYPES.filter((t) => t !== "EMERGENCY").map((t) => (
              <NativeSelectOption key={t} value={t}>
                {t}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </div>
        <Button
          disabled={action.isPending("arrive")}
          onClick={() =>
            action.run(
              "arrive",
              `${vehicleType} arrived ${direction}`,
              () => arrival(junction.id, direction, vehicleType),
              (d) => `${d.outcome}: ${d.note ?? ""}`,
            )
          }
        >
          <Truck /> Arrive
        </Button>
        <Button variant="outline" disabled={!oldest || action.isPending("clear")} onClick={clear} title={oldest ? undefined : `No vehicle waiting ${direction}`}>
          <LogOut /> Clear oldest
        </Button>
      </div>
      <ConfirmAction
        tone="danger"
        title={`Emergency vehicle arriving ${direction}?`}
        description="This sends a real EMERGENCY arrival. The junction pre-empts through YELLOW → ALL RED → GREEN for this approach, and operator commands are locked until the vehicle clears."
        details={
          <span className="font-mono">
            VEHICLE_ARRIVED · EMERGENCY · {direction} · junction {junction.id}
          </span>
        }
        onConfirm={() =>
          action.run(
            "emergency",
            `Emergency vehicle arrived ${direction}`,
            () => arrival(junction.id, direction, "EMERGENCY"),
            (d) => `${d.outcome}: ${d.note ?? ""}`,
          )
        }
        trigger={(open) => (
          <Button variant="destructive" className="h-10 w-full text-sm font-semibold ring-1 ring-stop-500/50" disabled={action.isPending("emergency")} onClick={open}>
            <Siren /> Emergency vehicle arrives {direction}
          </Button>
        )}
      />
      <p className="text-xs text-muted-foreground">
        {oldest
          ? `Clear oldest removes ${oldest.vehicle_id} (${oldest.vehicle_type}) with sequence_no ${oldest.last_sequence_no + 1}.`
          : `No vehicle is waiting ${direction}.`}
      </p>
    </section>
  );
}
