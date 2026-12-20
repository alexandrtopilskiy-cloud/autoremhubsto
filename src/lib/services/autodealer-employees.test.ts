import { describe, expect, it } from "vitest";
import { parseAutodealerEmployees } from "./autodealer-employees";

const employee = {
  source_id: "123", name: "Иванов Иван", organization: "ИП Иванов",
  hired_on: "2025-01-03", terminated_on: null, roles: ["Директор"], operational_role: "MANAGER",
};
const file = (employees: unknown[]) => Buffer.from(JSON.stringify({ format: "autodealer-employees-v1", employees }));

describe("импорт сотрудников АвтоДилера", () => {
  it("принимает файл одного справочника с явной рабочей категорией", () => {
    expect(parseAutodealerEmployees(file([employee])).errors).toEqual([]);
  });
  it("блокирует неуказанную категорию, повтор ID и невозможную дату", () => {
    const result = parseAutodealerEmployees(file([
      { ...employee, operational_role: null, hired_on: "2026-02-30" },
      { ...employee, name: "Петров Петр" },
    ]));
    expect(result.errors.map((e) => e.message).join(" ")).toMatch(/operational_role/);
    expect(result.errors.map((e) => e.message).join(" ")).toMatch(/Повторяется ID/);
    expect(result.errors.map((e) => e.message).join(" ")).toMatch(/Неверная дата/);
  });
});
