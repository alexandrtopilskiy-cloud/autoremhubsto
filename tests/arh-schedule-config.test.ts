import { describe, expect, it, vi } from "vitest";
import { prisma } from "@/lib/db";
import { registerCompany } from "@/lib/services/accounts";
import { requireSession } from "@/lib/auth";
import { assertCan } from "@/lib/permissions";
import { listArhScheduleConfig, setWorkplaceCapabilities, setArhWorkMapping } from "@/lib/services/arh-schedule-config";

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
