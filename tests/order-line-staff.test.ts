import { describe, expect, it } from "vitest";
import { prisma } from "@/lib/db";
import {
  addItem, addWork, assignOrderLineEmployee, createOrder, getOrder, orderSummary, postOrder, updateWorkLine,
} from "@/lib/services/orders";
import { orderRewards } from "@/lib/services/payroll";
import { executorsReport, managersReport } from "@/lib/services/reports";

const period = { from: new Date(0), to: new Date(Date.now() + 86_400_000) };

describe("сотрудники в строках заказ-наряда", () => {
  it("требует назначения по каждой строке и считает отчёты и начисления по выбранным сотрудникам", async () => {
    const { id: companyId } = await prisma.company.create({ data: { name: "Альфа" } });
    const { id: foreignCompany } = await prisma.company.create({ data: { name: "Бета" } });
    const client = await prisma.client.create({ data: { companyId, name: "Клиент" } });
    const employee = (name: string, kind: "MANAGER" | "EXECUTOR", rate = 0, tenant = companyId) => prisma.employee.create({
      data: { companyId: tenant, name, kind, salesPercent: rate, workPercent: rate },
    });
    const [header, mechanic, managerA, managerB, foreign] = await Promise.all([
      employee("В шапке", "MANAGER", 30), employee("Механик", "EXECUTOR", 40),
      employee("Приёмщик", "MANAGER", 10), employee("Менеджер запчастей", "MANAGER", 20),
      employee("Другая СТО", "MANAGER", 30, foreignCompany),
    ]);
    const order = await createOrder(companyId, { clientId: client.id, managerId: header.id });
    const work = await addWork(companyId, order.id, { name: "Диагностика", normHours: 1, price: 10000 });
    const part = await addItem(companyId, order.id, { name: "Фильтр", qty: 2, price: 5000 });
    const assign = (line: typeof work | typeof part, kind: "WORK" | "ITEM", role: "EXECUTOR" | "MANAGER", employeeId: string) =>
      assignOrderLineEmployee(companyId, order.id, line.id, { kind, role, employeeId });
    await expect(postOrder(companyId, order.id)).rejects.toThrow("механика для работы");
    await expect(assign(work, "WORK", "EXECUTOR", managerA.id)).rejects.toThrow("действующего механика");
    await expect(assign(part, "ITEM", "MANAGER", foreign.id)).rejects.toThrow("действующего менеджера");
    await assign(work, "WORK", "EXECUTOR", mechanic.id);
    await expect(postOrder(companyId, order.id)).rejects.toThrow("менеджера для работы");
    await assign(work, "WORK", "MANAGER", managerA.id);
    await updateWorkLine(companyId, order.id, work.id, { unitNormHours: 1, multiplicity: 1 });
    await expect(postOrder(companyId, order.id)).rejects.toThrow("менеджера для запчасти");
    await assign(part, "ITEM", "MANAGER", managerB.id);
    await prisma.employee.update({ where: { id: managerB.id }, data: { active: false } });
    await expect(postOrder(companyId, order.id)).rejects.toThrow("менеджера для запчасти");
    expect((await getOrder(companyId, order.id)).status).toBe("DRAFT");
    await prisma.employee.update({ where: { id: managerB.id }, data: { active: true } });
    await postOrder(companyId, order.id);
    await expect(assign(part, "ITEM", "MANAGER", managerA.id)).rejects.toThrow("проведён");

    expect((await executorsReport(companyId, period)).rows).toMatchObject([
      { name: mechanic.name, count: 1, sum: 10000, reward: 4000 },
    ]);
    const report = await managersReport(companyId, period);
    expect(report.rows).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: managerA.name, orders: 1, works: 10000, items: 0, reward: 1000 }),
      expect.objectContaining({ name: managerB.name, orders: 1, works: 0, items: 10000, reward: 2000 }),
    ]));
    expect(report.rows).toHaveLength(2);
    expect(report.totals).toMatchObject({ orders: 1, total: 20000, reward: 3000 });
    const payroll = await orderRewards(companyId, period);
    expect(payroll.get(managerA.id)?.[0].reward).toBe(1000);
    expect(payroll.get(managerB.id)?.[0].reward).toBe(2000);
    expect(payroll.has(header.id)).toBe(false);
    expect((await orderSummary(companyId, order.id)).manager).toBe(3000);

    const historical = await createOrder(companyId, { clientId: client.id, managerId: header.id });
    await addWork(companyId, historical.id, { name: "Из истории", price: 10000 });
    await prisma.workOrder.update({ where: { id: historical.id }, data: { status: "POSTED", closedAt: new Date() } });
    expect((await managersReport(companyId, period)).rows).toContainEqual(
      expect.objectContaining({ name: header.name, works: 10000, reward: 3000 }),
    );
  });
});
