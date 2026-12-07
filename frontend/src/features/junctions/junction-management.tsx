"use client";

import { Lock } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { formatTime } from "@/lib/use-now";
import { cn } from "@/lib/utils";
import { useConsole } from "../console-context";
import { ControllerBadge, ModeBadge } from "../intersection/status-badges";
import { CreateJunctionForm } from "./create-junction-form";

const aspectLabel = (stage: string, phase: string | null) => (stage === "ALL_RED" ? "ALL RED" : `${stage} ${phase?.replace("_", "–")}`);

export function JunctionManagement() {
  const { junctions, selectedId, select, refresh, junction } = useConsole();

  return (
    <div className="grid gap-4 xl:grid-cols-12 [&>*]:min-w-0">
      <Card className="xl:col-span-8">
        <CardHeader>
          <CardTitle>Junctions</CardTitle>
          <CardDescription>All junctions known to the backend. Selecting one switches every page to it.</CardDescription>
        </CardHeader>
        <CardContent>
          {!junctions ? (
            <Skeleton className="h-48" />
          ) : (
            <div className="overflow-x-auto rounded-lg border">
              <table className="w-full min-w-[780px] text-left text-[13px] [&_td]:whitespace-nowrap" data-testid="junction-list">
                <thead className="bg-muted/40 text-xs tracking-wide text-muted-foreground uppercase">
                  <tr>
                    <th className="px-3 py-2 font-medium">Junction</th>
                    <th className="px-3 py-2 font-medium">Mode</th>
                    <th className="px-3 py-2 font-medium">PLC link</th>
                    <th className="px-3 py-2 font-medium">Signals</th>
                    <th className="px-3 py-2 text-right font-medium">Waiting</th>
                    <th className="px-3 py-2 font-medium">Created</th>
                    <th className="px-3 py-2" />
                  </tr>
                </thead>
                <tbody>
                  {junctions.map((j) => {
                    const selected = j.id === selectedId;
                    return (
                      <tr key={j.id} className={cn("border-t border-foreground/5", selected && "bg-primary/[0.07]")}>
                        <td className="px-3 py-2">
                          <div className="font-medium">{j.name}</div>
                          <div className="font-mono text-xs text-muted-foreground">{j.id}</div>
                        </td>
                        <td className="px-3 py-2">
                          <ModeBadge mode={j.mode} testId={`list-mode-${j.id}`} />
                        </td>
                        <td className="px-3 py-2">
                          <ControllerBadge status={j.controller_status} testId={`list-plc-${j.id}`} />
                        </td>
                        <td className="px-3 py-2 font-mono text-xs">{aspectLabel(j.aspect.stage, j.aspect.phase)}</td>
                        <td className="px-3 py-2 text-right font-mono">{j.waiting_vehicles}</td>
                        <td className="px-3 py-2 font-mono text-xs text-muted-foreground">
                          {new Date(j.created_at).toLocaleDateString()} {formatTime(j.created_at)}
                        </td>
                        <td className="px-3 py-2 text-right">
                          {selected ? (
                            <span className="text-xs text-primary">Selected</span>
                          ) : (
                            <Button size="sm" variant="outline" onClick={() => select(j.id)}>
                              Select
                            </Button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                  {junctions.length === 0 && (
                    <tr>
                      <td colSpan={7} className="px-3 py-8 text-center text-muted-foreground">
                        No junctions yet — create one below.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>

      <Card className="xl:col-span-4" data-testid="junction-config">
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            Configuration <Lock className="size-3.5 text-muted-foreground" />
          </CardTitle>
          <CardDescription>
            Read-only: the API has no update endpoint, so settings are fixed when a junction is created.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {!junction ? (
            <Skeleton className="h-56" />
          ) : (
            <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-2 text-sm">
              <dt className="text-muted-foreground">Junction</dt>
              <dd className="text-right font-mono">{junction.id}</dd>
              <dt className="text-muted-foreground">Mode</dt>
              <dd className="text-right">
                <ModeBadge mode={junction.mode} testId="config-mode" />
              </dd>
              <dt className="text-muted-foreground">Signals (desired)</dt>
              <dd className="text-right font-mono">{aspectLabel(junction.aspect.stage, junction.aspect.phase)}</dd>
              {[
                ["Minimum green", junction.config.min_green_seconds],
                ["Yellow", junction.config.yellow_seconds],
                ["All red", junction.config.all_red_seconds],
                ["Starvation threshold", junction.config.starvation_threshold_seconds],
                ["Manual override", junction.config.manual_override_seconds],
                ["PLC command timeout", junction.config.command_timeout_seconds],
              ].map(([label, value]) => (
                <div key={label} className="contents">
                  <dt className="text-muted-foreground">{label}</dt>
                  <dd className="text-right font-mono">{value}s</dd>
                </div>
              ))}
              <dt className="text-muted-foreground">Version</dt>
              <dd className="text-right font-mono">v{junction.version}</dd>
            </dl>
          )}
        </CardContent>
      </Card>

      <Card className="xl:col-span-12">
        <CardHeader>
          <CardTitle>Create junction</CardTitle>
          <CardDescription>It starts in fail-safe ALL RED and serves traffic once its controller confirms.</CardDescription>
        </CardHeader>
        <CardContent>
          <CreateJunctionForm idPrefix="page-" onCreated={(id) => void refresh(id)} />
        </CardContent>
      </Card>
    </div>
  );
}
