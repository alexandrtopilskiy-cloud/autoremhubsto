"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { createSession, setSessionCookie } from "@/lib/auth";
import { fields, run, type FormState } from "@/lib/actions";
import { UserError } from "@/lib/errors";
import { isLocalRuntime } from "@/lib/local-runtime";
import { authenticate, registerCompany } from "@/lib/services/accounts";
import { issueLoginSelection, LOGIN_SELECTION_COOKIE, LOGIN_SELECTION_SECONDS, verifyLoginSelection } from "@/lib/services/login-selection";

type LoginState = (NonNullable<FormState> & { workshops?: { id: string; name: string; city: string | null }[] }) | undefined;

export async function registerAction(_: FormState, fd: FormData): Promise<FormState> {
  if (isLocalRuntime()) redirect("/login");
  let ids: { userId: string; companyId: string } | undefined;
  const res = await run(async () => {
    const { user, company } = await registerCompany(fields(fd));
    ids = { userId: user.id, companyId: company.id };
  });
  if (!ids) return res;
  const s = await createSession(ids.userId, ids.companyId);
  await setSessionCookie(s.token, s.expiresAt);
  redirect("/app");
}

export async function loginAction(_: LoginState, fd: FormData): Promise<LoginState> {
  const jar = await cookies();
  jar.delete(LOGIN_SELECTION_COOKIE);
  let session: Awaited<ReturnType<typeof createSession>> | undefined;
  let workshops: NonNullable<LoginState>["workshops"];
  const result = await run(async () => {
    const account = await authenticate(fields(fd));
    if (!isLocalRuntime() && account.workshops.length > 1) {
      jar.set(LOGIN_SELECTION_COOKIE, issueLoginSelection(account.userId, account.verifiedPasswordHash), {
        httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production",
        path: "/", maxAge: LOGIN_SELECTION_SECONDS,
      });
      workshops = account.workshops;
    } else {
      session = await createSession(account.userId, account.companyId, account.verifiedPasswordHash);
    }
  });
  if (!session) return workshops ? { workshops } : result;
  await setSessionCookie(session.token, session.expiresAt);
  redirect("/app");
}

export async function selectWorkshopAction(_: FormState, fd: FormData): Promise<FormState> {
  if (isLocalRuntime()) redirect("/login");
  const jar = await cookies();
  let session: Awaited<ReturnType<typeof createSession>> | undefined;
  const result = await run(async () => {
    const companyId = fd.get("companyId");
    if (typeof companyId !== "string" || !companyId) throw new UserError("Выберите СТО");
    const account = await verifyLoginSelection(jar.get(LOGIN_SELECTION_COOKIE)?.value);
    session = await createSession(account.userId, companyId, account.verifiedPasswordHash);
  });
  if (!session) return result;
  jar.delete(LOGIN_SELECTION_COOKIE);
  await setSessionCookie(session.token, session.expiresAt);
  redirect("/app");
}
