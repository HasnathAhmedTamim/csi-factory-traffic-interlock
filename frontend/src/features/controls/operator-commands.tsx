"use client";

import { Hand, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api";
import { PHASES, type Junction, type Phase } from "@/lib/types";
import type { useAction } from "./use-action";

const LABEL: Record<Phase, string> = { NORTH_SOUTH: "N–S", EAST_WEST: "E–W" };

/**
 * Operator intents. Buttons are disabled when the backend would certainly reject them (during an
 * emergency or fail-safe, or while a transition to the other phase runs); the backend still
 * enforces every rule, and rejections are shown with their error code.
 */
export function OperatorCommands({ junction, action }: { junction: Junction; action: ReturnType<typeof useAction> }) {
  const atRest =
    (junction.aspect.stage === "GREEN" && junction.aspect.phase === junction.target_phase) ||
    (junction.aspect.stage === "ALL_RED" && junction.target_phase === null);
  const blockedReason =
    junction.mode === "EMERGENCY"
      ? "Emergency vehicle has priority"
      : junction.mode === "DEGRADED"
        ? "Junction is in fail-safe"
        : null;

  return (
    <section className="space-y-3" aria-labelledby="commands-title">
      <h3 id="commands-title" className="text-sm font-semibold">
        Operator commands
      </h3>
      <div className="grid grid-cols-2 gap-2">
        {PHASES.map((phase) => {
          const busyElsewhere = !atRest && junction.target_phase !== phase;
          const reason = blockedReason ?? (busyElsewhere ? "Transition in progress" : null);
          return (
            <Button
              key={phase}
              variant="secondary"
              disabled={reason !== null || action.isPending(`manual-${phase}`)}
              title={reason ?? undefined}
              onClick={() =>
                action.run(
                  `manual-${phase}`,
                  `Manual GREEN ${LABEL[phase]}`,
                  () => api.command(junction.id, { type: "MANUAL_GREEN_REQUEST", phase }),
                  (d) => d.note,
                )
              }
            >
              <Hand /> Manual GREEN {LABEL[phase]}
            </Button>
          );
        })}
      </div>
      <Button
        variant="outline"
        className="w-full"
        disabled={junction.mode === "EMERGENCY" || action.isPending("return")}
        onClick={() =>
          action.run("return", "Return to automatic", () => api.command(junction.id, { type: "RETURN_TO_AUTOMATIC" }), (d) => d.note)
        }
      >
        <RotateCcw /> Return to automatic
      </Button>
      <p className="text-xs text-muted-foreground">
        {blockedReason
          ? `${blockedReason}: manual GREEN is unavailable.${junction.mode === "DEGRADED" ? " Return to automatic is accepted once ALL_RED is confirmed." : ""}`
          : !atRest
            ? "A transition is running; a request for the other phase would be rejected (409)."
            : "Requests pass through YELLOW and ALL_RED; signals are never set directly."}
      </p>
    </section>
  );
}
