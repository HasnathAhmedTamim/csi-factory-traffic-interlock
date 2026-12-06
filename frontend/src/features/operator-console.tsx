"use client";

import { AlertTriangle, WifiOff } from "lucide-react";
import { useEffect, useState } from "react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { useJunctionStream } from "@/lib/use-junction-stream";
import { ControllerControls } from "./controls/controller-controls";
import { OperatorCommands } from "./controls/operator-commands";
import { StressTest } from "./controls/stress-test";
import { useAction } from "./controls/use-action";
import { VehicleControls } from "./controls/vehicle-controls";
import { AuditHistory } from "./history/audit-history";
import { IntersectionView } from "./intersection/intersection-view";
import { CreateJunctionForm } from "./junctions/create-junction-form";
import { JunctionBar } from "./junctions/junction-bar";
import { useJunctions } from "./junctions/use-junctions";

function Skeleton({ className }: { className: string }) {
  return <div className={`animate-pulse rounded-xl bg-white/5 ${className}`} />;
}

/** The operator console: one page, every control backed by the real API and live SSE state. */
export function OperatorConsole() {
  const { junctions, selectedId, select, refresh, error } = useJunctions();
  const { junction, status } = useJunctionStream(selectedId);
  const action = useAction();
  const [creating, setCreating] = useState(false);

  // Keep the selector's mode labels current when the live junction changes mode.
  const liveMode = junction?.mode;
  useEffect(() => {
    if (liveMode) void refresh();
  }, [liveMode, refresh]);

  if (error && !junctions) {
    return (
      <div role="alert" className="flex items-start gap-3 rounded-xl border border-red-500/40 bg-red-500/10 p-4 text-red-200">
        <WifiOff className="mt-0.5 size-5 shrink-0" />
        <div>
          <div className="font-semibold">Backend unreachable</div>
          <div className="text-sm">{error}. Retrying every 5 seconds…</div>
        </div>
      </div>
    );
  }

  if (!junctions) {
    return (
      <div className="space-y-4" aria-busy="true">
        <Skeleton className="h-12 w-80" />
        <div className="grid gap-4 lg:grid-cols-12">
          <Skeleton className="h-[480px] lg:col-span-7" />
          <Skeleton className="h-[480px] lg:col-span-5" />
        </div>
      </div>
    );
  }

  const created = async (id: string) => {
    setCreating(false);
    await refresh(id);
  };

  if (junctions.length === 0) {
    return (
      <Card className="mx-auto max-w-2xl">
        <CardHeader>
          <CardTitle>No junctions yet</CardTitle>
          <CardDescription>Create the first junction to start operating it.</CardDescription>
        </CardHeader>
        <CardContent>
          <CreateJunctionForm onCreated={created} />
        </CardContent>
      </Card>
    );
  }

  return (
    <div className="space-y-4">
      <JunctionBar
        junctions={junctions}
        selectedId={selectedId}
        onSelect={select}
        onCreateClick={() => setCreating((c) => !c)}
        streamStatus={status}
      />

      {error && (
        <div role="alert" className="flex items-center gap-2 rounded-lg border border-red-500/40 bg-red-500/10 p-3 text-sm text-red-200">
          <WifiOff className="size-4" /> Backend unreachable ({error}). Showing the last known state; retrying…
        </div>
      )}
      {status === "reconnecting" && (
        <div role="alert" className="flex items-center gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-sm text-amber-200">
          <AlertTriangle className="size-4" /> Live updates lost — reconnecting. The values below may be out of date.
        </div>
      )}

      {creating && (
        <Card>
          <CardHeader>
            <CardTitle>New junction</CardTitle>
            <CardDescription>It starts in fail-safe ALL_RED and serves traffic once its controller confirms.</CardDescription>
          </CardHeader>
          <CardContent>
            <CreateJunctionForm onCreated={created} onCancel={() => setCreating(false)} />
          </CardContent>
        </Card>
      )}

      {!junction ? (
        <div className="grid gap-4 lg:grid-cols-12" aria-busy="true">
          <Skeleton className="h-[480px] lg:col-span-7" />
          <Skeleton className="h-[480px] lg:col-span-5" />
        </div>
      ) : (
        <div className="grid gap-4 lg:grid-cols-12">
          <div className="lg:col-span-7">
            <IntersectionView junction={junction} />
          </div>
          <Card className="lg:col-span-5">
            <CardHeader>
              <CardTitle>Operator controls</CardTitle>
              <CardDescription>Every control calls the backend; results arrive live.</CardDescription>
            </CardHeader>
            <CardContent className="space-y-6">
              <VehicleControls junction={junction} action={action} />
              <OperatorCommands junction={junction} action={action} />
              <ControllerControls junction={junction} action={action} />
              <StressTest junction={junction} />
            </CardContent>
          </Card>
        </div>
      )}

      {selectedId && <AuditHistory junctionId={selectedId} version={junction?.version ?? null} />}
    </div>
  );
}
