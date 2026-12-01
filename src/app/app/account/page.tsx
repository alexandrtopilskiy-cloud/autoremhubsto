import { notFound } from "next/navigation";
import { AccountPasswordFields } from "@/components/account-password-fields";
import { ActionForm, Submit } from "@/components/form";
import { Card, PageTitle } from "@/components/ui";
import { requireSession } from "@/lib/auth";
import { OFFLINE_READ_ONLY_MESSAGE } from "@/lib/errors";
import { isLocalRuntime } from "@/lib/local-runtime";
import { changeOwnPasswordAction } from "./actions";

export default async function AccountPage() {
  if (isLocalRuntime()) notFound();
  const session = await requireSession();
  return <div className="flex max-w-lg flex-col gap-4">
    <PageTitle>Мой аккаунт</PageTitle>
    <Card title="Сменить пароль">
      {session.cloudReadOnly ? <p className="text-sm text-slate-600">{OFFLINE_READ_ONLY_MESSAGE}</p> : (
        <ActionForm action={changeOwnPasswordAction} className="space-y-3">
          <AccountPasswordFields own />
          <p className="text-sm text-slate-500">После сохранения нужно снова войти в кабинет.</p>
          <Submit>Сохранить пароль</Submit>
        </ActionForm>
      )}
    </Card>
  </div>;
}
