# Code standards

- ECMAScript 2022 is the compilation target; TypeScript strict mode is required. Use ESM imports and exports in application code. Keep runtime-specific Node and browser APIs separated.
- Prefer const, explicit domain types, type-only imports where applicable, and unknown with validation at external boundaries. Avoid unchecked casts and any.
- Validate incoming data, enforce tenant scope and authorization on the server, and never log credentials or tokens.
- Keep React components focused on presentation; put business rules in services and use transactions for atomic database changes.
- Preserve existing offline replica contracts, migration compatibility and equipment protocols. Do not mix behavior changes with mechanical refactors.
- Run npm run typecheck, npm run lint, npm test and npm run build before merging. CI must pass, including Windows offline checks.
- Review dependency advisories separately; do not apply breaking automatic upgrades without regression testing.
