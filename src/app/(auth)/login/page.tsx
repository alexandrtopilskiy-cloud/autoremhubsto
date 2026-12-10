import Link from "next/link";
import Image from "next/image";
import { Card } from "@/components/ui";
import { prisma } from "@/lib/db";
import { isLocalRuntime } from "@/lib/local-runtime";
import { LoginForm } from "./login-form";

export const dynamic = "force-dynamic";

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ "local-ready"?: string; "password-changed"?: string }> }) {
  const local = isLocalRuntime();
  const params = await searchParams;
  const localReady = local ? params["local-ready"] : undefined;
  const needsSetup = local && !await prisma.company.findFirst({ select: { id: true } });
  return (
    <>
      <Image src="/brand/workspace-logo.gif" alt="STO.AUTOREMHUB" width={1080} height={620}
        priority unoptimized className="mx-auto h-auto w-full max-w-[320px] mix-blend-multiply" />
      <Card title="Вход">
        {!local && params["password-changed"] === "1" &&
          <p role="status" className="mb-3 text-sm text-green-700">Пароль изменён. Войдите с новым паролем.</p>}
        {!needsSetup && localReady && (
          <p className="mb-3 text-sm text-slate-600" role="status">
            {localReady === "1"
              ? "Снимок подтверждён. Войдите с email владельца и локальным паролем."
              : "Снимок загружен. Сервер не подтвердил сверку."}
          </p>
        )}
        {needsSetup ? (
          <Link className="text-blue-600" href="/local-setup">Настроить офлайн-кабинет</Link>
        ) : (
          <LoginForm />
        )}
      </Card>
    </>
  );
}
