import { expect, it } from "vitest";
import { createSession, hashPassword, resolveSession } from "@/lib/auth-core";
import { prisma } from "@/lib/db";
import { authenticate, registerCompany } from "@/lib/services/accounts";
import { issueLoginSelection, verifyLoginSelection } from "@/lib/services/login-selection";
import { addMember } from "@/lib/services/staff";

it("показывает доступные СТО и открывает сессию только в выбранном доступном кабинете", async () => {
  const password = "password1";
  const first = await registerCompany({ name: "Первый", companyName: "СТО Альфа", email: "alpha@example.test", password });
  const second = await registerCompany({ name: "Второй", companyName: "СТО Бета", email: "beta@example.test", password });
  const member = await addMember(second.company.id, { email: first.user.email, name: first.user.name, role: "MANAGER" });
  const login = await authenticate({ email: first.user.email, password });
  expect(login.workshops.map(({ id }) => id)).toEqual([first.company.id, second.company.id]);

  const proof = issueLoginSelection(login.userId, login.verifiedPasswordHash);
  await expect(verifyLoginSelection(undefined)).rejects.toThrow("Войдите заново");
  await expect(verifyLoginSelection(proof.replace(first.user.id, second.user.id))).rejects.toThrow("Войдите заново");
  const account = await verifyLoginSelection(proof);
  const session = await createSession(account.userId, second.company.id, account.verifiedPasswordHash);
  expect(await resolveSession(session.token)).toMatchObject({ companyId: second.company.id, role: "MANAGER" });

  await prisma.membership.update({ where: { id: member.id }, data: { platformBlockedAt: new Date() } });
  await expect(createSession(account.userId, second.company.id, account.verifiedPasswordHash)).rejects.toThrow("Доступ к СТО недоступен");
  expect((await authenticate({ email: first.user.email, password })).workshops.map(({ id }) => id)).toEqual([first.company.id]);

  await prisma.user.update({ where: { id: first.user.id }, data: { passwordHash: await hashPassword("password2") } });
  await expect(verifyLoginSelection(proof)).rejects.toThrow("Войдите заново");
});
