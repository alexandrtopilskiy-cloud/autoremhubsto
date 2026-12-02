import { expect, it } from "vitest";
import { createSession, resolveSession } from "@/lib/auth-core";
import { prisma } from "@/lib/db";
import { orderNo } from "@/lib/format";
import { localDocumentQuery } from "@/lib/list-query";
import { authenticate, registerCompany } from "@/lib/services/accounts";
import { documentJournal } from "@/lib/services/documents";
import { listEmployees } from "@/lib/services/employees";
import { assignHoldingEmployee, createHolding, createHoldingBranch, holdingOverview } from "@/lib/services/holding";
import { createOrder } from "@/lib/services/orders";
import { addMember } from "@/lib/services/staff";

const password = "test-password";
const register = (companyName: string, email: string) => registerCompany({ name: companyName, companyName, email, password });

it("владелец создаёт изолированные филиалы с общим или отдельным юрлицом", async () => {
  const a = await register("Главная СТО", "owner@example.test");
  const other = await register("Другая сеть", "external@example.test");
  const manager = await addMember(a.company.id, { email: "manager@example.test", name: "Менеджер", password, role: "MANAGER" });
  await expect(createHolding(a.company.id, manager.userId, { name: "Сеть СТО", prefix: "AAA" })).rejects.toThrow("владельцу");
  const rootSession = await createSession(a.user.id, a.company.id);
  expect(await resolveSession(rootSession.token)).toMatchObject({ isHoldingOwner: false });
  const holding = await createHolding(a.company.id, a.user.id, { name: "Сеть СТО", prefix: "aaa" });
  expect(await resolveSession(rootSession.token)).toMatchObject({ isHoldingOwner: true, branchPrefix: "AAA" });
  const org = await prisma.organization.findFirstOrThrow({ where: { companyId: a.company.id } });
  const b = await createHoldingBranch(a.company.id, a.user.id, { name: "Вторая СТО", prefix: "BBB", organizationId: org.id });
  await expect(createHoldingBranch(a.company.id, a.user.id, { name: "Дубликат", prefix: "bbb", organizationId: org.id })).rejects.toThrow("Префикс уже занят");
  const c = await createHoldingBranch(a.company.id, a.user.id, { name: "Третья СТО", prefix: "CCC", organizationName: "Отдельное ООО", inn: "7801234567" });
  await expect(holdingOverview(a.company.id, other.user.id)).resolves.toBeNull();

  const rootOrg = await prisma.organization.findUniqueOrThrow({ where: { id: org.id } });
  const branchOrg = await prisma.organization.findFirstOrThrow({ where: { companyId: b.id } });
  const separateOrg = await prisma.organization.findFirstOrThrow({ where: { companyId: c.id } });
  expect(branchOrg.holdingEntityKey).toBe(rootOrg.holdingEntityKey);
  expect(branchOrg.id).not.toBe(rootOrg.id);
  expect(separateOrg.holdingEntityKey).not.toBe(rootOrg.holdingEntityKey);
  expect(separateOrg.inn).toBe("7801234567");

  expect((await authenticate({ email: a.user.email, password })).workshops.map(({ id }) => id)).toEqual([a.company.id, b.id, c.id]);
  expect(await prisma.cashbox.count({ where: { companyId: b.id } })).toBe(2);
  expect(await prisma.employee.count({ where: { companyId: b.id } })).toBe(0);
  expect(b.holdingId).toBe(holding.id);

  const firstClient = await prisma.client.create({ data: { companyId: a.company.id, name: "Клиент А" } });
  const secondClient = await prisma.client.create({ data: { companyId: b.id, name: "Клиент Б" } });
  const first = await createOrder(a.company.id, { clientId: firstClient.id });
  const second = await createOrder(b.id, { clientId: secondClient.id });
  expect(first.number).toBe(second.number);
  const period = { from: new Date(0), to: new Date(Date.now() + 60_000) };
  expect((await documentJournal(a.company.id, period, "order")).map(({ number }) => number)).toEqual(["ЗН-AAA-0001"]);
  expect((await documentJournal(b.id, period, "order")).map(({ number }) => number)).toEqual(["ЗН-BBB-0001"]);
  expect(localDocumentQuery("ЗН-AAA-0001", "AAA")).toBe("ЗН-0001");
  expect(localDocumentQuery("ЗН-BBB-0001", "AAA")).toBe("ЗН-BBB-0001");
  expect(orderNo(1, "A")).toBe("ЗН-A1");
});

it("назначает сотрудника в несколько филиалов и сохраняет историю после перевода", async () => {
  const a = await register("Главная СТО", "owner@example.test");
  const other = await register("Чужая СТО", "external@example.test");
  const source = await prisma.employee.findFirstOrThrow({ where: { companyId: a.company.id } });
  const client = await prisma.client.create({ data: { companyId: a.company.id, name: "Клиент" } });
  const history = await createOrder(a.company.id, { clientId: client.id, managerId: source.id });
  await createHolding(a.company.id, a.user.id, { name: "Сеть СТО", prefix: "AAA" });
  const b = await createHoldingBranch(a.company.id, a.user.id, { name: "Филиал", prefix: "BBB", organizationName: "Юрлицо филиала" });

  await expect(assignHoldingEmployee(a.company.id, a.user.id, source.id, [other.company.id])).rejects.toThrow("этого холдинга");
  await assignHoldingEmployee(a.company.id, a.user.id, source.id, [a.company.id, b.id]);
  const [copy] = await listEmployees(b.id);
  expect(copy.name).toBe(source.name);
  expect(copy.id).not.toBe(source.id);
  expect(await listEmployees(a.company.id)).toHaveLength(1);
  await assignHoldingEmployee(a.company.id, a.user.id, source.id, [b.id]);
  expect(await listEmployees(a.company.id)).toEqual([]);
  expect(await listEmployees(b.id)).toHaveLength(1);
  expect((await prisma.workOrder.findUniqueOrThrow({ where: { id: history.id } })).managerId).toBe(source.id);
  await expect(createOrder(a.company.id, { clientId: client.id, managerId: source.id })).rejects.toThrow("переведён");

  await assignHoldingEmployee(b.id, a.user.id, copy.id, [a.company.id, b.id]);
  expect((await listEmployees(a.company.id))[0].id).toBe(source.id);
  expect((await listEmployees(b.id))[0].id).toBe(copy.id);
});
