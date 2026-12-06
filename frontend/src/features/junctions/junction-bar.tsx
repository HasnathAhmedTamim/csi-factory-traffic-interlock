"use client";

import { Plus, Radio } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import type { JunctionSummary } from "@/lib/types";
import type { StreamStatus } from "@/lib/use-junction-stream";
import { cn } from "@/lib/utils";

const STREAM_LABEL: Record<StreamStatus, string> = {
  connecting: "Connecting…",
  live: "Live",
  reconnecting: "Reconnecting…",
  removed: "Junction removed",
};

export function JunctionBar({
  junctions,
  selectedId,
  onSelect,
  onCreateClick,
  streamStatus,
}: {
  junctions: JunctionSummary[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  onCreateClick: () => void;
  streamStatus: StreamStatus;
}) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-3">
      <div className="flex flex-wrap items-end gap-2">
        <div className="space-y-1.5">
          <Label htmlFor="junction-select">Junction</Label>
          <NativeSelect
            id="junction-select"
            className="min-w-56"
            value={selectedId ?? ""}
            onChange={(e) => onSelect(e.target.value)}
          >
            {junctions.map((j) => (
              <NativeSelectOption key={j.id} value={j.id}>
                {j.name} ({j.id}) · {j.mode}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </div>
        <Button variant="outline" onClick={onCreateClick}>
          <Plus /> New junction
        </Button>
      </div>
      <div
        className={cn(
          "flex items-center gap-1.5 font-mono text-xs",
          streamStatus === "live" ? "text-emerald-300" : "text-amber-300",
        )}
        data-testid="stream-status"
        data-status={streamStatus}
      >
        <Radio className={cn("size-3.5", streamStatus === "live" && "animate-pulse")} />
        {STREAM_LABEL[streamStatus]}
      </div>
    </div>
  );
}
