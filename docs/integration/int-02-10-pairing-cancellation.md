# Pending pairing cancellation

Cancellation is not revocation. An existing remote connection (including inactive or revoked) must never be deleted by cancellation. Recover the exact exchange or use the revocation protocol instead.

## Contract
POST /api/integrations/v1/pairing/cancel, authenticated by the existing bootstrap credential, with connectionId (UUID) and remoteOrganizationId (decimal string). The caller must derive both from its own authorized pending row, never from browser input.
A durable cancellation tombstone keyed by connectionId stores remoteOrganizationId. Return {connectionId, remoteOrganizationId, state:"cancelled"} only after commit. Repeated matching cancellation is idempotent. Mismatched identity returns conflict. An existing connection with matching organization returns {connectionId, remoteOrganizationId, state:"registered"} without modifying it. No credential is returned.

## Serialization
Exchange and cancellation must acquire the same PostgreSQL transaction-scoped advisory lock derived from connectionId before reading or writing connection/tombstone state. Exchange rejects a tombstoned UUID before claiming a code. Cancellation checks for an existing connection under that lock and inserts a tombstone only if absent. Lock order: connection UUID before company row. Tombstones cannot expire while delayed exchange requests remain possible.

## ARH
Validate settings permission and organization/tenant scope. Persist a cancelling state before network I/O; reject new exchange/confirm while cancelling. Do not hold database locks during HTTP. On exact authenticated cancellation acknowledgement, lock the original row, verify UUID, cancelling state, no outgoing credential and no revocation, then remove only that pending attempt. A stale exchange response must never update a replacement row. On exact registered acknowledgement, clear cancelling state without deleting the attempt and recover the original exchange. On unclassified conflict, retain cancelling state. On timeout, retry cancellation with the same UUID. Revocation races must preserve terminal revocation and its outbox.

## Gates
Migration and shared lock must deploy on STO before cancellation is enabled in ARH. Test both race orders, duplicate cancellation, mismatched organization, lost response, expired/unused code, existing active/inactive/revoked connection, tenant isolation, and delayed exchange after cancellation. No automatic deletion or production activation until these gates pass.
