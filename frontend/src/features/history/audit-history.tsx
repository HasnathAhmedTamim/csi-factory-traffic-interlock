"use client";

import { RefreshCw } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { api, ApiError } from "@/lib/api";
import { AUDIT_EVENT_TYPES, DIRECTIONS, OPERATING_MODES, type AuditEntry } from "@/lib/types";
import { formatTime } from "@/lib/use-now";
import { cn } from "@/lib/utils";

interface Filters {
  eventType: string;
  direction: string;
  mode: string;
}

const TYPE_STYLE = (type: string) =>
  type.includes("EMERGENCY")
    ? "text-stop-300"
    : type.includes("NACK") || type.includes("OFFLINE") || type.includes("TIMEOUT") || type.includes("REJECTED")
      ? "text-caution-300"
      : type.includes("TELEMETRY")
        ? "text-info-300"
        : "text-foreground";

type Tone = "go" | "stop" | "neutral";

/**
 * The outcome the backend actually recorded with the event (its `data`), never one inferred from the
 * event type: telemetry `outcome`, an operator command's rejection `code`, or the signals a PLC
 * `reported`. Null when nothing was recorded; the table then shows a neutral dash.
 */
function recordedResult(entry: AuditEntry): { text: string; tone: Tone } | null {
  const data = entry.data as Record<string, unknown> | null;
  if (!data || typeof data !== "object") return null;
  if (typeof data.outcome === "string") return { text: data.outcome, tone: data.outcome === "APPLIED" ? "go" : "neutral" };
  if (typeof data.code === "string") return { text: data.code, tone: "stop" };
  if (data.reported && typeof data.reported === "object") {
    const r = data.reported as Record<string, string>;
    return { text: `reported ${DIRECTIONS.map((d) => `${d[0]}:${r[d]?.[0] ?? "?"}`).join(" ")}`, tone: "neutral" };
  }
  return null;
}

/** Vehicle id as recorded: in `data` when present, else in the telemetry message ("VEHICLE_ARRIVED TRUCK truck-1: …"). */
function recordedVehicleId(entry: AuditEntry): string | null {
  const data = entry.data as Record<string, unknown> | null;
  if (data && typeof data.vehicleId === "string") return data.vehicleId;
  return /^VEHICLE_(?:ARRIVED|CLEARED) [A-Z_]+ (\S+?):/.exec(entry.message)?.[1] ?? null;
}

const RESULT_TONE: Record<Tone, string> = {
  go: "bg-go-500/15 text-go-300",
  stop: "bg-stop-500/15 text-stop-300",
  neutral: "bg-foreground/5 text-muted-foreground",
};

/** Immutable audit history from the backend, filtered server-side and refreshed on live changes. */
export function AuditHistory({ junctionId, version }: { junctionId: string; version: number | null }) {
  const [filters, setFilters] = useState<Filters>({ eventType: "", direction: "", mode: "" });
  const [items, setItems] = useState<AuditEntry[]>([]);
  const [nextBeforeId, setNextBeforeId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const request = useRef(0);

  const load = useCallback(
    async (beforeId?: string) => {
      const ticket = ++request.current;
      setLoading(true);
      try {
        const page = await api.history(junctionId, { ...filters, beforeId, limit: 25 });
        if (ticket !== request.current) return; // a newer request (filters/junction changed) wins
        setItems((prev) => (beforeId ? [...prev, ...page.items] : page.items));
        setNextBeforeId(page.next_before_id);
        setError(null);
      } catch (e) {
        if (ticket !== request.current) return;
        setError(e instanceof ApiError ? `${e.code}: ${e.message}` : String(e));
      } finally {
        if (ticket === request.current) setLoading(false);
      }
    },
    [junctionId, filters],
  );

  // Reload on junction/filter change, and (debounced) whenever the live junction version changes.
  useEffect(() => {
    const timer = setTimeout(() => void load(), version === null ? 0 : 600);
    return () => clearTimeout(timer);
  }, [load, version]);

  const select = (key: keyof Filters, label: string, options: readonly string[]) => (
    <div className="space-y-1.5">
      <Label htmlFor={`filter-${key}`}>{label}</Label>
      <NativeSelect
        id={`filter-${key}`}
        size="sm"
        value={filters[key]}
        onChange={(e) => setFilters((f) => ({ ...f, [key]: e.target.value }))}
      >
        <NativeSelectOption value="">All</NativeSelectOption>
        {options.map((o) => (
          <NativeSelectOption key={o} value={o}>
            {o}
          </NativeSelectOption>
        ))}
      </NativeSelect>
    </div>
  );

  return (
    <Card data-testid="audit-history">
      <CardHeader className="flex flex-row flex-wrap items-end justify-between gap-3">
        <CardTitle>Audit history</CardTitle>
        <div className="flex flex-wrap items-end gap-2">
          {select("eventType", "Event type", AUDIT_EVENT_TYPES)}
          {select("direction", "Direction", DIRECTIONS)}
          {select("mode", "Mode", OPERATING_MODES)}
          <Button size="sm" variant="outline" onClick={() => load()} disabled={loading} aria-label="Refresh history">
            <RefreshCw className={cn(loading && "animate-spin")} />
          </Button>
        </div>
      </CardHeader>
      <CardContent>
        {error && (
          <div role="alert" className="mb-2 rounded-lg border border-stop-500/40 bg-stop-500/10 p-2 text-sm text-stop-300">
            Could not load history — {error}
          </div>
        )}
        <div className="max-h-[620px] overflow-auto rounded-lg border border-white/10">
          <table className="w-full min-w-[960px] text-left text-[13px]">
            <thead className="sticky top-0 z-10 border-b border-white/10 bg-card text-xs tracking-wide text-muted-foreground uppercase">
              <tr>
                <th className="px-3 py-2 font-medium">Timestamp</th>
                <th className="px-3 py-2 font-medium">Event type</th>
                <th className="px-3 py-2 font-medium">Junction</th>
                <th className="px-3 py-2 font-medium">Direction</th>
                <th className="px-3 py-2 font-medium">Vehicle ID</th>
                <th className="px-3 py-2 font-medium">Mode</th>
                <th className="px-3 py-2 font-medium">Result</th>
                <th className="px-3 py-2 font-medium">Details</th>
              </tr>
            </thead>
            <tbody>
              {items.map((e) => {
                const result = recordedResult(e);
                return (
                  <tr
                    key={e.id}
                    className="border-t border-white/5 align-top odd:bg-white/[0.02] hover:bg-white/[0.05]"
                    data-testid="audit-row"
                    data-event-type={e.event_type}
                  >
                    <td className="px-3 py-1.5 font-mono whitespace-nowrap text-muted-foreground" title={e.created_at}>
                      {new Date(e.created_at).toLocaleDateString()} {formatTime(e.created_at)}
                    </td>
                    <td className="px-3 py-1.5 whitespace-nowrap">
                      <span className={cn("rounded bg-white/5 px-1.5 py-0.5 font-mono text-xs", TYPE_STYLE(e.event_type))}>
                        {e.event_type}
                      </span>
                    </td>
                    <td className="px-3 py-1.5 font-mono text-xs whitespace-nowrap">{junctionId}</td>
                    <td className="px-3 py-1.5 font-mono text-xs">{e.direction ?? "—"}</td>
                    <td className="px-3 py-1.5 font-mono text-xs whitespace-nowrap">{recordedVehicleId(e) ?? "—"}</td>
                    <td className="px-3 py-1.5 font-mono text-xs">{e.mode}</td>
                    <td className="px-3 py-1.5 whitespace-nowrap" data-testid="audit-result">
                      {result ? (
                        <span className={cn("rounded px-1.5 py-0.5 font-mono text-xs", RESULT_TONE[result.tone])}>{result.text}</span>
                      ) : (
                        <span className="text-muted-foreground" title="No outcome recorded with this event">
                          —
                        </span>
                      )}
                    </td>
                    <td className="px-3 py-1.5 leading-snug">{e.message}</td>
                  </tr>
                );
              })}
              {loading && items.length === 0 &&
                Array.from({ length: 6 }, (_, i) => (
                  <tr key={`skeleton-${i}`} aria-hidden>
                    <td colSpan={8} className="px-3 py-1.5">
                      <div className="h-5 animate-pulse rounded bg-foreground/5" />
                    </td>
                  </tr>
                ))}
              {!loading && items.length === 0 && !error && (
                <tr>
                  <td colSpan={8} className="px-2 py-8 text-center text-muted-foreground">
                    No entries match these filters.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        {nextBeforeId && (
          <Button size="sm" variant="ghost" className="mt-2" disabled={loading} onClick={() => load(nextBeforeId)}>
            Load older entries
          </Button>
        )}
      </CardContent>
    </Card>
  );
}
