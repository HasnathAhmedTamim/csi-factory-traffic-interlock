import { cn } from "@/lib/utils";
import type { ControllerStatus, OperatingMode } from "@/lib/types";

const MODE_STYLES: Record<OperatingMode, string> = {
  AUTOMATIC: "border-go-500/40 bg-go-500/10 text-go-300",
  MANUAL: "border-info-500/40 bg-info-500/10 text-info-300",
  EMERGENCY: "border-stop-500/50 bg-stop-500/15 text-stop-300 animate-pulse",
  DEGRADED: "border-caution-500/50 bg-caution-500/15 text-caution-300",
};

const CONTROLLER_STYLES: Record<ControllerStatus, string> = {
  ONLINE: "border-go-500/40 text-go-300",
  OFFLINE: "border-stop-500/50 text-stop-300",
  UNKNOWN: "border-caution-500/50 text-caution-300",
};

const pill = "inline-flex items-center whitespace-nowrap gap-1.5 rounded-md border px-2 py-0.5 font-mono text-xs font-semibold tracking-wide";

export function ModeBadge({ mode, testId = "mode-badge" }: { mode: OperatingMode; testId?: string }) {
  return (
    <span className={cn(pill, MODE_STYLES[mode])} data-testid={testId}>
      {mode}
    </span>
  );
}

const CONTROLLER_HINT: Record<ControllerStatus, string> = {
  ONLINE: "The PLC answered its last command",
  OFFLINE: "The PLC reported itself offline",
  UNKNOWN: "Not confirmed: no PLC answer since startup or since a command timed out",
};

export function ControllerBadge({ status, testId = "controller-badge" }: { status: ControllerStatus; testId?: string }) {
  return (
    <span
      className={cn(pill, "bg-transparent", CONTROLLER_STYLES[status])}
      data-testid={testId}
      title={CONTROLLER_HINT[status]}
    >
      <span
        aria-hidden
        className={cn(
          "size-1.5 rounded-full",
          status === "ONLINE" ? "bg-go-400" : status === "OFFLINE" ? "bg-stop-400" : "bg-caution-400",
        )}
      />
      PLC link {status}
    </span>
  );
}
