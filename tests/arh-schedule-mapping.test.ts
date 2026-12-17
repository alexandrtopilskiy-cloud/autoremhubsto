import assert from "node:assert/strict";
import { it } from "vitest";
import { remoteGroupKey, resolveArhWorkGroup, suggestGroupMappings } from "@/lib/services/arh-schedule-mapping";

const body = { groupCode: "LG", groupName: "Кузов" };
const engine = { groupCode: "LG", groupName: "Двигатель" };
const group = (remote: typeof body, workGroupId: string) => ({
  remoteGroupCode: remote.groupCode, remoteGroupName: remote.groupName, workGroupId,
});

it("автоматически подбирает только однозначные совпадения названия; код LG не объединяет группы", () => {
  const found = suggestGroupMappings([body,engine,{groupCode:"OT",groupName:"Прочее"}], [
    {id:"b",name:"  КУЗОВ "}, {id:"e",name:"Двигатель"},
  ], []);
  assert.deepEqual(found.map(row => row.suggestedWorkGroupId), ["b","e",null]);
  assert.notEqual(remoteGroupKey(body),remoteGroupKey(engine));
});

it("не пытается угадать похожие названия или выбрать между неоднозначными вариантами", () => {
  const found = suggestGroupMappings([body,engine,{groupCode:"EN",groupName:"ДВИГАТЕЛЬ"}], [
    {id:"b1",name:"Кузов"}, {id:"b2",name:"кузов"}, {id:"e",name:"Двигатель"},
  ], []);
  assert.deepEqual(found.map(row => row.suggestedWorkGroupId), [null,null,null]);
  assert.equal(suggestGroupMappings([body],[{id:"b",name:"Кузовной ремонт"}],[])[0].suggestedWorkGroupId,null);
});

it("ручное соответствие сохраняет приоритет; новая работа наследует сохранённую группу, исключение сильнее группы", () => {
  const mappings = [group(body,"manual"),group(engine,"motor")];
  const result = suggestGroupMappings([body,engine],[{id:"name-match",name:"Кузов"}],mappings);
  assert.deepEqual(result.map(row => row.savedWorkGroupId),["manual","motor"]);
  assert.deepEqual(result.map(row => row.suggestedWorkGroupId),[null,null]);
  const overrides = [{remoteWorkTypeId:"123",workGroupId:"exception"}];
  assert.equal(resolveArhWorkGroup({...body,id:"123"},overrides,mappings),"exception");
  assert.equal(resolveArhWorkGroup({...body,id:"new-work"},overrides,mappings),"manual");
  assert.equal(resolveArhWorkGroup({...engine,id:"other"},overrides,mappings),"motor");
  assert.equal(resolveArhWorkGroup({...body,groupName:"Переименованный кузов",id:"other"},overrides,mappings),null);
  assert.equal(resolveArhWorkGroup({...body,id:"new-work"},[],[]),null);
});
