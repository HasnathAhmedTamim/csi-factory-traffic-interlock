"use client";

import { useCallback, useState } from "react";
import { toast } from "sonner";
import type { ApiResult } from "@/lib/api";

/**
 * Runs backend actions with per-button pending state (buttons are disabled while their request
 * is in flight) and reports the backend's own outcome: success toasts, and error toasts carrying
 * the error code and message (e.g. 409 TRANSITION_IN_PROGRESS).
 */
export function useAction() {
  const [pending, setPending] = useState<ReadonlySet<string>>(new Set());

  const run = useCallback(
    async <T>(key: string, label: string, request: () => Promise<ApiResult<T>>, describe?: (data: T) => string) => {
      setPending((prev) => new Set(prev).add(key));
      try {
        const result = await request();
        if (result.ok) {
          toast.success(label, { description: describe && result.data ? describe(result.data) : undefined });
        } else {
          const e = result.error!;
          toast.error(`${label}: ${e.status === 0 ? "backend unreachable" : `${e.status} ${e.code}`}`, { description: e.message });
        }
        return result;
      } finally {
        setPending((prev) => {
          const next = new Set(prev);
          next.delete(key);
          return next;
        });
      }
    },
    [],
  );

  return { run, isPending: (key: string) => pending.has(key) };
}
