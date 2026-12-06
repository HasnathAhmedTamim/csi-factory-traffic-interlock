"use client";

import { useCallback, useEffect, useState } from "react";
import { api, ApiError } from "@/lib/api";
import type { JunctionSummary } from "@/lib/types";

const STORAGE_KEY = "csi.selectedJunction";

function storedSelection(): string | null {
  try {
    return localStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
}

/** Junction list plus the selected junction (remembered per browser; falls back to the first one). */
export function useJunctions() {
  const [junctions, setJunctions] = useState<JunctionSummary[] | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // State is only updated in the promise callbacks, i.e. after the response arrives.
  const refresh = useCallback(
    (select?: string): Promise<void> =>
      api.listJunctions().then(
        (items) => {
          setJunctions(items);
          setError(null);
          setSelectedId((current) => {
            const wanted = select ?? current ?? storedSelection();
            return items.some((j) => j.id === wanted) ? wanted : (items[0]?.id ?? null);
          });
        },
        (e: unknown) => setError(e instanceof ApiError ? e.message : String(e)),
      ),
    [],
  );

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // Retry while the backend is unreachable, so the console recovers on its own.
  useEffect(() => {
    if (!error) return;
    const timer = setInterval(() => void refresh(), 5_000);
    return () => clearInterval(timer);
  }, [error, refresh]);

  const select = useCallback((id: string) => {
    setSelectedId(id);
    try {
      localStorage.setItem(STORAGE_KEY, id);
    } catch {
      // storage unavailable: selection just isn't remembered
    }
  }, []);

  return { junctions, selectedId, select, refresh, error };
}
