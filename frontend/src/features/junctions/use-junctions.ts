"use client";

import { useCallback, useEffect, useState } from "react";
import { api, ApiError } from "@/lib/api";
import type { JunctionSummary } from "@/lib/types";

const STORAGE_KEY = "csi.selectedJunction";

const LIST_REFRESH_MS = 10_000;

/** Selection from the URL (?j=, shareable) first, then the one remembered in this browser. */
function storedSelection(): string | null {
  try {
    return new URLSearchParams(window.location.search).get("j") ?? localStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
}

/** Keeps ?j= in the address bar in step with the selection, without a navigation. */
function writeSelectionToUrl(id: string) {
  const url = new URL(window.location.href);
  if (url.searchParams.get("j") === id) return;
  url.searchParams.set("j", id);
  window.history.replaceState(window.history.state, "", url);
}

/**
 * Junction list plus the selected junction (from ?j=, else remembered per browser, else the first).
 * The list is re-read every 10 s so the overview totals follow other junctions too.
 */
export function useJunctions() {
  const [junctions, setJunctions] = useState<JunctionSummary[] | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [listedAt, setListedAt] = useState<number | null>(null);

  // State is only updated in the promise callbacks, i.e. after the response arrives.
  const refresh = useCallback(
    (select?: string): Promise<void> =>
      api.listJunctions().then(
        (items) => {
          setJunctions(items);
          setListedAt(Date.now());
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

  // Retry every 5 s while the backend is unreachable (the console recovers on its own), else every 10 s.
  useEffect(() => {
    const timer = setInterval(() => void refresh(), error ? 5_000 : LIST_REFRESH_MS);
    return () => clearInterval(timer);
  }, [error, refresh]);

  useEffect(() => {
    if (selectedId) writeSelectionToUrl(selectedId);
  }, [selectedId]);

  const select = useCallback((id: string) => {
    setSelectedId(id);
    try {
      localStorage.setItem(STORAGE_KEY, id);
    } catch {
      // storage unavailable: selection just isn't remembered
    }
  }, []);

  return { junctions, selectedId, select, refresh, error, listedAt };
}
