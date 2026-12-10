"use client";

import { startTransition, useActionState } from "react";
import { importEmployeesAction, type EmployeeImportState } from "./actions";

export function EmployeeImportForm({ workshops, selected }: {
  workshops: { id: string; name: string }[]; selected: string;
}) {
  const [state, action, pending] = useActionState<EmployeeImportState, FormData>(importEmployeesAction, undefined);
  const report = state?.report;
  return <form className="space-y-4" onSubmit={(event) => {
    event.preventDefault();
    const data = new FormData(event.currentTarget, (event.nativeEvent as SubmitEvent).submitter);
    startTransition(() => action(data));
  }}>
    <label className="block text-sm font-medium">СТО назначения
      <select name="companyId" defaultValue={selected} required className="mt-1 block w-full rounded-md border border-slate-300 p-2">
        <option value="">Выберите СТО</option>
        {workshops.map((w) => <option key={w.id} value={w.id}>{w.name} · {w.id}</option>)}
      </select>
    </label>
    <label className="block text-sm font-medium">Один файл сотрудников АвтоДилера (.json)
      <input type="file" name="file" accept=".json,application/json" required className="mt-1 block w-full text-sm" />
    </label>
    <p className="text-sm text-slate-600">Сначала проверьте файл. Пустую категорию operational_role заполните в файле значением MANAGER или EXECUTOR. Повторная загрузка обновляет сотрудников по ID АвтоДилера; логины и настройки оплаты сохраняются.</p>
    <div className="flex gap-2">
      <button type="submit" name="mode" value="check" disabled={pending} className="rounded-md border border-slate-300 px-3 py-2 text-sm disabled:opacity-50">Проверить</button>
      <button type="submit" name="mode" value="save" disabled={pending} className="rounded-md bg-blue-600 px-3 py-2 text-sm text-white disabled:opacity-50">{pending ? "Обработка…" : "Загрузить"}</button>
    </div>
    {state?.error && <p role="alert" className="text-sm text-red-700">{state.error}</p>}
    {report && <div role="status" className="space-y-2 text-sm">
      <p>Источник: {report.sourceOrganization}. Записей: {report.total}. {report.saved ? "Загружено" : "Планируется"}: создать {report.created}, обновить {report.updated}.</p>
      {report.errors.length > 0 && <><p className="text-red-700">Ошибок: {report.errors.length}. Загрузка отменена целиком.</p>
        <ul className="list-disc pl-5 text-red-700">{report.errors.slice(0, 100).map((e, i) => <li key={i}>{e.row ? `Запись ${e.row}: ` : ""}{e.message}</li>)}</ul>
        {report.errors.length > 100 && <p>Остальные ошибки: {report.errors.length - 100}</p>}
      </>}
    </div>}
  </form>;
}
