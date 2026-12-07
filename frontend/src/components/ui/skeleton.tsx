import { cn } from "@/lib/utils";

/** Loading placeholder. */
export function Skeleton({ className }: { className?: string }) {
  return <div aria-hidden className={cn("animate-pulse rounded-xl bg-foreground/5", className)} />;
}
