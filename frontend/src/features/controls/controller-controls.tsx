"use client";

import { Check, Clock, PlugZap, X } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { api, ApiError } from "@/lib/api";
import { DIRECTIONS, type Junction, type PlcMode } from "@/lib/types";
import { secondsUntil, useNow } from "@/lib/use-now";
import type { useAction } from "./use-action";

/**
 * Simulated PLC. In AUTO_ACK it acknowledges every command by itself (~300 ms); in MANUAL the
 * pending command waits for one of the responses below, or times out.
 */
export function ControllerControls({ junction, action }: { junction: Junction; action: ReturnType<typeof useAction> }) {
  const now = useNow();
  const [mode, setMode] = useState<PlcMode | null>(null);
  const pending = junction.controller.pending_command;

  const loadMode = useCallback(() => {
    api
      .plcMode(junction.id)
      .then((r) => setMode(r.mode))
      .catch(() => setMode(null));
  }, [junction.id]);
  useEffect(loadMode, [loadMode]);

  const switchMode = async (next: PlcMode) => {
    try {
      setMode((await api.setPlcMode(junction.id, next)).mode);
      toast.success(`Simulated PLC: ${next}`);
    } catch (e) {
      toast.error("Could not switch PLC mode", { description: e instanceof ApiError ? e.message : String(e) });
    }
  };

  const respond = (status: "ACK" | "NACK" | "OFFLINE", delayMs = 0) =>
    pending &&
    action.run(
      `plc-${status}-${delayMs}`,
      delayMs ? `Delayed ${status} (${delayMs / 1000}s)` : `Controller ${status}`,
      () => api.controllerResponse({ command_id: pending.id, junction_id: junction.id, status, delay_ms: delayMs || undefined }),
      (d) => (d.scheduled ? "scheduled" : d.applied ? "applied" : `ignored (${d.ignored}): ${d.message}`),
    );

  const target = pending ? DIRECTIONS.map((d) => `${d[0]}:${pending.target_signals[d][0]}`).join(" ") : null;

  return (
    <section className="space-y-3" aria-labelledby="controller-title">
      <div className="flex items-center justify-between gap-2">
        <h3 id="controller-title" className="text-sm font-semibold">
          Controller (simulated PLC)
        </h3>
        <div className="flex rounded-lg border border-white/10 p-0.5" role="radiogroup" aria-label="PLC mode">
          {(["AUTO_ACK", "MANUAL"] as const).map((m) => (
            <Button
              key={m}
              size="xs"
              variant={mode === m ? "default" : "ghost"}
              role="radio"
              aria-checked={mode === m}
              onClick={() => switchMode(m)}
            >
              {m}
            </Button>
          ))}
        </div>
      </div>

      <div className="rounded-lg border border-white/10 p-2 font-mono text-xs" data-testid="controller-pending">
        {pending ? (
          <>
            <div>
              Pending <span className="text-foreground">{pending.id.slice(0, 8)}</span> → {target}
            </div>
            <div className="text-muted-foreground">
              {pending.response_received_at
                ? "response received, processing…"
                : `times out in ${secondsUntil(pending.timeout_at, now)}s`}
            </div>
          </>
        ) : (
          <span className="text-muted-foreground">No command pending</span>
        )}
      </div>

      <div className="grid grid-cols-2 gap-2">
        <Button size="sm" disabled={!pending || action.isPending("plc-ACK-0")} onClick={() => respond("ACK")}>
          <Check /> ACK
        </Button>
        <Button size="sm" variant="secondary" disabled={!pending || action.isPending("plc-ACK-3000")} onClick={() => respond("ACK", 3000)}>
          <Clock /> Delayed ACK 3s
        </Button>
        <Button size="sm" variant="destructive" disabled={!pending || action.isPending("plc-NACK-0")} onClick={() => respond("NACK")}>
          <X /> NACK
        </Button>
        <Button size="sm" variant="destructive" disabled={!pending || action.isPending("plc-OFFLINE-0")} onClick={() => respond("OFFLINE")}>
          <PlugZap /> OFFLINE
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">
        {mode === "MANUAL"
          ? "Commands wait for your response. No response within the timeout puts the junction in fail-safe."
          : "AUTO_ACK answers commands within ~300 ms. Switch to MANUAL to answer them yourself."}
      </p>
    </section>
  );
}
