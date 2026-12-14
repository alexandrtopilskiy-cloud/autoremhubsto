const { readFileSync, writeFileSync } = require("node:fs");
const path = require("node:path");

// Take the version embedded in the web UI, including its Moscow date and zero padding.
function packageVersion(webVersion) {
  if (!/^\d+\.\d{2,}\.\d{3,}$/.test(webVersion)) throw new Error("Missing web build version");
  return { version: webVersion.split(".").map(Number).join("."), displayVersion: webVersion };
}

if (require.main === module) {
  const bundle = process.argv[2];
  const manifest = JSON.parse(readFileSync(path.join(bundle, "app/.next/required-server-files.json"), "utf8"));
  const metadata = packageVersion(manifest.config.env.NEXT_PUBLIC_APP_VERSION);
  writeFileSync(path.join(bundle, "desktop/package.json"), JSON.stringify({ ...require("./package.json"), ...metadata }, null, 2));
  // The cloud migration grants a platform role to one existing account. On a
  // paired PC that UPDATE also violates the local identity write guard.
  const migration = path.join(bundle, "app/prisma/migrations/20261201190000_platform_administration/migration.sql");
  const sql = readFileSync(migration, "utf8");
  const localSql = sql.replace(/^UPDATE "User" SET "platformAdmin" = true WHERE "email" = '[^']+';/m,
    "-- Platform administration is only available online.");
  if (sql === localSql) throw new Error("Review desktop identity migration before shipping");
  writeFileSync(migration, localSql);
  console.log(metadata.displayVersion);
}
module.exports = { packageVersion };
