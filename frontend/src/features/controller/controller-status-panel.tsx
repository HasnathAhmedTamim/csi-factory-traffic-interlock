"use client";

import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { DIRECTIONS, type Junction, type SignalColor } from "@/lib/types";
import { formatTime, secondsUntil, useNow } from "@/lib/use-now";
import { cn } from "@/lib/utils";
import { ControllerBadge } from "../intersection/status-badges";

const COLOR: Record<SignalColor, string> = { RED: "text-stop-300", YELLOW: "text-caution-300", GREEN: "text-go-300" };

const LINK_HINT = {
  ONLINE: "The PLC answered its last command.",
  OFFLINE: "The PLC reported itself offline. The junction holds fail-safe ALL RED.",
  UNKNOWN: "No PLC answer since startup or since a command timed out.",
} as const;

/**
 * Controller state from the backend: link status (connectivity) is kept apart from the command
 * lifecycle (sent → acknowledged). Desired = commanded by the backend; actual = confirmed by the PLC.
 */
export function ControllerStatusPanel({ junction }: { junction: Junction }) {
  const now = useNow();
  const { status, pending_command: pending } = junction.controller;
  const timeoutIn = pending ? secondsUntil(pending.timeout_at, now) : null;

  return (
    <Card data-testid="controller-status">
      <CardHeader>
        <CardTitle>Controller state</CardTitle>
        <CardDescription>PLC connectivity and command execution are reported separately.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-2">
          <section className="rounded-lg border p-3" aria-label="PLC connection">
            <div className="mb-2 text-xs tracking-wider text-muted-foreground uppercase">PLC connection</div>
            <ControllerBadge status={status} testId="controller-link" />
            <p className="mt-2 text-xs text-muted-foreground">{LINK_HINT[status]}</p>
          </section>
          <section className="rounded-lg border p-3" aria-label="Command status">
            <div className="mb-2 text-xs tracking-wider text-muted-foreground uppercase">Command status</div>
            {pending ? (
              <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 font-mono text-xs">
                <dt className="text-muted-foreground">ID</dt>
                <dd className="break-all" data-testid="command-id">
                  {pending.id}
                </dd>
                <dt className="text-muted-foreground">Status</dt>
                <dd className="text-caution-300">
                  {pending.response_received_at ? "Response received, processing" : "Sent, awaiting acknowledgement"}
                </dd>
                <dt className="text-muted-foreground">Sent</dt>
                <dd>{formatTime(pending.sent_at)}</dd>
                <dt className="text-muted-foreground">Timeout</dt>
                <dd>
                  {formatTime(pending.timeout_at)}
                  {!pending.response_received_at && timeoutIn !== null && <span className="text-muted-foreground"> · in {timeoutIn}s</span>}
                </dd>
              </dl>
            ) : (
              <p className="text-xs text-muted-foreground">
                No command awaiting acknowledgement. The last command was answered or resolved (see Audit History).
              </p>
            )}
          </section>
        </div>

        <div className="overflow-x-auto rounded-lg border">
          <table className="w-full text-left text-[13px]">
            <thead className="bg-muted/40 text-xs tracking-wide text-muted-foreground uppercase">
              <tr>
                <th className="px-3 py-2 font-medium">Direction</th>
                <th className="px-3 py-2 font-medium">Desired signal</th>
                <th className="px-3 py-2 font-medium">Pending target</th>
                <th className="px-3 py-2 font-medium">Actual signal (PLC)</th>
                <th className="px-3 py-2 font-medium">Confirmed at</th>
              </tr>
            </thead>
            <tbody>
              {DIRECTIONS.map((d) => {
                const s = junction.signals[d];
                const target = pending?.target_signals[d];
                return (
                  <tr key={d} className="border-t border-foreground/5" data-testid={`controller-row-${d}`}>
                    <td className="px-3 py-1.5 font-mono text-xs font-semibold">{d}</td>
                    <td className={cn("px-3 py-1.5 font-mono text-xs font-semibold", COLOR[s.desired])}>{s.desired}</td>
                    <td className={cn("px-3 py-1.5 font-mono text-xs", target ? COLOR[target] : "text-muted-foreground")}>{target ?? "—"}</td>
                    <td className={cn("px-3 py-1.5 font-mono text-xs font-semibold", s.actual ? COLOR[s.actual] : "text-caution-300")}>
                      {s.actual ?? "NOT VERIFIED"}
                    </td>
                    <td className="px-3 py-1.5 font-mono text-xs text-muted-foreground">
                      {s.actual_confirmed_at ? formatTime(s.actual_confirmed_at) : "—"}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </CardContent>
    </Card>
  );
}
