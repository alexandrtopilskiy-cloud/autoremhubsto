import { afterEach, expect, it, vi } from "vitest";
import { IntegrationProvider } from "@prisma/client";
import { saveRosskoSettingsAction } from "@/app/app/settings/integrations/actions";
import { requireSession, type SessionCtx } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { PRESETS } from "@/lib/permissions";
import { getIntegration } from "@/lib/services/integrations";

vi.mock("@/lib/auth", () => ({ requireSession: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
// This test checks local encryption and partial updates without contacting the supplier.
vi.mock("@/lib/services/rossko", () => ({ checkRosskoConnection: async () => ({ success: true, message: "Тест" }) }));
afterEach(() => vi.unstubAllEnvs());

function keys(key1: string, key2: string) {
  const form = new FormData();
  form.set("key1", key1);
  form.set("key2", key2);
  return form;
}

it("показывает ошибку отсутствующего секрета в форме и сохраняет пару только после шифрования", async () => {
  const company = await prisma.company.create({ data: { name: "СТО Rossko" } });
  const session: Partial<SessionCtx> = { companyId: company.id, cloudReadOnly: false, perms: PRESETS.OWNER };
  vi.mocked(requireSession).mockResolvedValue(session as SessionCtx);

  vi.stubEnv("ENCRYPTION_SECRET", undefined);
  const credentials = keys("synthetic-key-one", "synthetic-key-two");
  expect(await saveRosskoSettingsAction(undefined, credentials)).toMatchObject({ error: expect.stringContaining("ENCRYPTION_SECRET") });
  expect(await prisma.integration.count({ where: { companyId: company.id } })).toBe(0);

  vi.stubEnv("ENCRYPTION_SECRET", "test-only-encryption-secret");
  expect(await saveRosskoSettingsAction(undefined, keys("only-one-key", ""))).toMatchObject({ error: expect.stringContaining("KEY1 и KEY2") });
  expect(await saveRosskoSettingsAction(undefined, credentials)).toMatchObject({ ok: expect.any(Number) });
  const row = await prisma.integration.findFirstOrThrow({ where: { companyId: company.id } });
  expect(row.encryptedCredentials).not.toContain("synthetic-key-one");
  expect(await saveRosskoSettingsAction(undefined, keys("", "replaced-key-two"))).toMatchObject({ ok: expect.any(Number) });
  expect(await getIntegration(IntegrationProvider.ROSSKO)).toMatchObject({
    credentials: { key1: "synthetic-key-one", key2: "replaced-key-two" },
  });
});
