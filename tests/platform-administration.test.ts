import { expect, it } from "vitest";
import { createSession, resolveSession } from "@/lib/auth-core";
import { prisma } from "@/lib/db";
import { authenticate, registerCompany } from "@/lib/services/accounts";
import { addMember } from "@/lib/services/staff";
import {
  changeWorkshopBlock, changeWorkshopMemberBlock, deletePlatformWorkshop, getPlatformWorkshop, resetWorkshopMemberPassword,
} from "@/lib/services/platform-admin";

const password = "test-password";
const register = (companyName: string, email: string) => registerCompany({ name: companyName, companyName, email, password });

it("выдаёт доступ разработчика только назначенному аккаунту", async () => {
  const { company, user } = await register("Администратор платформы", "top87_87@mail.ru");
  const session = await createSession(user.id, company.id);
  expect(await resolveSession(session.token)).toMatchObject({ isPlatformAdmin: false });
  await prisma.user.update({ where: { id: user.id }, data: { platformAdmin: true } });
  expect(await resolveSession(session.token)).toMatchObject({ isPlatformAdmin: true });
});

it("блокирует сессии СТО и отдельного аккаунта, сохраняя доступ к другой СТО", async () => {
  const a = await register("СТО Альфа", "alpha@example.test");
  const b = await register("СТО Бета", "beta@example.test");
  const member = await addMember(b.company.id, { email: a.user.email, name: a.user.name, role: "MANAGER" });
  const sessionA = await createSession(a.user.id, a.company.id);
  const sessionB = await createSession(a.user.id, b.company.id);
  await changeWorkshopMemberBlock(b.company.id, member.id, b.user.id, true);
  expect(await resolveSession(sessionB.token)).toBeNull();
  expect(await resolveSession(sessionA.token)).not.toBeNull();
  await expect(createSession(a.user.id, b.company.id)).rejects.toThrow("Доступ к СТО недоступен");
  await changeWorkshopMemberBlock(b.company.id, member.id, b.user.id, false);
  await changeWorkshopBlock(a.company.id, true);
  try {
    expect(await resolveSession(sessionA.token)).toBeNull();
    expect(await authenticate({ email: a.user.email, password })).toMatchObject({ companyId: b.company.id });
    await expect(prisma.company.update({ where: { id: a.company.id }, data: { city: "Москва" } })).rejects.toThrow();
  } finally {
    await changeWorkshopBlock(a.company.id, false);
  }
  expect(await resolveSession(sessionA.token)).toBeNull();
  expect(await authenticate({ email: a.user.email, password })).toMatchObject({ companyId: a.company.id });
});

it("сбрасывает пароль и удаляет данные СТО с вложениями, сохраняя общий аккаунт", async () => {
  const a = await register("СТО Альфа", "alpha@example.test");
  const b = await register("СТО Бета", "beta@example.test");
  const shared = await addMember(a.company.id, { email: b.user.email, name: b.user.name, role: "MANAGER" });
  const session = await createSession(b.user.id, b.company.id);
  await resetWorkshopMemberPassword(a.company.id, shared.id, a.user.id, {
    password: "new-password", confirmPassword: "new-password",
  });
  expect(await resolveSession(session.token)).toBeNull();
  expect(await authenticate({ email: b.user.email, password: "new-password" })).toMatchObject({ companyId: b.company.id });
  const client = await prisma.client.create({ data: { name: "Клиент", companyId: a.company.id } });
  const order = await prisma.workOrder.create({ data: { companyId: a.company.id, clientId: client.id, number: 1 } });
  const attachment = await prisma.attachment.create({ data: {
    companyId: a.company.id, docKind: "ORDER", docId: order.id,
    name: "Фото", mime: "image/png", size: 1, data: new Uint8Array([1]),
  } });
  const owner = await prisma.membership.findUniqueOrThrow({ where: { userId_companyId: { userId: a.user.id, companyId: a.company.id } } });
  await prisma.offlineReserve.create({ data: { companyId: a.company.id, masterMembershipId: owner.id, phase: "OFFLINE" } });
  await changeWorkshopBlock(a.company.id, true);
  await deletePlatformWorkshop(a.company.id);
  expect(await getPlatformWorkshop(a.company.id)).toBeNull();
  expect(await prisma.workOrder.findUnique({ where: { id: order.id } })).toBeNull();
  expect(await prisma.attachment.findUnique({ where: { id: attachment.id } })).toBeNull();
  expect(await prisma.user.findUnique({ where: { id: a.user.id } })).toBeNull();
  expect(await getPlatformWorkshop(b.company.id)).toMatchObject({ memberships: [{ user: { id: b.user.id } }] });
});
