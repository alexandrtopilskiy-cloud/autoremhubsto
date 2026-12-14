import { expect, it } from "vitest";
import { installerVersion } from "@/lib/windows-installer";

it("показывает версию опубликованного EXE с ведущими нулями", () => {
  expect(installerVersion([
    { name: "other.exe", label: "v.1.19.001" },
    { name: "AutoRemHub-Setup-x64.exe", label: "AutoRemHub СТО для Windows x64 v.1.18.002" },
  ])).toBe("1.18.002");
});

it("не подставляет версию сайта при отсутствии номера установщика", () => {
  expect(installerVersion([])).toBeUndefined();
  expect(installerVersion([{ name: "AutoRemHub-Setup-x64.exe", label: null }])).toBeUndefined();
  expect(installerVersion([{ name: "AutoRemHub-Setup-x64.exe", label: "v.1.2.3" }])).toBeUndefined();
});
