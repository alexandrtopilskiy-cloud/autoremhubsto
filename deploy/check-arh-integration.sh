#!/usr/bin/env bash
# Read-only preflight against the running app container.
set -u
cd "$(dirname "$0")/.." || exit 1
if docker compose exec -T app node - 2>/dev/null <<'NODE'
const { PrismaClient } = require("@prisma/client");
let ok = true;
function check(name, valid) { console.log((valid ? "PASS " : "FAIL ") + name); ok = ok && valid; }
(async () => {
 check("bootstrap_token", (process.env.ARH_BOOTSTRAP_TOKEN || "").length >= 43);
 check("pairing_secret", (process.env.ARH_PAIRING_SECRET || "").length >= 43);
 check("encryption_secret", Boolean(process.env.ENCRYPTION_SECRET));
 try {
  const u = new URL(process.env.ARH_INTEGRATION_BASE_URL || "https://autoremhub.ru/api/integrations/v1");
  check("peer_url", u.protocol === "https:" && Boolean(u.hostname) && !u.username && !u.password && !u.search && !u.hash && u.pathname.replace(/\/+$/, "") === "/api/integrations/v1");
 } catch { check("peer_url", false); }
 console.log(process.env.STO_ARH_REVOCATION_WORKER === "1" ? "WARN worker enabled" : "PASS worker disabled");
 check("server_runtime", process.env.STO_LOCAL_RUNTIME !== "1");
 const db = new PrismaClient();
 try {
  await db.arhConnection.findFirst({select:{connectionId:true}});
  await db.arhRevocationOutbox.findFirst({select:{connectionId:true}});
  check("integration_tables", true);
 } catch { check("integration_tables", false); }
 finally { await db.$disconnect(); }
 process.exitCode = ok ? 0 : 1;
})().catch(() => { console.log("FAIL app preflight"); process.exitCode = 1; });
NODE
then
 echo "WARN verify actual worker execution, TLS, backups and proxy limits separately"
else
 echo "FAIL container preflight"
 exit 1
fi
