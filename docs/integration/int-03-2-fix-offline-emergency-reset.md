# FIX-03 — emergency offline reserve reset (alpha)

## Operator procedure

Use only when normal shutdown/detach cannot complete and the current cloud database is accepted as authoritative. Never use as a routine replacement for cooperative shutdown.

1. Stop the old PC application at the physical workstation. Do not start it against the old local database again. A disconnected workstation cannot be fenced remotely.
2. Keep a backup of the old local data folder, and take/verify a server database backup before this operation. Do not restore an old local snapshot into production.
3. In the cloud web cabinet use **Разработчик → Управление СТО → [specific workshop] → Автономный резерв → Аварийный сброс автономного резерва**. Wait until the previous lease is expired (typically up to 45 seconds after the last pulse, plus possible clock skew); refresh the workshop card.
4. Verify the company and device identifiers; enter the reason, confirm that the old PC is stopped and local changes may be lost, enter СБРОС and the current platform administrator password.
5. The transaction logs the operation, retires old credentials without acknowledged-shutdown authorization, clears desktop sync and workstation state and sets the reserve to ONLINE, preserving the master and all existing cloud business rows. A separate platform block remains in force. Already applied cloud writes are not undone.
6. Confirm cloud writes are restored and ARH operations are available. For resumed automatic reserve, start the compatible Windows installer with a new empty local data folder, generating a fresh workstation key, and use the normal pairing and snapshot workflow. Preserve the old directory offline until acceptance; do not reuse its key.

The action is restricted to the existing platform administrator identity and cloud runtime, rechecks password and role, runs under the same tenant advisory lock as sync, rejects stale forms and unexpired leases, records a durable audit event and cannot touch a different company's sync data. A successful reset is not a shutdown acknowledgement and does not issue a detach receipt or local delete permission. Revoked keys cannot pair again.
