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
    ? "text-red-300"
    : type.includes("NACK") || type.includes("OFFLINE") || type.includes("TIMEOUT") || type.includes("REJECTED")
      ? "text-amber-300"
      : type.includes("TELEMETRY")
        ? "text-sky-300"
        : "text-foreground";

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
          <div role="alert" className="mb-2 rounded-lg border border-red-500/40 bg-red-500/10 p-2 text-sm text-red-300">
            Could not load history — {error}
          </div>
        )}
        <div className="max-h-[420px] overflow-auto rounded-lg border border-white/10">
          <table className="w-full text-left text-xs">
            <thead className="sticky top-0 bg-card font-mono text-muted-foreground">
              <tr>
                <th className="px-2 py-1.5 font-normal">Time</th>
                <th className="px-2 py-1.5 font-normal">Event</th>
                <th className="hidden px-2 py-1.5 font-normal sm:table-cell">Dir</th>
                <th className="hidden px-2 py-1.5 font-normal sm:table-cell">Mode</th>
                <th className="px-2 py-1.5 font-normal">Details</th>
              </tr>
            </thead>
            <tbody>
              {items.map((e) => (
                <tr key={e.id} className="border-t border-white/5 align-top" data-testid="audit-row" data-event-type={e.event_type}>
                  <td className="px-2 py-1 font-mono whitespace-nowrap text-muted-foreground">{formatTime(e.created_at)}</td>
                  <td className={cn("px-2 py-1 font-mono whitespace-nowrap", TYPE_STYLE(e.event_type))}>{e.event_type}</td>
                  <td className="hidden px-2 py-1 font-mono sm:table-cell">{e.direction ?? "—"}</td>
                  <td className="hidden px-2 py-1 font-mono sm:table-cell">{e.mode}</td>
                  <td className="px-2 py-1">{e.message}</td>
                </tr>
              ))}
              {!loading && items.length === 0 && !error && (
                <tr>
                  <td colSpan={5} className="px-2 py-6 text-center text-muted-foreground">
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
