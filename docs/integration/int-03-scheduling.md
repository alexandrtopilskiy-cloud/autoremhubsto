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


## INT-03.5b — atomic initial hold foundation (not exposed)

ARH #79 stage-1 preview deployed. Implement the internal `createArhHold(token, raw)` service only; **no HTTP reservation endpoint, ARH caller, feature flag activation, lifecycle transition or production bookings** in this increment.

- Strict internal envelope: `{requestId:UUID,commandId:UUID,revision:0..2147483647,availability:<INT-03.4 request>,route:<one INT-03.4 route>}`; 64 KiB canonical JSON bound. Exact parsed-payload SHA-256 binds the idempotency command to the connection/request/revision/all work identities and selected segments. Same command+payload returns the original hold (no new write), a changed replay conflicts, another command for an already-held request conflicts even at a newer revision. Initial creation only; later replacement/revision/confirm/release must be explicit, not inferred. No TTL.
- Tenant from active peer token, connection ID must match. Under existing shared reserve/exclusive schedule locks, recheck active token and block, lock Company/connection and selected active Workplace rows. Resolve current individual work override then exact group mapping, verify capability, every operation exactly once, explicit minutes rounded up, UTC local 15-minute grid, uninterrupted company working window, dependencies and sequential vehicle intervals, current/future horizon, every appointment overlap. Check ALL segments before the first write; commit every calendar entry and metadata atomically. Use ordinary non-cancelled Appointment stage NEW with reason "зарезервировано ARH" (no client/vehicle data or order yet). Thus the existing calendar and availability see occupied capacity. IDs/relationships are stored in tenant-scoped ArhReservation and ArhReservationSegment; compound FKs cannot reference another tenant's appointment/connection. Stored route is immutable/auditable; replay verifies actual linked appointments rather than fabricating a success.
- A DB trigger blocks UPDATE/DELETE of any linked reservation appointment, including unguarded legacy service calls; normal appointments remain unaffected. No bypass yet. Confirm/release/rebook need a controlled, authenticated transition and explicit integrity protection in the next increment. This is intentionally a fail-closed dormant foundation; it is not a complete lifecycle. Ordinary schedule writers that take lockSchedule/checkBookingSlot serialize with hold creation. Unlocked import/trash/restore paths and any direct insert that bypasses checkBookingSlot still need audit/guard before exposure; this migration is NOT a global appointment exclusion constraint and does not clean up legacy overlaps.
- Replica formats 1/2 include Appointment, but NOT the new metadata. Do not activate reservation writes: the service rejects local runtime, non-ONLINE phase and ANY workstation or desktop-sync record. A reciprocal server-side guard preventing new snapshot/pairing/lease while incompatible holds exist, and offline reconciliation/restore support, are mandatory before exposing mutations. No change to existing enrollment/snapshot behavior for stations without reservations in this increment. A trigger does not protect bulk TRUNCATE/restore; audit and gate these paths explicitly.
- Tests: whole route and calendar occupancy, exact replay/mismatched command/revision, final-segment conflict without partial writes, concurrent competitors and exact replay, foreign token/post, stale mapping/deactivation, invalid duration/sequence, existing PC state, revoked credentials, legacy UPDATE/DELETE trigger and ordinary appointment CRUD. New metadata starts empty; migration adds indexes/FKs and trigger, no existing appointment data changes.
- Remaining work before enabling booking: reciprocal offline gates or compatible replica format, full writer audit, transitions/API and ARH durable intent/outbox, manager selection UI and real paired-tenant acceptance. No stage 3 conversion or cancellation in this increment.


## INT-03.5c — dormant explicit hold lifecycle

- Internal `confirmArhHold(token, raw)` and `releaseArhHold(token, raw)` only. Strict input: `{connectionId:UUID,reservationId:string,requestId:UUID,commandId:UUID,revision:0..2147483647}`. Require a newer ARH request revision than the hold; command UUID scoped to tenant/connection is shared with initial hold commands. Command action, identities and revision are bound by SHA-256. Exact committed replay returns the same validated result, changed payload/action conflicts, stale revision fails closed. An old initial hold replay after transition returns state conflict, never recreates capacity. Both actions reauthenticate under existing schedule/reserve locks and reject local runtime, any PC/desktop state, revoked credentials or blocked station.
- HELD → CONFIRMED: change the stage/label of all existing appointments to CONFIRMED / «запись ARH», preserving IDs, posts, times, route and capacity. Reject past start, disabled posts or overlapping legacy inserts; never silently move a hold. Existing held route is retained, no duration or group remapping. No customer data, work-order creation or mechanic assignment yet.
- HELD → RELEASED: mark all linked appointments CANCELLED / «резерв ARH снят»; capacity becomes available immediately while historical reservation, receipt and appointment IDs remain. No automatic TTL, no cancellation of CONFIRMED work, no rebooking or reuse of the same request identity yet. These need explicit reconciliation semantics. Duplicate/stale commands cannot advance a terminal state.
- New tenant/connection-scoped command journal with composite FK to the reservation and unique revision. All journal, latest revision/state and appointment writes commit in one transaction. DB trigger allows only the exact stage/label change on a currently NEW linked appointment under matching reservation state and recorded command revision; other fields and deletion remain forbidden. No session-wide bypass. Legacy inserts/restore and reciprocal offline gates remain blockers, not solved by this trigger.
- Regression tests cover in-place conversion, capacity release, preserved IDs/history, exact replay and key collision, newer revisions, foreign connection/request, revoked/desktop state, competing transitions, disabled posts and late legacy conflict without partial writes. No public routes or ARH caller. CI migration/typecheck/lint/tests and Windows smoke required. Do not enable production holds before remaining gates.


## INT-03.5d — reciprocal offline compatibility fence (temporary cloud-only mode)

- Formats 1/2 omit ArhReservation, ArhReservationSegment and ArhReservationCommand. A station with any reservation history (including RELEASED) cannot create/rebind a workstation, obtain/verify a legacy replica, lease or sync a PC. No automatic history deletion. Merely appointing an ONLINE reserve master without a workstation is allowed. Existing stations with no reservations keep their current offline flow, including emergency reset and detach. This is a conservative temporary gate, not a compatible replica implementation.
- Application entry points check the history under the existing reserve/schedule locks; initial hold already rejects any pending/paired workstation, desktop-sync row or non-ONLINE phase. Replica read/apply also reject incompatible history, including both legacy formats. Snapshot reads retain their existing repeatable-read isolation; the pairing itself conflicts with reservation creation.
- New PostgreSQL triggers use advisory key 61123 (existing reserve lock) on reservation insert/company change and workstation/desktop enrollment/company change or transition to non-ONLINE. Normal authenticated write paths are serialized; both directions fail closed. No existing data change or deletion, no general trigger bypass; cleanup/return to ONLINE still possible. Database-owner actions (such as TRUNCATE/administrative restore) are outside this guard and must remain operationally controlled.
- The web reserve page explains why activation is unavailable and hides setup codes for incompatible stations. No new UI for reservation mutations. Tests cover tenant isolation, direct SQL-path Prisma writes in both directions, released history, both snapshot formats, retaining master selection/cleanup, and concurrent initial hold vs workstation enrollment. Existing desktop and reserve test suites remain required.
- Remaining: atomic rebooking with durable history, comprehensive legacy appointment insert/restore/booking audit, safe offline-compatible replica semantics and conflict reconciliation, API + ARH outbox/manager UI. No production reservation writes enabled. Do not select real stations that require offline mode for cloud-only reservation activation without explicit rollout agreement.


## INT-03.5e — dormant atomic relocation of a preliminary hold

- Internal `rebookArhHold(token, raw)`: strict initial hold envelope plus `reservationId`, new command UUID and strictly newer revision. Same active tenant/connection/request/reservation and cloud-only authority. Only HELD can be moved. Store the exact original canonical operation identities for newly created holds; compare the canonical re-parsed snapshot, unchanged segment order, dependencies and elapsed/reserved durations. Historical pre-migration holds without that snapshot may confirm/release, but cannot rebook by guessing work identities. No change of work composition or reassignment across tenants in this increment.
- Share the initial hold's full horizon/grid/workday/mapping/capability/route validation and schedule locks. The only occupancy exclusions are appointment IDs read from the validated existing hold, not caller-provided IDs. Reject unchanged route, disabled posts, conflicts, invalid/stale input. Every new slot is checked before modifying any old slot; serial route prevents overlaps within the proposed route. Rebooking can overlap the request's own old capacity.
- Retain all linked calendar appointment and operation IDs, stage NEW and label «зарезервировано ARH». Atomically write the new route and revision, command journal with before/after route snapshots, and only the changed post/time fields of existing appointments. Neither partial release nor a temporary capacity gap is visible to other schedule writers. On failure roll back all changes and keep the original hold. DB trigger permits only exact old/new coordinates from the latest matching HELD command and same operation/ordinal; unrelated fields, direct edits, deletes and moves of confirmed/cancelled entries remain forbidden.
- Command UUID namespace stays shared by hold/confirm/release/rebook. An exact current-revision rebook replay returns the stored validated new route; changed payload conflicts, a superseded replay (including old initial hold) returns explicit state conflict, never pretends that the obsolete route is active. Journal retains all previous route snapshots. Confirm/release of the moved hold use its latest revision.
- Tests: own-slot overlap and post change, preserved IDs and journal, capacity release, last-segment conflict, foreign identity, stale revision, operation/duration change, unchanged route, capability, rebook vs confirm, identical concurrent replay, subsequent move with an unchanged segment, and legacy rows without operation snapshot. No HTTP mutation or feature activation. Advisory availability is still not reservation-aware (it includes the hold's current slots); the future rebook preview must exclude only authenticated linked entries. Full legacy writer audit, APIs, ARH durable outbox, replica/reconciliation and real-world acceptance remain gates.
