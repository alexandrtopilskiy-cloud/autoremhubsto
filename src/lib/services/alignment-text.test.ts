import { describe, expect, it } from "vitest";
import { parseAlignmentText } from "./alignment-text";

const sample = [
  "1234567",
  "Отчет о регулировке",
  "15.04.2025 16:51 - 17:01",
  "Номер автомобиля: TEST123 Пробег: 12345 VIN: TEST1234567890123",
  "Модель автомобиля: Test>Model",
  "Передний мост",
  "Развал: левый     -1°22'    +0°38'    -1°02'    -1°02'",
  "Продольный наклон шкворня: левый   +5°29'   +7°29'   ---   ---",
  "Задний мост",
  "Схождение: правое    -0°05'   +0°15'   +0°19'   +0°19'",
  "Угол движения    ---   ---   -0°08'   -0°08'",
].join("\n");

describe("Technovector report", () => {
  it("extracts metadata and local measurement dates", () => {
    expect(parseAlignmentText(sample)).toMatchObject({
      reportNumber: "1234567", vin: "TEST1234567890123", plate: "TEST123",
      mileage: 12345, model: "Test>Model",
      startedAtLocal: "2025-04-15T16:51:00",
      endedAtLocal: "2025-04-15T17:01:00",
      adjustmentConfirmed: false,
    });
  });

  it("preserves axle, signed minutes and missing measurements", () => {
    expect(parseAlignmentText(sample).measurements).toEqual([
      { axle: "FRONT", name: "Развал: левый", min: -82, max: 38, initial: -62, final: -62,
        initialEvaluation: "IN_RANGE", finalEvaluation: "IN_RANGE" },
      { axle: "FRONT", name: "Продольный наклон шкворня: левый", min: 329, max: 449, initial: null, final: null,
        initialEvaluation: null, finalEvaluation: null },
      { axle: "REAR", name: "Схождение: правое", min: -5, max: 15, initial: 19, final: 19,
        initialEvaluation: "OUT_OF_RANGE", finalEvaluation: "OUT_OF_RANGE" },
      { axle: "REAR", name: "Угол движения", min: null, max: null, initial: -8, final: -8,
        initialEvaluation: null, finalEvaluation: null },
    ]);
  });

  it("includes both normative boundaries", () => {
    const result = parseAlignmentText("Передний мост\nСхождение: левое -0°05' +0°15' -0°05' +0°15'");
    expect(result.measurements[0]).toMatchObject({
      initialEvaluation: "IN_RANGE", finalEvaluation: "IN_RANGE",
    });
  });

  it("does not invent dates or confirm adjustment from changed values", () => {
    const result = parseAlignmentText("31.02.2025 16:51 - 17:01\nЗадний мост\nРазвал: левый -2°01' -0°01' -1°05' -1°06'");
    expect(result).toMatchObject({
      startedAtLocal: null, endedAtLocal: null, vin: null, adjustmentConfirmed: false,
    });
    expect(result.measurements[0]).toMatchObject({ initial: -65, final: -66 });
  });
});
