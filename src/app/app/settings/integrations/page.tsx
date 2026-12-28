import { Card, Field, Input, PageTitle } from "@/components/ui";
import { ActionForm, Submit } from "@/components/form";
import { Allowed } from "@/components/manager-only";
import { requireSession } from "@/lib/auth";
import { notFound } from "next/navigation";
import { prisma } from "@/lib/db";
import { can } from "@/lib/permissions";
import { IntegrationProvider } from "@prisma/client";
import { saveRosskoSettingsAction, saveEuroavtoSettingsAction, saveAutoeuroSettingsAction } from "./actions";
import { CheckConnectionButton } from "./check-button";
import { CheckEuroavtoButton } from "./check-euroavto-button";
import { CheckAutoeuroButton } from "./check-autoeuro-button";
import { saveDiagnosticMailbox, checkDiagnosticConnection, receiveDiagnosticReports, retryDiagnosticReport, reparseDiagnosticReport, retryDiagnosticMailAction, saveAlignmentReminderWork } from "./diagnostic-actions";
import { DiagnosticAttach } from "./diagnostic-attach";
import { EquipmentCard } from "./equipment-card";
import { ArhCard } from "./arh-card";
import { ArhScheduleCard } from "./arh-schedule-card";
import { getArhConnectionStatus } from "@/lib/services/arh-connection";
import { isLocalRuntime } from "@/lib/local-runtime";
import { IntegrationTabs } from "./integration-tabs";

export default async function IntegrationsPage() {
  const s = await requireSession();
  if (!can(s.perms, "settings")) notFound();
  const editable = !s.cloudReadOnly && can(s.perms, "settings", "EDIT");
  
  // Получаем настройки Rossko
  const rossko = await prisma.integration.findUnique({
    where: { companyId_provider: { companyId: s.companyId, provider: IntegrationProvider.ROSSKO } },
    select: { id: true },
  });

  // Получаем настройки ЕвроАвто
  const euroavto = await prisma.integration.findUnique({
    where: { companyId_provider: { companyId: s.companyId, provider: IntegrationProvider.EUROAVTO } },
    select: { id: true },
  });

  const autoeuro = await prisma.integration.findUnique({
    where: { companyId_provider: { companyId: s.companyId, provider: IntegrationProvider.AUTOEVRO } },
    select: { id: true },
  });

  const local = isLocalRuntime();
  const arh = !local && can(s.perms, "settings", "FULL") ? await getArhConnectionStatus() : null;
  const canConfigureAlignment = !local && !s.cloudReadOnly && can(s.perms, "settings", "FULL");
  const alignmentSettings = canConfigureAlignment ? await prisma.company.findUnique({
    where: { id: s.companyId }, select: { alignmentReminderWorkId: true },
  }) : null;
  const alignmentCatalog = canConfigureAlignment ? await prisma.work.findMany({
    where: { companyId: s.companyId },
    select: { id: true, name: true },
    orderBy: [{ name: "asc" }, { id: "asc" }],
  }) : [];
  const equipment = local ? null : await prisma.equipmentDevice.findFirst({ where: { companyId: s.companyId, kind: "TECHNOVECTOR" }, orderBy: { createdAt: "asc" }, select: { id: true, name: true, enabled: true, agentLastSeenAt: true, agentTokenHash: true, standCheckedAt: true, standHealth: true } });
  const mailbox = local ? null : await prisma.diagnosticMailbox.findFirst({where:{companyId:s.companyId},orderBy:{id:"asc"},select:{host:true,login:true,enabled:true,intervalSeconds:true,lastCheckedAt:true,lastError:true,sources:{where:{parser:"LAUNCH"},select:{subjects:true,senders:true},take:1}}});
  const mailIssues = local || !can(s.perms,"settings","FULL") ? [] : await prisma.diagnosticMailIssue.findMany({where:{mailbox:{companyId:s.companyId}},orderBy:{createdAt:"desc"},take:50,select:{id:true,uid:true,createdAt:true,errorCode:true}});
  const diagnosticInbox = local || !can(s.perms,"settings","FULL") ? [] : await prisma.diagnosticInbox.findMany({where:{companyId:s.companyId},orderBy:{receivedAt:"desc"},take:50,select:{id:true,source:true,receivedAt:true,status:true,errorCode:true,documentId:true}});
  return (
    <div className="flex flex-col gap-4">
      <PageTitle>Интеграции</PageTitle>
      
      <Allowed perms={s.perms} section="settings">
        <IntegrationTabs tabs={[
          ...(arh ? [{ id: "arh", label: "AutoRemHub", content: <>
            <ArhCard state={arh.state} revocationSync={arh.revocationSync} editable={!s.cloudReadOnly} />
            {arh?.state === "active" && !s.cloudReadOnly && <ArhScheduleCard />}
          </> }] : []),
          { id: "rossko", label: "Rossko", content: <>
            <Card title="Rossko">
              <p className="mb-4 text-sm text-slate-600">
                Интеграция позволяет получать заказы, оформленные на сайте Rossko, и создавать на их основе приходные накладные.
              </p>
              
              {editable && <ActionForm action={saveRosskoSettingsAction} reset successMessage="Ключи сохранены"
                className="flex flex-col gap-3">
                {rossko && <p className="text-sm text-slate-600">Заполните поле ключа, который хотите заменить.</p>}
                <Field label="Ключ доступа 1 (KEY1)">
                  <Input name="key1" type="password" autoComplete="new-password" required={!rossko} />
                </Field>
                <Field label="Ключ доступа 2 (KEY2)">
                  <Input name="key2" type="password" autoComplete="new-password" required={!rossko} />
                </Field>
                <div><Submit>Сохранить настройки</Submit></div>
              </ActionForm>}
              <div className="mt-3 flex flex-wrap items-center gap-3">
                <CheckConnectionButton />
                {rossko && <span className="text-sm text-slate-600">Ключи настроены</span>}
              </div>
            </Card>
          </> },
          { id: "euroavto", label: "ЕвроАвто", content: <>
            <Card title="ЕвроАвто">
              <p className="mb-4 text-sm text-slate-600">
                Интеграция позволяет получать заказы из системы WHLS (ЕвроАвто).
              </p>
              
              {editable && <ActionForm action={saveEuroavtoSettingsAction} reset successMessage="Настройки ЕвроАвто сохранены"
                className="flex flex-col gap-3">
                {euroavto && <p className="text-sm text-slate-600">Введите логин и пароль, чтобы обновить данные.</p>}
                <Field label="Логин">
                  <Input name="login" autoComplete="username" required={!euroavto} />
                </Field>
                <Field label="Пароль">
                  <Input name="password" type="password" autoComplete="new-password" required={!euroavto} />
                </Field>
                <div><Submit>Сохранить настройки</Submit></div>
              </ActionForm>}
              
              <div className="mt-3 flex flex-wrap items-center gap-3">
                {euroavto && <CheckEuroavtoButton />}
                {euroavto && <span className="text-sm text-slate-600">Настройки сохранены</span>}
              </div>
              <div className="mt-3 flex flex-wrap items-center gap-3">
                {euroavto && <span className="text-sm text-slate-600">Настройки сохранены</span>}
              </div>
            </Card>
          </> },
          { id: "autoeuro", label: "АвтоЕвро", content: <>
            <Card title="АвтоЕвро">
              <p className="mb-4 text-sm text-slate-600">
                Интеграция позволяет получать заказы из системы АвтоЕвро (API v2).
              </p>
              
              {editable && <ActionForm action={saveAutoeuroSettingsAction} reset successMessage="API-ключ сохранен"
                className="flex flex-col gap-3">
                {autoeuro && <p className="text-sm text-slate-600">Введите новый ключ, чтобы обновить данные.</p>}
                <Field label="API-ключ">
                  <Input name="apiKey" type="password" autoComplete="off" required={!autoeuro} />
                </Field>
                <div><Submit>Сохранить настройки</Submit></div>
              </ActionForm>}
              
              <div className="mt-3 flex flex-wrap items-center gap-3">
                {autoeuro && <CheckAutoeuroButton />}
                {autoeuro && <span className="text-sm text-slate-600">Настройки сохранены</span>}
              </div>
            </Card>
          </> },
          { id: "diagnostics", label: "Диагностика", content: <>
            <Card title="Диагностическое оборудование">
              {local ? <p>Настройка доступна в облачном кабинете.</p> : <>
                <p className="mb-3 text-sm">Получение диагностических PDF из почты по IMAP с TLS (порт 993).</p>
                <p className="text-sm">Статус: {mailbox?.enabled ? "Включено" : "Отключено"}</p>
                <p className="text-sm">Последняя проверка: {mailbox?.lastCheckedAt?.toISOString() ?? "Нет данных"}</p>
                {mailbox?.lastError && <p role="alert" className="text-sm text-red-600">Ошибка получения почты. Проверьте настройки.</p>}
                {!s.cloudReadOnly && can(s.perms,"settings","FULL") && <ActionForm action={saveDiagnosticMailbox} successMessage="Настройки сохранены" className="mt-3 flex flex-col gap-3">
                  <Field label="IMAP-сервер"><Input name="host" defaultValue={mailbox?.host ?? ""} required /></Field>
                  <Field label="Почтовый ящик"><Input name="login" defaultValue={mailbox?.login ?? ""} required /></Field>
                  <Field label="Пароль приложения"><Input name="password" type="password" autoComplete="new-password" required={!mailbox} /></Field>
                  {mailbox && <p className="text-sm">Оставьте пароль пустым, если он не изменился.</p>}
                  <Field label="Темы писем LAUNCH (по одной на строку)"><textarea className="w-full rounded border p-2" name="subjects" required defaultValue={mailbox?.sources[0]?.subjects.join("\n") ?? "Отчет о диагностике\n.pdf"} /></Field>
                  <Field label="Разрешённые отправители (по одному на строку)"><textarea className="w-full rounded border p-2" name="senders" required defaultValue={mailbox?.sources[0]?.senders.join("\n") ?? "diagnostic_report@verify.cnlaunch.com"} /></Field>
                  <Field label="Интервал проверки, секунд"><Input name="interval" type="number" min={60} max={3600} defaultValue={mailbox?.intervalSeconds ?? 60} required /></Field>
                  <label className="flex items-center gap-2"><input type="checkbox" name="enabled" defaultChecked={mailbox?.enabled ?? false} />Включить получение отчётов</label>
                  <div><Submit>Сохранить настройки</Submit></div>
                </ActionForm>}
                {mailbox && !s.cloudReadOnly && can(s.perms,"settings","FULL") && <ActionForm action={checkDiagnosticConnection} successMessage="Подключение к почте успешно"><Submit>Проверить подключение</Submit></ActionForm>}
                {mailbox?.enabled && !s.cloudReadOnly && can(s.perms,"settings","FULL") && <ActionForm action={receiveDiagnosticReports} successMessage="Проверка почты завершена"><Submit>Получить отчёты сейчас</Submit></ActionForm>}
              </>}
            </Card>
            {!local && can(s.perms,"settings","FULL") && <div className="md:col-span-2"><Card title="Журнал ошибок получения почты">
              <p className="mb-2 text-sm text-slate-500">Последние 50 зарегистрированных ошибок отдельных писем. Получение последующих писем продолжается.</p>
              {!mailIssues.length ? <p className="text-sm">Ошибок отдельных писем не зарегистрировано.</p> : <div className="overflow-x-auto"><table className="w-full text-left text-sm">
                <thead><tr><th>Дата (UTC)</th><th>Номер письма IMAP</th><th>Причина</th><th>Действия</th></tr></thead>
                <tbody>{mailIssues.map(issue=><tr key={issue.id} className="border-b"><td className="py-2">{issue.createdAt.toISOString()}</td><td>{issue.uid.toString()}</td><td>{issue.errorCode==="IMAP_ATTACHMENT_MISSING"?"PDF не получен: проверьте вложение или ссылку":issue.errorCode==="IMAP_MESSAGE_REVIEW"?"Письмо требует проверки (например, превышен размер)":issue.errorCode}</td>
                  <td>
                    {!s.cloudReadOnly && mailbox?.enabled && (
                      <ActionForm action={retryDiagnosticMailAction} successMessage="PDF получен и поставлен в очередь обработки">
                        <input type="hidden" name="issueId" value={issue.id} />
                        <Submit>Повторить</Submit>
                      </ActionForm>
                    )}
                  </td>
                </tr>)}</tbody>
              </table></div>}
            </Card></div>}
            {!local && can(s.perms,"settings","FULL") && <div className="md:col-span-2"><Card title="Журнал входящих диагностических отчётов">
              <p className="mb-3 text-sm text-slate-600">Последние 50 полученных PDF. Документы с ошибками сохраняются для дальнейшей обработки.</p>
              {!diagnosticInbox.length ? <p className="text-sm">Отчёты ещё не поступали.</p> : <div className="overflow-x-auto"><table className="w-full text-left text-sm">
                <thead><tr className="border-b"><th className="p-2">Получен (UTC)</th><th className="p-2">Источник</th><th className="p-2">Статус</th><th className="p-2">Причина</th><th className="p-2">Документ</th></tr></thead>
                <tbody>{diagnosticInbox.map(entry=><tr key={entry.id} className="border-b">
                  <td className="p-2">{entry.receivedAt.toISOString().slice(0,19).replace("T"," ")}</td>
                  <td className="p-2">{entry.source}</td>
                  <td className="p-2">{entry.status==="STORED"?"Сохранён":entry.status==="PENDING"?"Ожидает обработки":entry.status==="NEEDS_REVIEW"?"Требует проверки":entry.status==="FAILED"?"Ошибка обработки":"Неизвестный статус"}</td>
                  <td className="p-2">{entry.errorCode==="UNMATCHED_VIN"?"Автомобиль не определён":entry.errorCode==="UNSUPPORTED_SOURCE"?"Источник не поддерживается":entry.errorCode==="PROCESSING_FAILED"?"Не удалось обработать PDF":entry.errorCode?"Требуется проверка":"—"}</td>
                  <td className="p-2"><a className="text-blue-600 underline" href={`/api/diagnostic-inbox/${entry.id}`} target="_blank" rel="noreferrer">Исходный PDF</a> <a className="text-blue-600 underline" href={`/api/diagnostic-inbox/${entry.id}?download=1`}>Скачать</a> {entry.documentId && can(s.perms,"orders","VIEW") ? <a className="text-blue-600 underline" href={`/api/vehicle-documents/${entry.documentId}`} target="_blank" rel="noreferrer">Открыть PDF</a> : "—"}{entry.status==="STORED" && entry.source==="LAUNCH" && entry.documentId && !s.cloudReadOnly && can(s.perms,"orders","EDIT") && <ActionForm action={reparseDiagnosticReport} successMessage="Данные отчёта обновлены"><input type="hidden" name="inboxId" value={entry.id}/><Submit>Повторно разобрать PDF</Submit></ActionForm>}{!s.cloudReadOnly && can(s.perms,"orders","EDIT") && ["NEEDS_REVIEW","FAILED"].includes(entry.status) && <><DiagnosticAttach id={entry.id}/><ActionForm action={retryDiagnosticReport} successMessage="Отчёт поставлен в очередь"><input type="hidden" name="inboxId" value={entry.id}/><Submit>Повторить обработку</Submit></ActionForm></>}</td>
                </tr>)}</tbody>
              </table></div>}
            </Card></div>}
          </> },
          { id: "technovector", label: "ТехноВектор", content: <>
            <Card title="ТехноВектор (Стенд развала-схождения)">
              {local ? <p>Настройка оборудования доступна в облачном кабинете.</p> : <EquipmentCard editable={!s.cloudReadOnly && can(s.perms, "settings", "FULL")} device={equipment ? { id: equipment.id, name: equipment.name, enabled: equipment.enabled, lastSeen: equipment.agentLastSeenAt?.toISOString() ?? null, hasToken: Boolean(equipment.agentTokenHash), standCheckedAt: equipment.standCheckedAt?.toISOString() ?? null, standHealth: equipment.standHealth } : null} />}
            </Card>
            {canConfigureAlignment && <Card title="Напоминание о сход-развале">
              <p className="mb-3 text-sm text-slate-600">
                Через шесть месяцев после подтверждённой регулировки менеджер сможет добавить выбранную работу в заказ-наряд.
              </p>
              <ActionForm action={saveAlignmentReminderWork} successMessage="Настройка сохранена" className="flex flex-col gap-3">
                <Field label="Работа из справочника">
                  <select name="workId" className="w-full rounded border p-2" defaultValue={alignmentCatalog.some(work => work.id === alignmentSettings?.alignmentReminderWorkId) ? alignmentSettings?.alignmentReminderWorkId ?? "" : ""}>
                    <option value="">Не выбрана</option>
                    {alignmentCatalog.map(work => <option key={work.id} value={work.id}>{work.name}</option>)}
                  </select>
                </Field>
                {alignmentSettings?.alignmentReminderWorkId && !alignmentCatalog.some(work => work.id === alignmentSettings.alignmentReminderWorkId) && <p className="text-sm text-amber-700">Ранее выбранная работа удалена. Выберите другую услугу.</p>}
                <div><Submit>Сохранить настройки</Submit></div>
              </ActionForm>
            </Card>}
          </> },
        ]} />
      </Allowed>
    </div>
  );
}
