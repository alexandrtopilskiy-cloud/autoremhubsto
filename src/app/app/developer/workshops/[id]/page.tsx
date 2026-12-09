import Link from "next/link";
import { notFound } from "next/navigation";
import { AccountPasswordFields } from "@/components/account-password-fields";
import { ActionForm, Submit } from "@/components/form";
import { Badge, Card, Field, Input, PageTitle, td, th } from "@/components/ui";
import { formatDate } from "@/lib/format";
import { requirePlatformAdmin } from "@/lib/platform-access";
import { isLocalRuntime } from "@/lib/local-runtime";
import { roleLabel } from "@/lib/roles";
import { getPlatformWorkshop, WORKSHOPS_PATH } from "@/lib/services/platform-admin";
import { deleteWorkshopAction, resetWorkshopPasswordAction, setWorkshopBlockedAction, setWorkshopMemberBlockedAction } from "../actions";

export default async function WorkshopPage({ params }: { params: Promise<{ id: string }> }) {
  const actor = await requirePlatformAdmin();
  const { id } = await params;
  const workshop = await getPlatformWorkshop(id);
  if (!workshop) notFound();
  const ownWorkshop = actor.companyId === id;
  const blocked = Boolean(workshop.platformBlockedAt);

  return <div className="space-y-4">
    <PageTitle tab={workshop.name} actions={
      <div className="flex flex-wrap gap-3 text-sm text-blue-700">
        {!isLocalRuntime() && <Link href={`/app/developer/documents?companyId=${encodeURIComponent(id)}`} className="hover:underline">Удаление документов</Link>}
        <Link href={WORKSHOPS_PATH} className="hover:underline">Все СТО</Link>
      </div>
    }>{workshop.name}</PageTitle>
    <Card title="Сведения о СТО" actions={
      <Badge tone={blocked ? "red" : "green"}>{blocked ? "Заблокирована" : "Подключена"}</Badge>
    }>
      <dl className="grid gap-3 text-sm sm:grid-cols-2 lg:grid-cols-3">
        {[
          ["Идентификатор", workshop.id], ["Город", workshop.city || "—"], ["Подключена", formatDate(workshop.createdAt)],
          ["Клиенты", workshop._count.clients], ["Заказ-наряды", workshop._count.workOrders], ["Вложения", workshop._count.attachments],
        ].map(([label, value]) => <div key={label}><dt className="text-slate-500">{label}</dt><dd className="mt-1 break-all">{value}</dd></div>)}
      </dl>
      {workshop.organizations.length > 0 && <ul aria-label="Юридические лица" className="mt-3 space-y-1 text-sm">
        {workshop.organizations.map(({ name, inn }, index) => <li key={index}>{name}{inn ? ` · ИНН ${inn}` : ""}</li>)}
      </ul>}
      {!ownWorkshop && <ActionForm action={setWorkshopBlockedAction.bind(null, id, !blocked)} className="mt-4">
        <Submit variant={blocked ? "ghost" : "danger"}>{blocked ? "Разблокировать СТО" : "Заблокировать СТО"}</Submit>
      </ActionForm>}
      {ownWorkshop && <p className="mt-3 text-sm text-slate-500">Блокировка и удаление текущей СТО недоступны из её кабинета.</p>}
    </Card>

    <Card title="Аккаунты">
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead><tr className="border-b">
            {["ФИО", "Логин", "Роль", "Добавлен", "Доступ к СТО", "Действия"].map((label) => <th scope="col" key={label} className={th}>{label}</th>)}
          </tr></thead>
          <tbody>{workshop.memberships.map((member) => {
            const memberBlocked = Boolean(member.platformBlockedAt);
            return <tr key={member.id} className="border-b border-slate-100">
              <td className={td}>{member.user.name}</td>
              <td className={td}>{member.user.email}</td>
              <td className={td}>{member.customRole?.name ?? roleLabel(member.role)}</td>
              <td className={td}>{formatDate(member.createdAt)}</td>
              <td className={td}><Badge tone={memberBlocked || blocked ? "red" : "green"}>
                {memberBlocked ? "Аккаунт заблокирован" : blocked ? "СТО заблокирована" : "Активен"}
              </Badge></td>
              <td className={td}>{member.user.id === actor.userId ? (
                <Link href="/app/account" className="text-blue-700 hover:underline">Мой аккаунт</Link>
              ) : <div className="min-w-52 space-y-2">
                <ActionForm action={setWorkshopMemberBlockedAction.bind(null, id, member.id, !memberBlocked)}>
                  <Submit variant="ghost">{memberBlocked ? "Разблокировать аккаунт" : "Заблокировать аккаунт"}</Submit>
                </ActionForm>
                <details>
                  <summary className="cursor-pointer text-blue-700">Сбросить пароль</summary>
                  <ActionForm action={resetWorkshopPasswordAction.bind(null, id, member.id)} reset className="mt-2 space-y-2" successMessage="Пароль изменён">
                    {member.user._count.memberships > 1 && <p className="text-sm text-amber-800">Пароль изменится для всех СТО этого аккаунта.</p>}
                    <AccountPasswordFields own={false} />
                    <Field label="Ваш текущий пароль"><Input name="administratorPassword" type="password" autoComplete="current-password" required /></Field>
                    <Submit>Сохранить новый пароль</Submit>
                  </ActionForm>
                </details>
              </div>}</td>
            </tr>;
          })}</tbody>
        </table>
      </div>
    </Card>

    {!ownWorkshop && <Card title="Удаление СТО">
      <details>
        <summary className="cursor-pointer text-red-700">Удалить СТО и её данные</summary>
        <p className="my-3 text-sm text-slate-700">Документы, вложения и остальные данные этой СТО будут удалены из рабочей базы. Аккаунты с доступом к другим СТО сохранятся.</p>
        <ActionForm action={deleteWorkshopAction.bind(null, id)} className="max-w-sm space-y-3">
          <Field label="Введите Удали"><Input name="confirmation" required autoComplete="off" /></Field>
          <Field label="Ваш текущий пароль"><Input name="administratorPassword" type="password" autoComplete="current-password" required /></Field>
          <Submit variant="danger">Удалить безвозвратно</Submit>
        </ActionForm>
      </details>
    </Card>}
  </div>;
}
