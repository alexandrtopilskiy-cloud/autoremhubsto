import { notFound, redirect } from "next/navigation";
import { ActionForm, Submit } from "@/components/form";
import { Card, Field, Input } from "@/components/ui";
import { prisma } from "@/lib/db";
import { isLocalRuntime } from "@/lib/local-runtime";
import { localPairAction, localSetupAction } from "./actions";

export const dynamic = "force-dynamic";

export default async function LocalSetupPage() {
  if (!isLocalRuntime()) notFound();
  if (await prisma.company.findFirst({ select: { id: true } })) redirect("/login");

  return (
    <>
      <header className="space-y-2 text-sm text-slate-700">
        <h1 className="text-xl font-semibold text-slate-900">Настройка офлайн-кабинета</h1>
        <p>На этом ПК ещё нет базы СТО. Для первой настройки нужен интернет. Откройте сайт в браузере под владельцем, назначенным мастером, и выберите «Резервный ПК».</p>
        <p>Для возврата на сайт в программе нажмите Ctrl+Shift+O.</p>
      </header>
      <Card title="1. Привязка ПК">
        <p className="mb-3 text-sm">Если этот ПК уже привязан под текущей учётной записью Windows, переходите к шагу 2. Иначе на сайте нажмите «Получить код привязки».</p>
        <ActionForm action={localPairAction} className="flex flex-col gap-3" reset
          successMessage="ПК привязан. На сайте нажмите «Проверить статус» и получите код для шага 2.">
          <Field label="Код привязки с сайта · 10 минут">
            <Input name="pairingCode" required minLength={32} maxLength={32} autoComplete="off" />
          </Field>
          <Submit>Привязать ПК</Submit>
        </ActionForm>
      </Card>
      <Card title="2. Загрузка базы СТО">
        <p className="mb-3 text-sm">На сайте нажмите «Проверить статус» → «Получить код загрузки». Вставьте второй код ниже. Придумайте отдельный пароль для входа без интернета.</p>
        <ActionForm action={localSetupAction} className="flex flex-col gap-3">
          <Field label="Код загрузки снимка · 15 минут">
            <Input name="code" required minLength={32} maxLength={32} autoComplete="off" />
          </Field>
          <Field label="Локальный пароль · от 8 символов">
            <Input name="password" type="password" required minLength={8} autoComplete="new-password" />
          </Field>
          <p className="text-sm text-amber-900">После активации держите программу открытой. При потере связи или закрытии программы сайт перейдёт в режим просмотра до сверки.</p>
          <Submit>Загрузить снимок</Submit>
        </ActionForm>
      </Card>
    </>
  );
}
