import { ActionForm, Submit } from "@/components/form";
import { Card, Field, Input, PageTitle, Select, td, th } from "@/components/ui";
import { UserError } from "@/lib/errors";
import { calendarDay, formatDate } from "@/lib/format";
import { requirePlatformAdmin } from "@/lib/platform-access";
import { listPlatformWorkshops } from "@/lib/services/platform-admin";
import {
  previewWorkshopDocuments, WORKSHOP_DOCUMENTS, WORKSHOP_DOCUMENT_KINDS, WORKSHOP_DOCUMENTS_PATH,
} from "@/lib/services/workshop-documents";
import { deleteWorkshopDocumentsAction, prepareWorkshopResetAction, resetWorkshopDataAction } from "./actions";
import { FULL_RESET_DISABLED_MESSAGE, previewWorkshopReset, workshopResetEnabled } from "@/lib/services/workshop-reset";

type Params = Record<string, string | string[] | undefined>;
const single = (value: Params[string]) => typeof value === "string" ? value : "";

export default async function WorkshopDocumentsPage({ searchParams }: { searchParams: Promise<Params> }) {
  await requirePlatformAdmin();
  const params = await searchParams;
  const filter = {
    companyId: single(params.companyId),
    kinds: typeof params.kind === "string" ? [params.kind] : params.kind ?? [],
    from: single(params.from),
    to: single(params.to),
  };
  const workshops = await listPlatformWorkshops();
  const resetEnabled = workshopResetEnabled();
  let preview: Awaited<ReturnType<typeof previewWorkshopDocuments>> | undefined;
  let error: string | undefined;
  let resetPreview: Awaited<ReturnType<typeof previewWorkshopReset>> | undefined;
  let resetError: string | undefined;
  if (params.reset === "1") {
    try {
      resetPreview = await previewWorkshopReset(filter.companyId);
    } catch (e) {
      if (!(e instanceof UserError)) throw e;
      resetError = e.message;
    }
  }
  if (params.preview === "1" && params.reset !== "1") {
    try {
      preview = await previewWorkshopDocuments(filter);
    } catch (e) {
      if (!(e instanceof UserError)) throw e;
      error = e.message;
    }
  }

  return <div className="space-y-4">
    <PageTitle>Удаление документов</PageTitle>
    <Card title="Полная очистка данных СТО">
      <p className="mb-3 text-sm text-slate-600">Удаляются все данные и настройки выбранной СТО за весь период. Остаются учётные записи, доступы, идентификатор СТО и служебные записи защиты от повторной привязки.</p>
      {!resetEnabled && <p role="status" className="mb-3 text-sm text-amber-700">{FULL_RESET_DISABLED_MESSAGE}</p>}
      <form method="get" action={WORKSHOP_DOCUMENTS_PATH} className="space-y-3">
        <input type="hidden" name="reset" value="1" />
        <Field label="СТО"><Select name="companyId" defaultValue={filter.companyId} required>
          <option value="">Выберите СТО</option>
          {workshops.map(workshop => <option key={workshop.id} value={workshop.id}>
            {workshop.name}{workshop.city ? ` · ${workshop.city}` : ""} · {workshop.id}
          </option>)}
        </Select></Field>
        <Submit>Предпросмотр полной очистки</Submit>
        {resetError && <p role="alert" className="text-sm text-red-700">{resetError}</p>}
      </form>
      {resetPreview && <div className="mt-4 space-y-3">
        <p className="font-semibold">К очистке · {resetPreview.workshopName}</p>
        <table className="w-full text-sm"><thead><tr className="border-b">
          <th scope="col" className={th}>Данные</th><th scope="col" className={`${th} text-right`}>Записи</th>
        </tr></thead><tbody>
          {resetPreview.rows.map(({ label, count }) => <tr key={label} className="border-b border-slate-100">
            <th scope="row" className={`${td} text-left font-normal`}>{label}</th><td className={`${td} text-right tabular-nums`}>{count}</td>
          </tr>)}
        </tbody><tfoot><tr className="font-semibold"><th scope="row" className={`${td} text-left`}>Итого</th><td className={`${td} text-right tabular-nums`}>{resetPreview.total}</td></tr></tfoot></table>
        {resetPreview.blockers.length > 0 && <ul className="list-disc space-y-1 pl-5 text-sm text-red-700">
          {resetPreview.blockers.map(blocker => <li key={blocker}>{blocker}</li>)}
        </ul>}
        {resetEnabled && resetPreview.canPrepare && <ActionForm
          key={`prepare-${resetPreview.digest}`}
          action={prepareWorkshopResetAction.bind(null, filter.companyId, resetPreview.digest)}
          successMessage="Команда отключения отправлена. Если ожидается подтверждение от АвтоРемХаб, обновите предпросмотр."
          className="max-w-xl space-y-3"
          inlineMessage
        >
          <p className="text-sm text-slate-600">Отключаются почта, поставщики, оборудование и связь с АвтоРемХаб выбранной СТО. Документы и настройки пока не удаляются.</p>
          <Field label="Ваш текущий пароль"><Input name="administratorPassword" type="password" autoComplete="current-password" required /></Field>
          <Submit variant="danger">Отключить интеграции для очистки</Submit>
        </ActionForm>}
        {resetEnabled && resetPreview.blockers.length === 0 && <ActionForm
          key={resetPreview.digest}
          action={resetWorkshopDataAction.bind(null, filter.companyId, resetPreview.digest)}
          successMessage="Данные СТО очищены. Нумерация начнётся с 00001."
          className="max-w-xl space-y-3"
        >
          <p className="text-sm text-red-700">Необратимо. Данные в ARH и письма на почтовом сервере не удаляются. Перед операцией завершите работу остальных пользователей, остановите внешние загрузки и создайте резервную копию базы.</p>
          <label className="flex items-start gap-2 text-sm"><input type="checkbox" name="backupConfirmed" required className="mt-1" />Резервная копия базы создана</label>
          <Field label="Введите Очистить всё"><Input name="confirmation" required autoComplete="off" /></Field>
          <Field label="Ваш текущий пароль"><Input name="administratorPassword" type="password" autoComplete="current-password" required /></Field>
          <Submit variant="danger">Очистить все данные СТО</Submit>
        </ActionForm>}
      </div>}
    </Card>
    <Card title="Отбор документов">
      <form method="get" action={WORKSHOP_DOCUMENTS_PATH} className="space-y-4">
        <input type="hidden" name="preview" value="1" />
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="СТО"><Select name="companyId" defaultValue={filter.companyId} required>
            <option value="">Выберите СТО</option>
            {workshops.map((workshop) => <option key={workshop.id} value={workshop.id}>
              {workshop.name}{workshop.city ? ` · ${workshop.city}` : ""} · {workshop.id}
            </option>)}
          </Select></Field>
          <Field label="Дата с"><Input type="date" name="from" defaultValue={filter.from} /></Field>
          <Field label="Дата по"><Input type="date" name="to" defaultValue={filter.to} /></Field>
        </div>
        <p className="text-sm text-slate-600">Границы периода включаются по московскому времени. Пустые даты означают весь период.</p>
        <fieldset>
          <legend className="mb-2 text-sm font-medium">Виды документов</legend>
          <div className="grid gap-2 sm:grid-cols-2">
            {WORKSHOP_DOCUMENT_KINDS.map((kind) => <label key={kind} className="flex items-start gap-2 text-sm">
              <input type="checkbox" name="kind" value={kind} defaultChecked={filter.kinds.includes(kind)} className="mt-1" />
              <span>{WORKSHOP_DOCUMENTS[kind].label} <small className="text-slate-500">· {WORKSHOP_DOCUMENTS[kind].dateLabel}</small></span>
            </label>)}
          </div>
        </fieldset>
        <Submit>Предварительный просмотр</Submit>
        {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
      </form>
    </Card>

    {preview && <Card title={`К удалению · ${preview.workshopName}`}>
      <p className="mb-2 text-sm text-slate-600">
        Период {filter.from ? `с ${formatDate(calendarDay(filter.from))}` : "с начала учёта"}{" "}
        {filter.to ? `по ${formatDate(calendarDay(filter.to))}` : "без конечной даты"} · СТО {filter.companyId}
      </p>
      <table className="w-full text-sm">
        <thead><tr className="border-b"><th scope="col" className={th}>Вид документа</th><th scope="col" className={`${th} text-right`}>Количество</th></tr></thead>
        <tbody>
          {preview.rows.map(({ kind, label, count }) => <tr key={kind} className="border-b border-slate-100">
            <th scope="row" className={`${td} text-left font-normal`}>{label}</th><td className={`${td} text-right tabular-nums`}>{count}</td>
          </tr>)}
        </tbody>
        <tfoot><tr className="font-semibold"><th scope="row" className={`${td} text-left`}>Итого</th><td className={`${td} text-right tabular-nums`}>{preview.total}</td></tr></tfoot>
      </table>
      {!preview.total && <p role="status" className="mt-3 text-sm text-slate-600">По выбранным условиям документов нет.</p>}
      {preview.blockers.length > 0 && <ul className="mt-3 list-disc space-y-1 pl-5 text-sm text-red-700">
        {preview.blockers.map((blocker) => <li key={blocker}>{blocker}</li>)}
      </ul>}
      {preview.total > 0 && preview.blockers.length === 0 && <ActionForm
        key={preview.digest}
        action={deleteWorkshopDocumentsAction.bind(null, filter, preview.digest)}
        successMessage={preview.resetNumbers ? "Документы удалены. Нумерация начнётся с 00001" : "Документы удалены"}
        className="mt-4 max-w-xl space-y-3"
      >
        <p className="text-sm text-red-700">Документы удаляются безвозвратно вместе со строками, вложениями и складскими движениями. Удаление проведённых документов меняет остатки и отчёты.</p>
        <p className="text-sm font-medium">{preview.resetNumbers
          ? "Будут удалены все документы этой СТО. Нумерация каждого вида начнётся заново с 00001."
          : "У этой СТО останутся документы. Текущая нумерация сохранится."}</p>
        <Field label="Введите Удали"><Input name="confirmation" required autoComplete="off" /></Field>
        <Field label="Ваш текущий пароль"><Input name="administratorPassword" type="password" autoComplete="current-password" required /></Field>
        <Submit variant="danger">Удалить безвозвратно</Submit>
      </ActionForm>}
    </Card>}
  </div>;
}
