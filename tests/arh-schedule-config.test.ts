import { describe, expect, it, vi } from "vitest";
import { randomBytes, randomUUID } from "node:crypto";
import { encrypt } from "@/lib/crypto";
import { fetchArhGroupCatalog, fetchArhWorkCatalog } from "@/lib/services/arh-work-catalog";
import { prisma } from "@/lib/db";
import { registerCompany } from "@/lib/services/accounts";
import { requireSession } from "@/lib/auth";
import { assertCan } from "@/lib/permissions";
import { listArhScheduleConfig, setWorkplaceCapabilities, setArhWorkMapping, setArhGroupMappings } from "@/lib/services/arh-schedule-config";

vi.mock("@/lib/auth", () => ({ requireSession: vi.fn() }));
vi.mock("@/lib/permissions", () => ({ assertCan: vi.fn() }));
vi.mock("@/lib/local-runtime", () => ({ isLocalRuntime: () => false }));

async function fixture(suffix: string) {
  const { company } = await registerCompany({companyName: suffix, name:"Owner", email:suffix+"@example.test", password:"password123"});
  const post = await prisma.workplace.create({data:{companyId:company.id,name:"Post"}});
  const group = await prisma.workGroup.create({data:{companyId:company.id,name:"Test group"}});
  return {company,post,group};
}
function session(companyId:string, cloudReadOnly=false) {
  vi.mocked(requireSession).mockResolvedValue({companyId,cloudReadOnly} as Awaited<ReturnType<typeof requireSession>>);
}

describe("ARH schedule configuration", () => {
  it("replaces capabilities and maps or removes work types", async () => {
    const a=await fixture("schedule-a"); session(a.company.id);
    await setWorkplaceCapabilities({workplaceId:a.post.id,workGroupIds:[a.group.id,a.group.id]});
    await setArhWorkMapping({remoteWorkTypeId:"123",workGroupId:a.group.id});
    const config=await listArhScheduleConfig();
    expect(config.workplaces.find(p=>p.id===a.post.id)?.capabilities).toEqual([{workGroupId:a.group.id}]);
    expect(config.mappings).toEqual([{companyId:a.company.id,remoteWorkTypeId:"123",workGroupId:a.group.id}]);
    await setWorkplaceCapabilities({workplaceId:a.post.id,workGroupIds:[]});
    await setArhWorkMapping({remoteWorkTypeId:"123",workGroupId:null});
    expect(await prisma.workplaceCapability.count({where:{companyId:a.company.id}})).toBe(0);
    expect(await prisma.arhWorkMapping.count({where:{companyId:a.company.id}})).toBe(0);
  });
  it("rejects foreign posts and groups without altering existing settings", async () => {
    const a=await fixture("schedule-a"), b=await fixture("schedule-b"); session(a.company.id);
    await setWorkplaceCapabilities({workplaceId:a.post.id,workGroupIds:[a.group.id]});
    await expect(setWorkplaceCapabilities({workplaceId:b.post.id,workGroupIds:[a.group.id]})).rejects.toThrow();
    await expect(setWorkplaceCapabilities({workplaceId:a.post.id,workGroupIds:[b.group.id]})).rejects.toThrow();
    await expect(setArhWorkMapping({remoteWorkTypeId:"123",workGroupId:b.group.id})).rejects.toThrow();
    expect(await prisma.workplaceCapability.count({where:{companyId:a.company.id}})).toBe(1);
    expect((await listArhScheduleConfig()).workplaces.some(p=>p.id===b.post.id)).toBe(false);
    await expect(prisma.workplaceCapability.create({data:{companyId:a.company.id,workplaceId:a.post.id,workGroupId:b.group.id}})).rejects.toThrow();
  });
  it("denies unauthorized and read-only sessions", async () => {
    const a=await fixture("schedule-a"); session(a.company.id);
    vi.mocked(assertCan).mockImplementation(()=>{throw new Error("Forbidden");});
    try {
      await expect(listArhScheduleConfig()).rejects.toThrow("Forbidden");
      await expect(setWorkplaceCapabilities({workplaceId:a.post.id,workGroupIds:[a.group.id]})).rejects.toThrow("Forbidden");
      await expect(setArhWorkMapping({remoteWorkTypeId:"123",workGroupId:a.group.id})).rejects.toThrow("Forbidden");
    } finally {vi.mocked(assertCan).mockReset();}
    session(a.company.id,true);
    await expect(setArhWorkMapping({remoteWorkTypeId:"123",workGroupId:a.group.id})).rejects.toThrow();
    expect(await prisma.arhWorkMapping.count({where:{companyId:a.company.id}})).toBe(0);
  });
  it("blocks configuration changes after desktop lease expires", async () => {
    const a=await fixture("schedule-lease"); session(a.company.id);
    await prisma.offlineDesktopSync.create({data:{companyId:a.company.id,deviceId:"test-device",leaseUntil:new Date(Date.now()-60000)}});
    await expect(setWorkplaceCapabilities({workplaceId:a.post.id,workGroupIds:[a.group.id]})).rejects.toThrow("автономном режиме");
    await expect(setArhWorkMapping({remoteWorkTypeId:"123",workGroupId:a.group.id})).rejects.toThrow("автономном режиме");
    expect(await prisma.workplaceCapability.count({where:{companyId:a.company.id}})).toBe(0);
    expect(await prisma.arhWorkMapping.count({where:{companyId:a.company.id}})).toBe(0);
    await prisma.offlineDesktopSync.update({where:{companyId:a.company.id},data:{leaseUntil:new Date(Date.now()+60000)}});
    await setWorkplaceCapabilities({workplaceId:a.post.id,workGroupIds:[a.group.id]});
    expect(await prisma.workplaceCapability.count({where:{companyId:a.company.id}})).toBe(1);
  });
});


const remoteGroups = [
  {groupCode:"LG",groupName:"Кузов"},
  {groupCode:"LG",groupName:"Двигатель"},
];
async function connect(companyId: string, remoteOrganizationId = "101") {
  return prisma.arhConnection.create({ data: {
    companyId, connectionId: randomUUID(), remoteOrganizationId,
    incomingTokenHash: randomBytes(32).toString("hex"), outgoingToken: encrypt("test-outgoing-token"), active: true,
  } });
}
function mockCatalog(items = remoteGroups) {
  const request = vi.fn<(url: URL, init?: RequestInit) => Promise<Response>>(async () => Response.json({items}));
  vi.stubGlobal("fetch", request);
  return request;
}
function change(remote: typeof remoteGroups[number], previousWorkGroupId: string | null, workGroupId: string | null) {
  return {...remote, previousWorkGroupId, workGroupId};
}

describe("group mapping and automatic catalog", () => {
  it("uses the current tenant token and exact optional work group filter", async () => {
    const a=await fixture("group-catalog"), connection=await connect(a.company.id); session(a.company.id);
    const request = mockCatalog();
    try {
      expect(await fetchArhGroupCatalog()).toEqual({items:remoteGroups,connectionId:connection.connectionId});
      const [url, init] = request.mock.calls[0];
      expect(url.pathname).toBe("/api/integrations/v1/catalog/work-groups");
      expect(init?.headers).toMatchObject({Authorization:"Bearer test-outgoing-token"});
      expect(init).toMatchObject({cache:"no-store",redirect:"error"});
      const group = remoteGroups[0];
      request.mockResolvedValueOnce(Response.json({items:[{...group,id:"123",name:"Работа",code:"LG-00001"}],nextCursor:null}));
      expect((await fetchArhWorkCatalog("12",group)).items).toHaveLength(1);
      const workUrl = request.mock.calls[1][0];
      expect(workUrl.pathname).toBe("/api/integrations/v1/catalog/work-types");
      expect(workUrl.searchParams.get("groupCode")).toBe("LG");
      expect(workUrl.searchParams.get("groupName")).toBe("Кузов");
      expect(workUrl.searchParams.get("after")).toBe("12");
      request.mockResolvedValueOnce(Response.json({items:[group,group]}));
      await expect(fetchArhGroupCatalog()).rejects.toThrow("Не удалось получить справочник");
      await prisma.arhConnection.update({where:{id:connection.id},data:{active:false,revokedAt:new Date()}});
      await expect(fetchArhGroupCatalog()).rejects.toThrow("Подключите интеграцию ARH");
    } finally { vi.unstubAllGlobals(); }
  });

  it("saves distinct group pairs atomically, preserves individual mappings and cascades deleted local group", async () => {
    const a=await fixture("group-save"), connection=await connect(a.company.id); session(a.company.id);
    const other=await prisma.workGroup.create({data:{companyId:a.company.id,name:"Other"}});
    await setArhWorkMapping({remoteWorkTypeId:"123",workGroupId:other.id});
    mockCatalog();
    try {
      await setArhGroupMappings({connectionId:connection.connectionId,changes:[
        change(remoteGroups[0],null,a.group.id),change(remoteGroups[1],null,other.id),
      ]});
      expect((await listArhScheduleConfig()).groupMappings).toHaveLength(2);
      expect(await prisma.arhWorkMapping.findUnique({where:{companyId_remoteWorkTypeId:{companyId:a.company.id,remoteWorkTypeId:"123"}}})).toMatchObject({workGroupId:other.id});
      await setArhGroupMappings({connectionId:connection.connectionId,changes:[change(remoteGroups[0],a.group.id,null)]});
      expect(await prisma.arhWorkGroupMapping.count({where:{companyId:a.company.id}})).toBe(1);
      await prisma.workGroup.delete({where:{id:other.id}});
      expect(await prisma.arhWorkGroupMapping.count({where:{companyId:a.company.id}})).toBe(0);
    } finally { vi.unstubAllGlobals(); }
  });

  it("rejects foreign local groups, unknown remote groups, stale previews and stale connection without partial writes", async () => {
    const a=await fixture("group-atomic-a"), b=await fixture("group-atomic-b");
    const connection=await connect(a.company.id), other=await connect(b.company.id,"102"); session(a.company.id);
    mockCatalog();
    try {
      const first=change(remoteGroups[0],null,a.group.id);
      await expect(setArhGroupMappings({connectionId:other.connectionId,changes:[first]})).rejects.toThrow("подключение ARH изменились");
      await expect(setArhGroupMappings({connectionId:connection.connectionId,changes:[first,change(remoteGroups[1],null,b.group.id)]})).rejects.toThrow("Группа работ СТО не найдена");
      await expect(setArhGroupMappings({connectionId:connection.connectionId,changes:[change({groupCode:"LG",groupName:"Несуществующая"},null,a.group.id)]})).rejects.toThrow("Справочник");
      expect(await prisma.arhWorkGroupMapping.count()).toBe(0);
      await setArhGroupMappings({connectionId:connection.connectionId,changes:[first]});
      await expect(setArhGroupMappings({connectionId:connection.connectionId,changes:[
        first,change(remoteGroups[1],null,a.group.id),
      ]})).rejects.toThrow("Соответствия уже изменились");
      expect(await prisma.arhWorkGroupMapping.count()).toBe(1);
      session(b.company.id);
      expect((await listArhScheduleConfig()).groupMappings).toEqual([]);
    } finally { vi.unstubAllGlobals(); }
  });

  it("rejects changes when the lease expires or the connection is revoked during remote catalog read", async () => {
    const a=await fixture("group-race"), connection=await connect(a.company.id); session(a.company.id);
    const request=mockCatalog();
    const input={connectionId:connection.connectionId,changes:[change(remoteGroups[0],null,a.group.id)]};
    try {
      await prisma.offlineDesktopSync.create({data:{companyId:a.company.id,deviceId:"test-device",leaseUntil:new Date(Date.now()-60000)}});
      await expect(setArhGroupMappings(input)).rejects.toThrow("автономном режиме");
      await prisma.offlineDesktopSync.update({where:{companyId:a.company.id},data:{leaseUntil:new Date(Date.now()+60000)}});
      request.mockImplementationOnce(async () => {
        await prisma.arhConnection.update({where:{id:connection.id},data:{active:false,revokedAt:new Date()}});
        return Response.json({items:remoteGroups});
      });
      await expect(setArhGroupMappings(input)).rejects.toThrow("Подключение ARH изменилось");
      expect(await prisma.arhWorkGroupMapping.count()).toBe(0);
    } finally { vi.unstubAllGlobals(); }
  });
});
