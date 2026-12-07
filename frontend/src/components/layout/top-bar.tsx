"use client";

import { Clock, Menu, Plus, Radio } from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { useConsole } from "@/features/console-context";
import { ModeBadge } from "@/features/intersection/status-badges";
import { CreateJunctionForm } from "@/features/junctions/create-junction-form";
import type { StreamStatus } from "@/lib/use-junction-stream";
import { cn } from "@/lib/utils";
import { BackendStatus } from "./backend-status";

const STREAM_LABEL: Record<StreamStatus, string> = {
  connecting: "Live updates: connecting…",
  live: "Live updates: connected",
  reconnecting: "Live updates: reconnecting…",
  removed: "Junction removed",
};

/** Local wall-clock time. Rendered after mount only, so server and client markup match. */
function LocalClock() {
  const [now, setNow] = useState<Date | null>(null);
  useEffect(() => {
    const tick = () => setNow(new Date());
    tick();
    const timer = setInterval(tick, 1_000);
    return () => clearInterval(timer);
  }, []);
  return (
    <div className="flex items-center gap-1.5 font-mono text-xs text-muted-foreground tabular-nums" aria-label="Local time">
      <Clock className="size-3.5" />
      {now ? now.toLocaleTimeString([], { hour12: false }) : "--:--:--"}
    </div>
  );
}

export function TopBar({ onMenuClick }: { onMenuClick: () => void }) {
  const { junctions, selectedId, select, refresh, junction, streamStatus, health } = useConsole();
  const [creating, setCreating] = useState(false);

  return (
    <header className="sticky top-0 z-30 border-b bg-background/95 backdrop-blur supports-[backdrop-filter]:bg-background/80">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-2.5 lg:px-6">
        <Button variant="ghost" size="icon" className="lg:hidden" onClick={onMenuClick} aria-label="Open navigation">
          <Menu />
        </Button>

        {junctions && junctions.length > 0 && (
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2 sm:flex-none">
            <Label htmlFor="junction-select" className="text-xs tracking-wider text-muted-foreground uppercase">
              Junction
            </Label>
            <NativeSelect
              id="junction-select"
              className="min-w-0 flex-1 sm:w-72 sm:flex-none"
              value={selectedId ?? ""}
              onChange={(e) => select(e.target.value)}
            >
              {junctions.map((j) => (
                <NativeSelectOption key={j.id} value={j.id}>
                  {j.name} ({j.id}) · {j.mode}
                </NativeSelectOption>
              ))}
            </NativeSelect>
            <Button variant="outline" onClick={() => setCreating(true)}>
              <Plus /> New junction
            </Button>
          </div>
        )}

        <div className="ml-auto flex flex-wrap items-center gap-x-4 gap-y-1.5">
          {selectedId && (
            <div
              className={cn(
                "flex items-center gap-1.5 font-mono text-xs whitespace-nowrap",
                streamStatus === "live" ? "text-go-300" : "text-caution-300",
              )}
              data-testid="stream-status"
              data-status={streamStatus}
            >
              <Radio className={cn("size-3.5", streamStatus === "live" && "animate-pulse")} />
              {STREAM_LABEL[streamStatus]}
            </div>
          )}
          <BackendStatus status={health} />
          {junction && (
            <div className="flex items-center gap-1.5 text-xs text-muted-foreground" data-testid="topbar-mode">
              Mode <ModeBadge mode={junction.mode} testId="topbar-mode-badge" />
            </div>
          )}
          <LocalClock />
        </div>
      </div>

      <Dialog
        open={creating}
        onOpenChange={setCreating}
        title="New junction"
        description="It starts in fail-safe ALL RED and serves traffic once its controller confirms."
      >
        <CreateJunctionForm
          onCreated={async (id) => {
            setCreating(false);
            await refresh(id);
          }}
          onCancel={() => setCreating(false)}
        />
      </Dialog>
    </header>
  );
}
