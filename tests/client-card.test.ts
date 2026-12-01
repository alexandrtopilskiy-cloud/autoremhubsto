import { expect, it } from "vitest";
import { prisma } from "@/lib/db";
import { clientIdentityDefaults } from "@/lib/client-identity";
import { registerCompany } from "@/lib/services/accounts";
import { clientStatColumns, clientStatistics, saveClientStatColumns } from "@/lib/services/client-statistics";
import { addVehicle, createClient, updateClient } from "@/lib/services/clients";
import { readReplica, replicaDigest } from "@/lib/services/offline-replica";
import { applyReplica } from "@/lib/services/desktop-merge";

async function register(key: string) {
  return registerCompany({ companyName: key, name: "Владелец", email: `${key}@example.test`, password: "password123" });
}

it("сохраняет отдельные реквизиты, название для документов и прежний формат Windows-снимка", async () => {
  const { company } = await register("client-identity");
  const legacy = await createClient(company.id, {
    name: "ООО Ромашка", kind: "LEGAL", ogrn: "1234500000000", postalAddress: "Почтовый адрес",
  });
  expect(clientIdentityDefaults(legacy)).toMatchObject({ legalForm: "ООО", registeredName: "Ромашка" });

  const person = await updateClient(company.id, legacy.id, {
    structuredIdentity: "1", kind: "PERSON", personLastName: "Иванова", personFirstName: "Анна",
    personMiddleName: "Петровна", email: "anna@example.test", comment: "Примечание",
  });
  expect(person).toMatchObject({
    name: "Иванова Анна Петровна", personFirstName: "Анна", email: "anna@example.test",
    comment: "Примечание", ogrn: "1234500000000", postalAddress: "Почтовый адрес",
  });
  const business = await updateClient(company.id, legacy.id, {
    structuredIdentity: "1", kind: "ENTREPRENEUR", registeredName: "ИП Иванова", ogrn: "123450000000012",
  });
  expect(business).toMatchObject({ name: "ИП Иванова", registeredName: "ИП Иванова", ogrn: "123450000000012" });
  const snap = await prisma.$transaction((tx) => readReplica(tx, company.id));
  const wireClient = JSON.parse(snap.tables.find((table) => table.table === "Client")!.rows[0]);
  expect(wireClient).toMatchObject({ name: "ИП Иванова", ogrn: "123450000000012" });
  expect(wireClient).not.toHaveProperty("registeredName");
  expect(wireClient).not.toHaveProperty("personLastName");

  const target = structuredClone(snap);
  const clients = target.tables.find((table) => table.table === "Client")!;
  clients.rows[0] = clients.rows[0].replace('"name": "ИП Иванова"', '"name": "ИП Сидорова"');
  target.digest = replicaDigest(company.id, target.tables);
  await prisma.$transaction((tx) => applyReplica(tx, snap, target, false));
  expect(await prisma.client.findUnique({ where: { id: legacy.id } })).toMatchObject({
    name: "ИП Сидорова", registeredName: null, ogrn: "123450000000012",
  });
});

it("выбирает статистику по дате и нескольким ТС, считает скидки и хранит столбцы отдельно для каждой СТО", async () => {
  const { company, user } = await register("client-stats");
  const other = await register("client-other-stats");
  const client = await createClient(company.id, { name: "Владелец ТС" });
  const [first, second] = await Promise.all([
    addVehicle(company.id, client.id, { make: "Toyota", model: "Camry" }),
    addVehicle(company.id, client.id, { make: "Kia", model: "Rio" }),
  ]);
  const [firstOrder, secondOrder] = await Promise.all([
    prisma.workOrder.create({ data: {
      companyId: company.id, clientId: client.id, vehicleId: first.id, number: 1,
      acceptedAt: new Date("2026-11-29T21:00:00Z"),
      works: { create: { name: "Работа", normHours: 1.5, price: 20000, discount: 10 } },
      items: { create: { name: "Запчасть", qty: 1, price: 10000, discountSum: 1500 } },
    } }),
    prisma.workOrder.create({ data: {
      companyId: company.id, clientId: client.id, vehicleId: second.id, number: 2,
      acceptedAt: new Date("2026-11-30T20:59:59Z"),
    } }),
    prisma.workOrder.create({ data: {
      companyId: company.id, clientId: client.id, number: 3, acceptedAt: new Date("2026-11-30T21:00:00Z"),
    } }),
  ]);
  const filter = { from: "2026-11-30", to: "2026-11-30", page: 1, vehicleIds: [first.id, second.id] };
  const report = await clientStatistics(company.id, client.id, filter);
  expect(report.rows.map((row) => row.id)).toEqual([secondOrder.id, firstOrder.id]);
  expect(report.rows[1]).toMatchObject({ totals: { works: 27000, items: 8500, total: 35500 }, discount: 4500 });
  expect(report.sums).toEqual({ works: 27000, items: 8500, total: 35500, discount: 4500, paid: 0, due: 35500 });
  expect((await clientStatistics(company.id, client.id, { ...filter, from: "", to: "", vehicleIds: [] })).total).toBe(3);
  expect((await clientStatistics(company.id, client.id, { ...filter, from: "2026-02-30" })).error).toBeTruthy();
  await expect(clientStatistics(other.company.id, client.id, filter)).rejects.toThrow();

  await saveClientStatColumns(company.id, user.id, ["order", "manager", "unknown"]);
  expect(await clientStatColumns(company.id, user.id)).toEqual(["order", "manager"]);
  expect(await clientStatColumns(other.company.id, other.user.id)).not.toContain("manager");
});
