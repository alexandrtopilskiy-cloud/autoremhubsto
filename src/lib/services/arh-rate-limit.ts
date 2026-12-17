const limits = { exchange: 30, confirm: 60, ping: 120, revoke: 120, recovery: 60, availability: 60, reservationWrite: 60, reservationRead: 120 } as const;
type Operation = keyof typeof limits;

export function createArhRateLimiter(clock = Date.now) {
  const buckets = new Map<Operation, { count: number; expires: number }>();
  return (operation: Operation): Response | null => {
    const now = clock();
    let bucket = buckets.get(operation);
    if (!bucket || now >= bucket.expires) {
      bucket = { count: 0, expires: now + 60_000 };
      buckets.set(operation, bucket);
    }
    if (bucket.count >= limits[operation]) {
      return Response.json({ error: "rate_limited" }, {
        status: 429,
        headers: { "Retry-After": String(Math.max(1, Math.ceil((bucket.expires - now) / 1000))), "Cache-Control": "no-store" },
      });
    }
    bucket.count++;
    return null;
  };
}

export const limitArhRequest = createArhRateLimiter();
