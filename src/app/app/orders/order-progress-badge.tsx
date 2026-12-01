"use client";

import { useEffect, useState } from "react";
import { Badge } from "@/components/ui";
import { BOOKING_GRACE_MS, ORDER_PROGRESS, orderProgress } from "@/lib/order-progress";

type Source = Parameters<typeof orderProgress>[0];

export function OrderProgressBadge({ source, renderedAt }: { source: Source; renderedAt: number }) {
  const [clock, setClock] = useState(renderedAt);
  const progress = orderProgress(source, new Date(Math.max(clock, renderedAt)));
  const bookings = source.appointments;
  useEffect(() => {
    if (!bookings.length || source.status === "POSTED") return;
    const transitions = bookings.filter(({ stage }) => stage !== "CANCELLED")
      .flatMap(({ startAt, endAt }) => [startAt.valueOf(), endAt.valueOf() + BOOKING_GRACE_MS + 1])
      .sort((a, b) => a - b);
    let timer: number;
    function tick() {
      const now = Date.now();
      setClock(now);
      const next = transitions.find((time) => time > now);
      if (next != null) timer = window.setTimeout(tick, Math.min(next - now, 2_147_000_000));
    }
    timer = window.setTimeout(tick, 0);
    return () => window.clearTimeout(timer);
  }, [bookings, source.status]);
  const tone = progress === "DONE" ? "green" : progress === "OVERDUE" ? "red" : progress === "ACTIVE" ? "amber" : progress === "BOOKED" ? "blue" : "slate";
  return <Badge tone={tone}>{ORDER_PROGRESS[progress]}</Badge>;
}
