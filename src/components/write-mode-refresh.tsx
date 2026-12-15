"use client";

import { OFFLINE_CONFLICT_MESSAGE, OFFLINE_READ_ONLY_MESSAGE } from "@/lib/errors";
import { SyncReviewDialog } from "./sync-review-dialog";
import type { SyncReview } from "@/lib/services/sync-review";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";

export function WriteModeRefresh({ readOnly, initialConflict }: { readOnly: boolean; initialConflict: boolean }) {
  const [conflict, setConflict] = useState(initialConflict);
  const [review, setReview] = useState<SyncReview | null>(null);
  const router = useRouter();
  useEffect(() => {
    let pending = false;
    let disposed = false;
    async function check() {
      if (pending) return;
      pending = true;
      try {
        const response = await fetch("/api/offline/write-mode", { cache: "no-store" });
        if (!response.ok) {
          if (!disposed && response.status === 401) setReview(null);
          return;
        }
        const state = await response.json() as { readOnly: boolean; conflict: boolean; review?: SyncReview };
        if (!disposed) {
          setReview(state.review ?? null);
          setConflict(state.conflict);
        }
        if (!disposed && state.readOnly !== readOnly) router.refresh();
      } catch {
        // The server still enforces permissions even if the banner cannot refresh.
      } finally {
        pending = false;
      }
    }
    void check();
    const timer = window.setInterval(() => void check(), readOnly ? 5_000 : 12_000);
    return () => { disposed = true; window.clearInterval(timer); };
  }, [readOnly, router]);
  return <>
    {readOnly && (
      <p role="status" className="mb-3 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
        {conflict ? OFFLINE_CONFLICT_MESSAGE : OFFLINE_READ_ONLY_MESSAGE}
      </p>
    )}
    {review && <SyncReviewDialog key={review.revision} review={review} />}
  </>;
}
