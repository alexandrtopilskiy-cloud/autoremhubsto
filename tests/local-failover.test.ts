import { randomUUID } from "node:crypto";
import { gunzipSync } from "node:zlib";
import { afterEach, expect, it, vi } from "vitest";
import { prisma } from "@/lib/db";
import { readReplica, desktopFormat } from "@/lib/services/offline-replica";
import { pollDesktop } from "@/lib/services/local-desktop-sync";

// Exercise the real local database and write guards without touching a Windows profile.
vi.mock("@/lib/services/local-cabinet", () => ({
  workstationKey: async () => ({}),
  deviceProof: () => ({ publicKey: "test", signature: "test" }),
}));

afterEach(async () => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  await prisma.offlineDesktopSync.deleteMany();
});

async function local(confirmed = true) {
  const { id: companyId } = await prisma.company.create({ data: { name: "Резервная СТО" } });
  const snapshot = await prisma.$transaction(tx => readReplica(tx, companyId, desktopFormat));
  await prisma.offlineDesktopSync.create({ data: {
    companyId, deviceId: randomUUID(), localMode: "READY",
    checkpoint: confirmed ? { snapshot, proof: "a".repeat(64) } : { snapshot },
  } });
  let now = 100;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  const calls: string[] = [];
  let connected = false;
  vi.stubGlobal("fetch", async (_url: string, init: { body: Buffer }) => {
    const { kind } = JSON.parse(gunzipSync(init.body).toString());
    calls.push(kind);
    if (!connected) throw new TypeError("fetch failed", { cause: { code: "ENETUNREACH" } });
    return Response.json(kind === "probe" ? { mode: "online" } :
      { mode: "online", proof: "b".repeat(64), digest: snapshot.digest });
  });
  return {
    calls, reconnect: () => { connected = true; }, advance: (ms: number) => { now += ms; },
    write: () => prisma.client.create({ data: { companyId, name: "Клиент" } }),
    mode: async () => (await prisma.offlineDesktopSync.findUniqueOrThrow({ where: { companyId } })).localMode,
  };
}

it("при кратком сбое повторяет проверку связи до конца защитной паузы", async () => {
  const pc = await local();
  expect(await pollDesktop()).toMatchObject({ mode: "waiting", error: expect.stringContaining("ENETUNREACH") });
  pc.advance(5000);
  pc.reconnect();
  expect(await pollDesktop()).toEqual({ mode: "online" });
  expect(pc.calls).toEqual(["pulse", "probe", "pulse"]);
  expect(await pc.mode()).toBe("READY");
  await expect(pc.write()).rejects.toThrow("STO_OFFLINE_READ_ONLY");
});

it("при обрыве связи сначала разрешает просмотр, затем запись по подтверждённой копии", async () => {
  const pc = await local();
  expect(await pollDesktop()).toMatchObject({ mode: "waiting" });
  pc.advance(74_999);
  expect(await pollDesktop()).toMatchObject({ mode: "waiting" });
  await expect(pc.write()).rejects.toThrow("STO_OFFLINE_READ_ONLY");
  pc.advance(1);
  expect(await pollDesktop()).toEqual({ mode: "offline" });
  expect(await pc.mode()).toBe("EDIT");
  await expect(pc.write()).resolves.toMatchObject({ name: "Клиент" });
});

it("без первой успешной сверки не открывает запись даже при длительном отключении", async () => {
  const pc = await local(false);
  await pollDesktop();
  pc.advance(180_000);
  expect(await pollDesktop()).toMatchObject({ mode: "waiting", error: expect.stringContaining("Первая сверка") });
  expect(await pc.mode()).toBe("READY");
  await expect(pc.write()).rejects.toThrow("STO_OFFLINE_READ_ONLY");
});
