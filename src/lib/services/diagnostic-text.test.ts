import {describe,it,expect} from "vitest";
import {parseLaunchText} from "./diagnostic-text";
describe("LAUNCH text",()=>{
 it("preserves leading zeroes and repeated codes without inventing column values",()=>{
 const result=parseLaunchText("VIN:TEST1234567890123\nВремя испытания:2025-04-15 06:22:01AM\nПробег:123456 km\n01331 Нет сигнала\n01331 Нет связи\nP1882 Ошибка");
 expect(result.vin).toBe("TEST1234567890123");
 expect(result.localDateTime).toBe("2025-04-15T06:22:01");
 expect(result.rows.map(r=>r.code)).toEqual(["01331","01331","P1882"]);
 });
 it("does not invent missing dates or VIN",()=>{expect(parseLaunchText("VIN:unknown").vin).toBeNull();expect(parseLaunchText("").localDateTime).toBeNull();});
  it("does not consume the next field when a value is empty", () => {
    const result = parseLaunchText("Пробег:\nГод выпуска:2020\nVIN:\nСерии а/м:Test");
    expect(result.mileage).toBeNull();
    expect(result.vin).toBeNull();
    expect(result.year).toBe("2020");
    expect(result.make).toBe("Test");
  });

  it("handles noon, midnight and invalid calendar dates", () => {
    expect(parseLaunchText("Время испытания:2025-04-15 12:00:00AM").localDateTime)
      .toBe("2025-04-15T00:00:00");
    expect(parseLaunchText("Время испытания:2025-04-15 12:00:00PM").localDateTime)
      .toBe("2025-04-15T12:00:00");
    expect(parseLaunchText("Время испытания:2025-02-30 10:00:00").localDateTime)
      .toBeNull();
  });
});
