import {describe,it,expect} from "vitest";
import {alignmentDueDate,isAlignmentOverdue} from "./alignment-reminder";
describe("alignment reminder",()=>{
 it("clamps end of month",()=>expect(alignmentDueDate(new Date("2026-08-31T12:00:00Z")).toISOString()).toBe("2027-02-28T12:00:00.000Z"));
 it("uses leap year",()=>expect(alignmentDueDate(new Date("2027-08-31T12:00:00Z")).toISOString()).toBe("2028-02-29T12:00:00.000Z"));
 it("requires strictly more than six months",()=>{
 const start=new Date("2026-01-01T00:00:00Z");
 expect(isAlignmentOverdue(start,new Date("2026-07-01T00:00:00Z"))).toBe(false);
 expect(isAlignmentOverdue(start,new Date("2026-07-01T00:00:00.001Z"))).toBe(true);
 });
});
