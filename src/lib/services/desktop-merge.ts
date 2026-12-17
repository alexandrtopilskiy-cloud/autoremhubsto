import { documentCounters } from "../counters";
import { docNo, formatDate, type DocumentFormat } from "../format";
import type { Side, SyncIssue } from "./sync-review";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { UserError } from "../errors";
import { replicaDigest, replicaFormat, desktopFormat, tablesFor, type ReplicaFormat, readReplica, replicaServerOnlyColumns } from "./offline-replica";
import { assertArhReplicaCompatible } from "./arh-offline-fence";
import { cacheFields, restoreOrder, type ReplicaSnapshot } from "./offline-replica-restore";

export const syncSnapshotSchema = z.object({
  format: z.literal([replicaFormat, desktopFormat]),
  companyId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
  digest: z.string().regex(/^[a-f0-9]{64}$/),
  tables: z.array(z.object({ table: z.string(), rows: z.array(z.string()) })),
}).refine(value => value.tables.length === tablesFor(value.format).length);

type Row = Record<string, unknown>;
type Indexed = Map<string, Map<string, { row: Row; raw: string }>>;
const models = new Map(Prisma.dmmf.datamodel.models.map((model) => [model.name, model]));
const protectedTables = new Set(["User", "Membership", "CompanyRole"]);
const primary = (table: string) => {
  const model = models.get(table)!;
  return model.primaryKey?.fields ?? model.fields.filter((field) => field.isId).map((field) => field.name);
};
const identity = (row: Row, fields: readonly string[]) => JSON.stringify(fields.map((field) => row[field]));

function index(snapshot: ReplicaSnapshot): Indexed {
  const replicaTables = tablesFor(snapshot.format);
  if (snapshot.tables.some((x, i) => x.table !== replicaTables[i]) ||
      snapshot.tables.length !== replicaTables.length ||
      replicaDigest(snapshot.companyId, snapshot.tables, snapshot.format) !== snapshot.digest) {
    throw new UserError("Контрольная сумма базы не совпадает.");
  }
  return new Map(snapshot.tables.map(({ table, rows }) => {
    const keys = primary(table);
    const entries = new Map<string, { row: Row; raw: string }>();
    for (const raw of rows) {
      const row = JSON.parse(raw) as Row;
      if (!row || keys.length === 0 || keys.some(k => typeof row[k] !== "string")) {
        throw new UserError("Не удалось определить ключ строки снимка.");
      }
      const key = identity(row, keys);
      if (entries.has(key)) throw new UserError("В снимке обнаружены повторяющиеся строки.");
      entries.set(key, { row, raw });
    }
    return [table, entries];
  }));
}

function validateScope(rows: Indexed, companyId: string, format: ReplicaFormat) {
  const company = rows.get("Company")!;
  if (company.size !== 1 || !company.has(JSON.stringify([companyId]))) {
    throw new UserError("Сверка ограничена одной СТО.");
  }
  const indexes = new Map<string, Set<string>>();
  for (const [table, entries] of rows) {
    const refs = models.get(table)!.fields.filter(f => f.relationFromFields?.length);
    const omitted = replicaServerOnlyColumns(table, format);
    for (const { row } of entries.values()) {
      if (Object.hasOwn(row, "companyId") && row.companyId !== companyId) throw new UserError("Обнаружены данные другой СТО.");
      for (const ref of refs) {
        const from = ref.relationFromFields!;
        const to = ref.relationToFields!;
        if (from.every(key => row[key] === null || (omitted.includes(key) && !Object.hasOwn(row, key)))) continue;
        const cacheKey = JSON.stringify([ref.type, to]);
        let target = indexes.get(cacheKey);
        if (!target) {
          const parent = rows.get(ref.type);
          if (!parent) throw new UserError("Ссылка за пределами снимка СТО.");
          target = new Set([...parent.values()].map(({row}) => identity(row, to)));
          indexes.set(cacheKey, target);
        }
        if (!target.has(identity(row, from))) throw new UserError("Ссылка за пределами снимка СТО.");
      }
    }
  }
}

type Entry = { row: Row; raw: string };
const documentKinds: Record<string, [string, string]> = {
  WorkOrder: ["ЗН", "Заказ-наряд"], Receipt: ["ПН", "Приход"], Sale: ["РТ", "Продажа"],
  Estimate: ["К", "Калькуляция"], PartsRequest: ["ТР", "Требование"], SupplierOrder: ["ЗП", "Заказ поставщику"],
  WriteOff: ["СП", "Списание"], Inventory: ["ИН", "Инвентаризация"],
};
const labels: Record<string, string> = {
  Client: "Клиент", Vehicle: "Автомобиль", Payment: "Платёж", WorkOrderWork: "Работа", WorkOrderItem: "Запчасть",
  Product: "Товар", ReceiptLine: "Строка прихода", Appointment: "Запись", CashOperation: "Операция по кассе",
};
const fields: Record<string, string> = {
  name: "Название", reason: "Причина", comment: "Комментарий", supplierDoc: "Накладная", plate: "Госномер",
  status: "Статус", stage: "Этап", mileage: "Пробег", qty: "Количество", price: "Цена в коп.", amount: "Сумма в коп.",
  phone: "Телефон", article: "Артикул", cost: "Стоимость в коп.", note: "Примечание",
};

const states: Record<string, string> = {
  DRAFT: "Черновик", POSTED: "Проведён", NEW: "Новый", APPROVING: "Согласование",
  IN_WORK: "В работе", READY: "Готов", CLOSED: "Закрыт", CANCELLED: "Отменён",
};
// Index line previews lazily, once per copy even if many numbers collided.
function descriptions(data: Indexed) {
  let lines: Map<unknown, string[]> | undefined;
  return (row?: Row, other?: Row) => {
    if (!lines) {
      lines = new Map();
      for (const table of ["WorkOrderWork", "WorkOrderItem", "ReceiptLine"]) {
        for (const { row: item } of data.get(table)!.values()) {
          const key = item.orderId ?? item.receiptId;
          const names = lines.get(key) ?? [];
          const product = data.get("Product")?.get(JSON.stringify([item.productId]))?.row;
          const name = String(item.name ?? product?.name ?? "").slice(0, 60);
          if (name) names.push(item.qty == null ? name : name + " × " + item.qty);
          lines.set(key, names);
        }
      }
    }
    const items = lines.get(row?.id) ?? [];
    const summary = items.slice(0, 4).join(", ") + (items.length > 4 ? " и ещё " + (items.length - 4) : "");
    return describe(data, summary, row, other);
  };
}

function describe(data: Indexed, summary: string, row?: Row, other?: Row) {
  if (!row) return "Запись удалена";
  const get = (table: string, id: unknown) => id ? data.get(table)?.get(JSON.stringify([id]))?.row : undefined;
  const vehicle = get("Vehicle", row.vehicleId);
  const related = [get("Client", row.clientId)?.name, get("Supplier", row.supplierId)?.name,
    vehicle && [vehicle.make, vehicle.model, vehicle.plate].filter(Boolean).join(" "),
    get("Product", row.productId)?.name, row.createdAt && formatDate(new Date(String(row.createdAt)), true)];
  const differences = Object.keys(row).filter(k => other && row[k] !== other[k] && typeof row[k] !== "object"
    && !["id", "companyId", "data", "content", "bytes", "passwordHash"].includes(k));
  const keys = [...new Set([...differences, ...Object.keys(fields)])];
  const value = (key: string) => {
    const text = String(row[key]).slice(0, 180);
    return key === "stage" || key === "status" ? states[text] ?? text : text;
  };
  return [...related, summary, ...keys.filter(k => row[k] != null && typeof row[k] !== "object" && String(row[k]).length < 1000)
    .map(k => (fields[k] ?? k) + " — " + value(k)), "ID " + String(row.id ?? row.key ?? "").slice(-10)]
    .filter(Boolean).join(" · ").slice(0, 900);
}

// Preserve PostgreSQL jsonb text exactly, including decimal scales and timestamps.
function replaceField(entry: Entry, field: "number" | "value" | "code", value: string | number): Entry {
  const token = JSON.stringify(field) + ": " + JSON.stringify(entry.row[field]);
  const raw = entry.raw.replace(token, () => JSON.stringify(field) + ": " + JSON.stringify(value));
  if (JSON.parse(raw)[field] !== value) throw new UserError("Не удалось изменить номер в снимке.");
  return { raw, row: { ...entry.row, [field]: value } };
}

type Options = { choices?: Side[]; format?: DocumentFormat; ordered?: boolean };
export function reconcileReplica(base: ReplicaSnapshot, local: ReplicaSnapshot, cloud: ReplicaSnapshot, options: Options = {}) {
  if (base.companyId !== local.companyId || local.companyId !== cloud.companyId) throw new UserError("Снимки разных СТО.");
  if (base.format !== local.format || local.format !== cloud.format) throw new UserError("Разные версии снимков.");
  const a = index(base), l = index(local), c = index(cloud);
  validateScope(l, local.companyId, local.format);
  const result: Indexed = new Map();
  const issues: SyncIssue[] = [];
  const describeCloud = descriptions(c), describeLocal = descriptions(l);
  function decide(issue: SyncIssue) {
    const choice = options.choices?.[issues.length];
    issues.push(issue);
    return choice ?? (issue.localOnly ? "local" : "cloud");
  }
  function title(table: string, row: Row, number = row.number) {
    const kind = documentKinds[table];
    return kind ? kind[1] + " " + docNo(kind[0], Number(number), String(row.numberPrefix ?? ""), options.format)
      : labels[table] ?? table;
  }
  for (const table of tablesFor(cloud.format)) {
    const common = a.get(table)!, ours = l.get(table)!, theirs = c.get(table)!;
    const merged = new Map(theirs);
    result.set(table, merged);
    // New IDs on either side are additive. A row present in the signed base
    // and removed on one side represents a deletion, not a new record.
    for (const key of new Set([...common.keys(), ...ours.keys()])) {
      const old = common.get(key)?.raw;
      const changed = ours.get(key);
      if (changed?.raw === old) continue;
      const remote = theirs.get(key);
      if (protectedTables.has(table)) {
        if (table === "User" && !changed) continue;
        throw new UserError("Изменения пользователей и прав выполняются в онлайн-кабинете.");
      }
      if (table === "Counter") {
        if (changed && (!remote || Number(changed.row.value) > Number(remote.row.value))) merged.set(key, changed);
        continue;
      }
      if (remote?.raw !== old && remote?.raw !== changed?.raw) {
        const chosen = decide({ title: title(table, (changed ?? remote)!.row),
          cloud: describeCloud(remote?.row, changed?.row), local: describeLocal(changed?.row, remote?.row) });
        if (chosen === "cloud") continue;
      }
      if (changed) merged.set(key, changed);
      else merged.delete(key);
    }
  }

  const counters = result.get("Counter")!;
  const clientCodes = new Map<string, [string, string]>();
  for (const table of ["Client", ...Object.keys(documentKinds)]) {
    const entries = result.get(table)!;
    const client = table === "Client";
    const field = client ? "code" : "number";
    const counterName = client ? null : documentCounters[(table[0].toLowerCase() + table.slice(1)) as keyof typeof documentCounters];
    const counterKey = JSON.stringify([cloud.companyId, counterName]);
    const counter = counterName ? counters.get(counterKey) : undefined;
    let high = Number(counter?.row.value ?? 0);
    const taken = new Map<string, string>();
    const collisions: [string, string][] = [];
    for (const [key, { row }] of entries) {
      if (row[field] == null) continue;
      if (!client || /^\d{6}$/.test(String(row.code))) high = Math.max(high, Number(row[field]));
      const unique = JSON.stringify([row.numberPrefix ?? "", row[field]]);
      const prior = taken.get(unique);
      if (!prior) taken.set(unique, key);
      else {
        const localKey = l.get(table)!.has(key) && !c.get(table)!.has(key) ? key : prior;
        const cloudKey = localKey === prior ? key : prior;
        if (!c.get(table)!.has(cloudKey) || !l.get(table)!.has(localKey) || c.get(table)!.has(localKey) || l.get(table)!.has(cloudKey)) {
          throw new UserError("Не удалось определить источник повторяющегося номера.");
        }
        collisions.push([localKey, cloudKey]);
      }
    }
    for (const [localKey, cloudKey] of collisions) {
      const left = entries.get(localKey)!, right = entries.get(cloudKey)!;
      if (++high > (client ? 999999 : 2147483647)) throw new UserError("Нет свободных номеров для синхронизации.");
      const next = client ? String(high).padStart(6, "0") : high;
      // Older Windows builds insert in id order. Never insert a still-occupied
      // number before the old owner of that number has been updated.
      const localOnly = !options.ordered && Buffer.compare(Buffer.from(String(left.row.id)), Buffer.from(String(right.row.id))) > 0;
      const keep = decide({
        title: client ? "Код клиента " + left.row.code : title(table, left.row),
        next: client ? "Код " + next : title(table, left.row, high),
        cloud: describeCloud(right.row), local: describeLocal(left.row), localOnly,
      });
      const key = keep === "cloud" ? localKey : cloudKey;
      const entry = entries.get(key)!;
      entries.set(key, replaceField(entry, field, next));
      if (client) clientCodes.set(String(entry.row.id), [String(entry.row.code), String(next)]);
    }
    if (counterName && high > 0 && high !== counter?.row.value) {
      if (counter) counters.set(counterKey, replaceField(counter, "value", high));
      else {
        const row = { key: counterName, value: high, companyId: cloud.companyId };
        counters.set(counterKey, { row, raw: `{"key": ${JSON.stringify(counterName)}, "value": ${high}, "companyId": ${JSON.stringify(cloud.companyId)}}` });
      }
    }
  }
  if (clientCodes.size) for (const table of ["ClientContact", "ClientBankAccount", "Vehicle"]) {
    const entries = result.get(table)!;
    for (const [id, entry] of entries) {
      const replacement = clientCodes.get(String(entry.row.clientId));
      const code = entry.row.code;
      if (replacement && typeof code === "string" && code.startsWith(replacement[0])) {
        entries.set(id, replaceField(entry, "code", replacement[1] + code.slice(replacement[0].length)));
      }
    }
  }
  const tables = Array.from(result, ([table, merged]) => ({
    table,
    rows: [...merged.values()].sort((a, b) => {
      for (const field of primary(table).filter(key => key !== "companyId")) {
        const order = Buffer.compare(Buffer.from(String(a.row[field])), Buffer.from(String(b.row[field])));
        if (order) return order;
      }
      return 0;
    }).map(({raw}) => raw),
  }));
  return { issues, snapshot: { format: cloud.format, companyId: cloud.companyId, digest: replicaDigest(cloud.companyId, tables, cloud.format), tables } };
}

export async function applyReplica(tx: Prisma.TransactionClient, source: ReplicaSnapshot, target: ReplicaSnapshot, local: boolean) {
  if (source.companyId !== target.companyId) throw new UserError("Снимки разных СТО.");
  if (source.format !== target.format) throw new UserError("Разные версии снимков.");
  await assertArhReplicaCompatible(tx, source.companyId);
  if (source.digest === target.digest) return source;
  const before = index(source), after = index(target);
  validateScope(after, source.companyId, source.format);
  await tx.$queryRaw`SELECT set_config('sto.sync_company', ${source.companyId}, true)`;
  const order = restoreOrder(source.format);
  // Delete dependents before their parent. Updates that would violate any constraint
  // roll back the whole batch, including the server's write lock.
  for (const table of [...order].reverse()) {
    if (table === "Company" || (!local && table === "User")) continue;
    const desired = after.get(table)!;
    const removed = [...before.get(table)!.entries()].filter(([key]) => !desired.has(key)).map(([, row]) => row.raw);
    if (!removed.length) continue;
    if (!local && table === "Vehicle") {
      const vehicleIds = removed.map(raw => String((JSON.parse(raw) as Row).id));
      const document = await tx.vehicleDocument.findFirst({
        where: { companyId: source.companyId, vehicleId: { in: vehicleIds } },
        select: { id: true },
      });
      if (document) {
        throw new UserError("Нельзя удалить автомобиль с диагностическими отчётами. Локальные изменения сохранены.");
      }
    }
    const id = Prisma.raw('"' + table + '"');
    const match = Prisma.join(primary(table).map(key => Prisma.raw(`t."${key}" = r."${key}"`)), " AND ");
    await tx.$executeRaw`DELETE FROM ${id} t USING
      jsonb_populate_recordset(NULL::${id}, ${"[" + removed.join(",") + "]"}::jsonb) r WHERE ${match}`;
  }
  for (const table of order) {
    if (!local && table === "User") continue;
    const existing = before.get(table)!;
    // Renumber existing rows before inserting rows using their former unique numbers.
    const changed = [...after.get(table)!.entries()].filter(([key, value]) => existing.get(key)?.raw !== value.raw)
      .sort(([x], [y]) => Number(existing.has(y)) - Number(existing.has(x))).map(([, row]) => row.raw);
    if (!changed.length) continue;
    const id = Prisma.raw('"' + table + '"');
    const keys = primary(table);
    const keyList = Prisma.join(keys.map(key => Prisma.raw('"' + key + '"')));
    const fields = models.get(table)!.fields.filter(f => f.kind !== "object");
    const defaults: Record<string, unknown> = Object.fromEntries(fields.filter(f => Object.hasOwn(cacheFields, f.name)).map(f => [f.name, cacheFields[f.name]]));
    if (table === "User") Object.assign(defaults, { passwordHash: "!", platformAdmin: false });
    const updates = fields.filter(f => !keys.includes(f.name) && !["passwordHash", "platformAdmin"].includes(f.name) && !replicaServerOnlyColumns(table, source.format).includes(f.name))
      .map(f => Prisma.raw(`"${f.name}" = EXCLUDED."${f.name}"`));
    // Legacy clients can rename a customer without sending structured names.
    if (source.format === replicaFormat && table === "Client") {
      for (const column of replicaServerOnlyColumns(table)) {
        const field = Prisma.raw(`"${column}"`);
        updates.push(Prisma.sql`${field} = CASE WHEN ${id}."name" = EXCLUDED."name" AND ${id}."kind" = EXCLUDED."kind" THEN ${id}.${field} END`);
      }
    }
    // The installed client can edit effective hours and product links without knowing the new fields.
    if (source.format === replicaFormat && table === "WorkOrderWork") {
      for (const column of replicaServerOnlyColumns(table)) {
        const field = Prisma.raw(`"${column}"`);
        updates.push(Prisma.sql`${field} = CASE WHEN ${id}."normHours" = EXCLUDED."normHours" THEN ${id}.${field} END`);
      }
    }
    if (source.format === replicaFormat && table === "WorkOrderItem") {
      updates.push(Prisma.sql`"unit" = CASE WHEN ${id}."productId" IS NOT DISTINCT FROM EXCLUDED."productId" THEN ${id}."unit" END`);
    }
    // Never let an upsert target a row outside the scoped current snapshot.
    const authorized = [...existing.values()].map(({raw}) => raw);
    const match = Prisma.join(keys.map(key => Prisma.raw(`old."${key}" = EXCLUDED."${key}"`)), " AND ");
    await tx.$executeRaw`INSERT INTO ${id}
      SELECT (jsonb_populate_record(NULL::${id}, ${JSON.stringify(defaults)}::jsonb || value)).*
      FROM jsonb_array_elements(${"[" + changed.join(",") + "]"}::jsonb) WHERE true
      ON CONFLICT (${keyList}) DO UPDATE SET ${Prisma.join(updates)} WHERE EXISTS (
        SELECT 1 FROM jsonb_populate_recordset(NULL::${id}, ${"[" + authorized.join(",") + "]"}::jsonb) old WHERE ${match}
      )`;
  }
  const result = await readReplica(tx, source.companyId, source.format);
  if (result.digest !== target.digest) throw new UserError("Итоговая сверка базы не прошла. Исходные данные сохранены.");
  return result;
}
