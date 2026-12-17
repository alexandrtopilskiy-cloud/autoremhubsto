# INT-03 — Production scheduling contract (design)

STO.ARH is authoritative for connected stations. ARH retains its existing scheduling flow for unconnected stations; a connected but unavailable station must not silently fall back.

## Lifecycle
ARH stage 1 (ManagerRouting): query availability and reserve selected intervals. Stage 2: hold until approval. Entry to stage 3 (CustomerApproval): convert hold to confirmed appointment, without releasing capacity. Cancellation, reassignment and backward transitions require explicit reconciliation; do not silently release confirmed work in progress. Payment stages 9–10 are outside this scheduling increment.

## Identity and authorization
Use existing authenticated connection, derive company from token, never trust caller company ID. ARH checks tenant, request UUID, assigned station organization and manager permissions. Use request UUID, connection ID, revision and operation id for durable idempotency; reject stale revisions and mismatched replays. No local client names, phones or other order details in availability responses.

## Capacity
Reuse Workplace, Appointment, Company dayStart/dayEnd and utcOffset, Work/WorkGroup. Proposed capability mapping connects ARH work type to local work/group and eligible active posts. Missing mapping or duration requires explicit configuration, not arbitrary assignment. Norm hours are labor estimates, not automatically elapsed time; initial planning assumes one mechanic per operation, with explicit duration conversion. Sequence rules must be acyclic; initially sequential operations, no overlapping vehicle intervals. Individual calendars and exceptions override company defaults. Use UTC instants and half-open intervals [start,end); return local offset for display. Availability is advisory until atomic reservation succeeds.

## Concurrency and offline
Use existing lockSchedule shared 61123 then exclusive 61124 in every reservation mutation, consistent with offline lockReserve exclusive 61123. Check offline phase and platform block inside transaction. During offline or syncing phases, do not accept new cloud reservations when authoritative writes are unavailable. Existing STO.ARH manual conflict resolution on return from offline mode is the intended reconciliation mechanism (confirmed by project owner). Reuse it rather than build a parallel conflict UI. Verify actual conflict granularity, preserve ARH reservation identity and notify ARH of any changed or released intervals; do not silently discard a confirmed booking. Inspect desktop lease and replica/restore paths before enabling. New persisted scheduling metadata must be compatible with replica and restore, or explicitly prevent offline activation while incompatible reservations exist. Audit all local writers, including import, trash restore, reschedule and order creation. Use Appointment as shared occupancy; reservation metadata links multiple appointments. Local users must not silently move/cancel ARH holds. Atomic all-or-nothing creation/rebooking/confirmation; no remote HTTP inside DB locks.

## Proposed API (not yet implemented)
POST /api/integrations/v1/schedule/availability (read-only multi-operation query, bounded horizon, no customer PII; implemented below).
POST /api/integrations/v1/reservations — idempotent hold.
POST /api/integrations/v1/reservations/{id}/confirm — convert in place.
POST /api/integrations/v1/reservations/{id}/release — explicit release.
GET /api/integrations/v1/reservations/{id} — reconciliation.
Use durable ARH intent/outbox and reconciliation for ambiguous responses; no distributed transaction assumption. Conflict returns 409; no silent fallback. Holds have no arbitrary TTL per agreed approval policy; stale holds surfaced for review.

## Delivery gates
1. Capability mapping and calendars, UI and tenant checks.
2. Pure interval and sequence calculation, tests.
3. Read-only availability endpoint.
4. Atomic reservations, local writer guards, offline compatibility, concurrency tests.
5. ARH stage integration, UI, reconciliation and rollout.
No production feature activation before both sides and offline compatibility are verified.

## Configuration replica compatibility
WorkplaceCapability and ArhWorkMapping are cloud-only configuration, not part of existing replica formats 1/2. Existing local scheduling does not consume them. Updates to existing parent rows preserve mappings; deleting a parent cascades its configuration, requiring explicit reconfiguration. Configuration writes take lockSchedule and reject non-ONLINE phase or expired desktop lease. Future reservation metadata and manual conflict outcomes require separate compatibility tests before booking activation. No replica protocol changes in this increment.


## INT-03.3 — pure route planner (implementation)

`src/lib/services/arh-schedule-planner.ts` provides a deterministic, side-effect-free engine and bounded input/response. It is not yet a booking endpoint.

- Explicit mapped work group, operation line ID, elapsed duration in minutes, dependency IDs and active post capabilities. Reject missing mappings, durations, unknown dependencies and cycles; never infer elapsed duration from price or norm hours. Stable topological ordering: independent operations keep input priority. Operations execute sequentially for one vehicle.
- Occupancy: half-open UTC intervals; merge and subtract busy windows, including cross-day occupancy, using the same overlap semantics as `checkBookingSlot`. Upcoming API must load all non-cancelled appointments (and later reservations) in the tenant, without exposing appointment/client details. Per-post working windows may include closures/exceptions; initially company defaults (`utcOffset`, `dayStart`, `dayEnd`) are available every date because no individual calendar schema is implemented yet.
- A segment uses one uninterrupted free working interval. Start aligns to the local 15-minute calendar grid; reserved duration rounds the explicit elapsed minutes **up** to the next grid cell. Waiting gaps between operations are allowed. Each candidate contains the entire route or none. Earliest feasible segment per operation for the fixed topological order, ties by post position and ID; alternatives have distinct increasing first starts, not all permutations. Explicitly no mechanic capacity, alternate dependency-order optimization or transport time yet.
- Bound horizon to 31 days, 50 operations, 200 posts, 20,000 working/busy intervals and 20 routes. Invalid occupancy fails closed. No DB writes, schema change, API or feature activation in this increment.
- Next: authenticated read-only availability endpoint, tenant-scoped config/appointment snapshot, cloud availability gate and contract tests with ARH; revalidate atomically before any hold. Individual calendar UI, offline reservation compatibility and real-world activation remain separate gates.


## INT-03.3a — simplify group setup before the availability API

- Automatic group catalog load when opening the settings card. The authenticated ARH endpoint returns active group identities as exact `(groupCode, groupName)` pairs, not a code alone (legacy LG may identify different names). Only unique normalized exact-name matches (case/space/NFC) are suggested; no group creation or fuzzy matching. One explicit save stores all selected group matches and manual choices. Ambiguous/unmapped groups remain unresolved; the UI does not write settings simply because a page was opened.
- New tenant-scoped cloud-only `ArhWorkGroupMapping` with composite FK to existing local `WorkGroup`; deleting a local group removes its associations. Existing `ArhWorkMapping` rows remain as individual exceptions and take precedence over group mapping, including for newly added work types. An unsaved suggestion is not an effective scheduling mapping. The availability API must use authoritative ARH work identity when resolving the pair.
- Bulk writes re-fetch the authenticated group catalog outside DB locks, recheck active connection and online state under the schedule lock, reject unknown groups, foreign local groups and stale previous values before any write. Individual exceptions are loaded by a selected ARH group through the paginated, filtered work catalog.
- Rollout order ARH group catalog endpoint, then STO settings/migration. Existing scheduling and replica behavior unchanged. No reservation enablement.


## INT-03.4 — authenticated advisory availability endpoint

**POST `/api/integrations/v1/schedule/availability`**, Bearer token of the active, unrevoked ARH connection, JSON body, no-store. POST is used because a route can have up to 50 operations and dependencies; the call does not mutate bookings or configuration.

Request:
```json
{
  "connectionId": "12345678-1234-4234-8234-123456789abc",
  "from": "2027-01-15T06:00:00Z",
  "to": "2027-01-16T18:00:00Z",
  "limit": 10,
  "operations": [
    {
      "operationId": "opaque-line-1",
      "workTypeId": "123",
      "groupCode": "LG",
      "groupName": "Двигатель",
      "durationMinutes": 45,
      "dependsOn": []
    }
  ]
}
```

- The authenticated ARH server is authoritative for the exact canonical work type ID and (groupCode, groupName) pair. Its future caller MUST resolve those from its own active catalog and request data server-side, check the request/organization/manager permissions, and not forward user-selected group identities, STO group IDs or arbitrarily calculated labor hours. No second remote catalog HTTP roundtrip under the schedule lock. Conflicting identities for the same work type in one request are rejected. Only stored individual overrides and group mappings are used. No suggestion or fuzzy fallback.
- Strict payload, 64 KiB maximum (including streamed bodies), 1–50 operations, 1–20 routes (default 10), up to 31 days in the requested interval, UTC ISO instants. Past portions are clipped to snapshot time; wholly past intervals fail. Explicit integer elapsed duration 1–1440 minutes. Dependencies are operation IDs. Local calendar defaults apply daily; no individual calendar or mechanic capacity support yet.
- Tenant is derived from the token, and the supplied connection ID must match. Recheck active credentials and available cloud state under existing schedule locks; reload current online/credential state before responding. Active post capabilities and non-cancelled appointments overlapping the horizon, including cross-day occupancy, are loaded without any customer fields. Query bounds protect against excessive data; do not silently truncate busy intervals. Pending detach/shutdown with a lease, expired desktop lease, local runtime, syncing/offline or platform block fail closed. Existing process-local rate limiter adds an independent 60 requests/minute budget (not distributed/per-tenant).
- HTTP 200: `{version:1,connectionId,generatedAt,utcOffset,advisory:true,routes:[{start,end,segments:[{operationId,workplaceId,start,end,durationMinutes,reservedMinutes}]}]}`. Timestamps are ISO UTC; offset is minutes from UTC. Empty routes means no complete route fits. No appointment IDs, client details, local work group identifiers or credentials.
- HTTP 400 invalid request/horizon, 401 missing/mismatched/revoked/blocked credentials, 404 local runtime, 409 station unavailable or unresolved mapping/capability (operation ID where applicable), 413 body too large, 422 invalid route/dependencies or planning limits, 429 rate limited, 503 unexpected unavailable. No internal errors or secrets returned. Never fall back to unconnected scheduling for an unavailable connected station.
- Advisory snapshot only. Changes after the snapshot (including non-locking legacy writers) can invalidate an option. No booking, holds, schema changes, ARH-side user flow or offline metadata changes. Reservation must revalidate all segments under lock, and audit local/offline writers before activation.
- Next: ARH server caller with canonical catalog lookup and elapsed duration source, then atomic reservation endpoint and stage integration. CI and real paired-station testing remain gates.
