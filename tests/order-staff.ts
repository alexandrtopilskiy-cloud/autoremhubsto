import { createEmployee } from "@/lib/services/staff";

export async function orderStaff(companyId: string) {
  const [mechanic, manager] = await Promise.all([
    createEmployee(companyId, { name: "Механик", kind: "EXECUTOR" }),
    createEmployee(companyId, { name: "Менеджер", kind: "MANAGER" }),
  ]);
  return { executorId: mechanic.id, managerId: manager.id };
}
