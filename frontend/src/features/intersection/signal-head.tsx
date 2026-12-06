import { cn } from "@/lib/utils";
import type { Direction, SignalColor } from "@/lib/types";

const LAMPS: SignalColor[] = ["RED", "YELLOW", "GREEN"];

const LIT: Record<SignalColor, string> = {
  RED: "bg-red-500 shadow-[0_0_12px_2px] shadow-red-500/60",
  YELLOW: "bg-amber-400 shadow-[0_0_12px_2px] shadow-amber-400/60",
  GREEN: "bg-emerald-400 shadow-[0_0_12px_2px] shadow-emerald-400/60",
};

const RING: Record<SignalColor, string> = {
  RED: "ring-red-400",
  YELLOW: "ring-amber-300",
  GREEN: "ring-emerald-300",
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
      className="flex flex-col items-center gap-1.5"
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
          <span className="absolute inset-0 flex items-center justify-center rounded-lg bg-black/60 font-mono text-sm font-bold text-amber-300">
            ?
          </span>
        )}
      </div>
      <div className="text-center font-mono text-[10px] leading-tight">
        <div className="text-muted-foreground">
          D <span className="text-foreground">{desired}</span>
        </div>
        <div className={cn(unverified || pending ? "text-amber-300" : "text-muted-foreground")}>
          A <span className={cn(!unverified && !pending && "text-foreground")}>{actual ?? "UNVERIFIED"}</span>
        </div>
      </div>
    </div>
  );
}
