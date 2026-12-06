"use client";

import { Zap } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { api, type ApiResult } from "@/lib/api";
import { DIRECTIONS, PHASE_OF, type Direction, type Junction, type TelemetryEventBody } from "@/lib/types";
import { cn } from "@/lib/utils";

interface Row {
  label: string;
  result: ApiResult<unknown> | null;
}

const pick = <T,>(items: readonly T[]) => items[Math.floor(Math.random() * items.length)]!;

function describe(result: ApiResult<unknown>): string {
  if (!result.ok) return `${result.error!.code}: ${result.error!.message}`;
  const d = result.data as { duplicate?: boolean; outcome?: string; status?: string; note?: string | null };
  if (d.duplicate) return `duplicate (already ${d.outcome}) — not applied again`;
  if (d.outcome) return `${d.outcome}${d.note ? `: ${d.note}` : ""}`;
  return `${d.status ?? "OK"}${d.note ? `: ${d.note}` : ""}`;
}

/**
 * Fires 5 varied requests at the same instant. The backend serialises them per junction (in-process
 * queue + database row lock), so the result is consistent whatever the arrival order: no conflicting
 * greens, no double-counted duplicate, and the emergency is served through YELLOW → ALL_RED → GREEN.
 */
export function StressTest({ junction }: { junction: Junction }) {
  const [rows, setRows] = useState<Row[]>([]);
  const [running, setRunning] = useState(false);

  const run = async () => {
    setRunning(true);
    const truckDir: Direction = pick(DIRECTIONS);
    const emergencyDir = pick(DIRECTIONS.filter((d) => PHASE_OF[d] !== PHASE_OF[truckDir]));
    const stamp = new Date().toISOString();
    const id = crypto.randomUUID().slice(0, 6);
    const truck: TelemetryEventBody = {
      event_id: `stress-${id}-truck`,
      junction_id: junction.id,
      vehicle_id: `truck-${id}`,
      vehicle_type: "TRUCK",
      direction: truckDir,
      event_type: "VEHICLE_ARRIVED",
      sequence_no: 1,
      timestamp: stamp,
    };
    const plan: Array<[string, () => Promise<ApiResult<unknown>>]> = [
      [`TRUCK arrives ${truckDir}`, () => api.telemetry(truck)],
      [
        `EMERGENCY arrives ${emergencyDir}`,
        () =>
          api.telemetry({
            ...truck,
            event_id: `stress-${id}-emg`,
            vehicle_id: `ambulance-${id}`,
            vehicle_type: "EMERGENCY",
            direction: emergencyDir,
          }),
      ],
      [
        `MANUAL_GREEN_REQUEST ${PHASE_OF[truckDir]}`,
        () => api.command(junction.id, { type: "MANUAL_GREEN_REQUEST", phase: PHASE_OF[truckDir] }),
      ],
      [`Duplicate of the TRUCK event`, () => api.telemetry({ ...truck })],
      [
        `FORKLIFT arrives ${pick(DIRECTIONS)}`,
        () =>
          api.telemetry({ ...truck, event_id: `stress-${id}-fork`, vehicle_id: `fork-${id}`, vehicle_type: "FORKLIFT", direction: pick(DIRECTIONS) }),
      ],
    ];
    setRows(plan.map(([label]) => ({ label, result: null })));
    // All requests leave together; each row fills in as its response arrives.
    await Promise.all(
      plan.map(([, request], i) =>
        request().then((result) => setRows((prev) => prev.map((row, j) => (j === i ? { ...row, result } : row)))),
      ),
    );
    setRunning(false);
  };

  return (
    <section className="space-y-3" aria-labelledby="stress-title">
      <div className="flex items-center justify-between gap-2">
        <h3 id="stress-title" className="text-sm font-semibold">
          Concurrent stress test
        </h3>
        <Button onClick={run} disabled={running} data-testid="stress-test">
          <Zap /> {running ? "Running…" : "Run stress test"}
        </Button>
      </div>
      {rows.length > 0 && (
        <ol className="space-y-1" data-testid="stress-results">
          {rows.map((row, i) => (
            <li key={i} className="rounded-md border border-white/10 p-2 font-mono text-xs">
              <div className="flex items-center justify-between gap-2">
                <span>
                  {i + 1}. {row.label}
                </span>
                {row.result ? (
                  <span
                    className={cn(
                      "shrink-0 rounded px-1.5",
                      row.result.ok ? "bg-emerald-500/15 text-emerald-300" : "bg-amber-500/15 text-amber-300",
                    )}
                  >
                    {row.result.status || "ERR"} · {Math.round(row.result.ms)} ms
                  </span>
                ) : (
                  <span className="shrink-0 text-muted-foreground">sending…</span>
                )}
              </div>
              {row.result && <div className="mt-0.5 text-muted-foreground">{describe(row.result)}</div>}
            </li>
          ))}
        </ol>
      )}
      <p className="text-xs text-muted-foreground">
        Fires 5 requests at once. Expect: the duplicate is answered without being applied, a manual request during the
        emergency is rejected (409) or superseded, the emergency is served through YELLOW → ALL_RED → GREEN, and the
        conflict check above stays green.
      </p>
    </section>
  );
}
