"use client";

import { useEffect, useState } from "react";
import { Badge } from "@/components/ui";
import { ORDER_PROGRESS, orderProgress } from "@/lib/order-progress";

type Source = Parameters<typeof orderProgress>[0];

export function OrderProgressBadge({ source, renderedAt }: { source: Source; renderedAt: number }) {
  const [clock, setClock] = useState(renderedAt);
  const progress = orderProgress(source, new Date(Math.max(clock, renderedAt)));
  const booking = source.appointment;
  useEffect(() => {
    if (!booking || booking.stage === "CANCELLED" || source.status === "POSTED") return;
    const transitions = [booking.startAt.valueOf(), booking.endAt.valueOf() + 60 * 60_000 + 1];
    let timer: number;
    function tick() {
      const now = Date.now();
      setClock(now);
      const next = transitions.find((time) => time > now);
      if (next != null) timer = window.setTimeout(tick, Math.min(next - now, 2_147_000_000));
    }
    timer = window.setTimeout(tick, 0);
    return () => window.clearTimeout(timer);
  }, [booking, source.status]);
  const tone = progress === "DONE" ? "green" : progress === "OVERDUE" ? "red" : progress === "ACTIVE" ? "amber" : progress === "BOOKED" ? "blue" : "slate";
  return <Badge tone={tone}>{ORDER_PROGRESS[progress]}</Badge>;
}
