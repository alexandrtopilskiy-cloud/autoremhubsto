import {describe,it,expect} from "vitest";
import {parseLaunchText} from "./diagnostic-text";
describe("LAUNCH text",()=>{
 it("preserves leading zeroes and repeated codes without inventing column values",()=>{
 const result=parseLaunchText("VIN:WVGZZZ1TZ9W092937\nВремя испытания:2026-12-11 06:22:01AM\nПробег:307550 km\n01331 Нет сигнала\n01331 Нет связи\nP1882 Ошибка");
 expect(result.vin).toBe("WVGZZZ1TZ9W092937");
 expect(result.localDateTime).toBe("2026-12-11T06:22:01");
 expect(result.rows.map(r=>r.code)).toEqual(["01331","01331","P1882"]);
 });
 it("does not invent missing dates or VIN",()=>{expect(parseLaunchText("VIN:unknown").vin).toBeNull();expect(parseLaunchText("").localDateTime).toBeNull();});
});
