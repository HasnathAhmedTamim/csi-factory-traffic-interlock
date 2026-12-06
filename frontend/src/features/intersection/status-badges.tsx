import { cn } from "@/lib/utils";
import type { ControllerStatus, OperatingMode } from "@/lib/types";

const MODE_STYLES: Record<OperatingMode, string> = {
  AUTOMATIC: "border-emerald-500/40 bg-emerald-500/10 text-emerald-300",
  MANUAL: "border-sky-500/40 bg-sky-500/10 text-sky-300",
  EMERGENCY: "border-red-500/50 bg-red-500/15 text-red-300 animate-pulse",
  DEGRADED: "border-amber-500/50 bg-amber-500/15 text-amber-300",
};

const CONTROLLER_STYLES: Record<ControllerStatus, string> = {
  ONLINE: "border-emerald-500/40 text-emerald-300",
  OFFLINE: "border-red-500/50 text-red-300",
  UNKNOWN: "border-amber-500/50 text-amber-300",
};

const pill = "inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 font-mono text-xs font-semibold tracking-wide";

export function ModeBadge({ mode }: { mode: OperatingMode }) {
  return (
    <span className={cn(pill, MODE_STYLES[mode])} data-testid="mode-badge">
      {mode}
    </span>
  );
}

export function ControllerBadge({ status }: { status: ControllerStatus }) {
  return (
    <span className={cn(pill, "bg-transparent", CONTROLLER_STYLES[status])} data-testid="controller-badge">
      <span
        aria-hidden
        className={cn(
          "size-1.5 rounded-full",
          status === "ONLINE" ? "bg-emerald-400" : status === "OFFLINE" ? "bg-red-400" : "bg-amber-400",
        )}
      />
      PLC {status}
    </span>
  );
}
