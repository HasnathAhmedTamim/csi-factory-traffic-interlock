import { cn } from "@/lib/utils";
import type { Direction, SignalColor } from "@/lib/types";

const LAMPS: SignalColor[] = ["RED", "YELLOW", "GREEN"];

const LIT: Record<SignalColor, string> = {
  RED: "bg-stop-500 shadow-[0_0_12px_2px] shadow-stop-500/60",
  YELLOW: "bg-caution-400 shadow-[0_0_12px_2px] shadow-caution-400/60",
  GREEN: "bg-go-400 shadow-[0_0_12px_2px] shadow-go-400/60",
};

const RING: Record<SignalColor, string> = {
  RED: "ring-stop-400",
  YELLOW: "ring-caution-300",
  GREEN: "ring-go-300",
};

const TEXT: Record<SignalColor, string> = {
  RED: "text-stop-300",
  YELLOW: "text-caution-300",
  GREEN: "text-go-300",
};

/**
 * One signal head. The lit lamp is the ACTUAL color confirmed by the controller; the ringed lamp is
 * the DESIRED color the backend commanded. They differ while a command awaits acknowledgement.
 */
export function SignalHead({
  direction,
  desired,
  actual,
}: {
  direction: Direction;
  desired: SignalColor;
  actual: SignalColor | null;
}) {
  const unverified = actual === null;
  const pending = !unverified && actual !== desired;
  return (
    <div
      className="flex items-center gap-3"
      data-testid={`signal-${direction}`}
      data-desired={desired}
      data-actual={actual ?? "UNVERIFIED"}
      aria-label={`${direction}: desired ${desired}, actual ${actual ?? "unverified"}`}
    >
      <div className="relative flex flex-col gap-1.5 rounded-lg border border-white/10 bg-black/60 p-1.5">
        {LAMPS.map((color) => (
          <span
            key={color}
            className={cn(
              "size-4 rounded-full bg-white/5 transition-all",
              actual === color && LIT[color],
              desired === color && cn("ring-2 ring-offset-2 ring-offset-black", RING[color]),
            )}
          />
        ))}
        {unverified && (
          <span className="absolute inset-0 flex items-center justify-center rounded-lg bg-black/60 font-mono text-sm font-bold text-caution-300">
            ?
          </span>
        )}
      </div>
      <dl className="grid grid-cols-[auto_auto] items-baseline gap-x-2 gap-y-0.5 text-xs leading-tight">
        <dt className="text-muted-foreground">Desired</dt>
        <dd className={cn("font-mono font-semibold", TEXT[desired])}>{desired}</dd>
        <dt className="text-muted-foreground">Actual</dt>
        <dd className={cn("font-mono font-semibold", unverified ? "text-caution-300" : TEXT[actual])}>
          {actual ?? "not verified"}
        </dd>
        {(pending || unverified) && (
          <dd className="col-span-2 font-mono text-[11px] text-caution-300/90">{unverified ? "awaiting PLC confirmation" : "awaiting PLC"}</dd>
        )}
      </dl>
    </div>
  );
}
