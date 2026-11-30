import Link from "next/link";
import { notFound } from "next/navigation";
import { Badge, Card, Field, Input, PageTitle, Select, td, th } from "@/components/ui";
import { requireSession } from "@/lib/auth";
import { PreviewHint, PreviewRow, PreviewTitle } from "@/components/list-view";
import { ListRow, PreviewPane } from "@/components/preview-pane";
import { previewHref, previewId } from "@/lib/list-query";
import { vehicleTitle } from "@/lib/format";
import { can } from "@/lib/permissions";
import { listRecommendationDocuments } from "@/lib/services/recommendations";
import { listEmployees } from "@/lib/services/employees";
import { getCompany } from "@/lib/services/settings";
import { localDate } from "@/lib/time";
import { LiveForm } from "@/components/busy";

const PATH = "/app/recommendations";
type Filters = { q?: string; from?: string; to?: string; managerId?: string; state?: string; preview?: string };

export default async function RecommendationsPage({ searchParams }: { searchParams: Promise<Filters> }) {
  const session = await requireSession();
  if (!can(session.perms, "orders", "VIEW")) notFound();
  const sp = await searchParams;
  const [{ utcOffset }, managers] = await Promise.all([
    getCompany(session.companyId),
    listEmployees(session.companyId, "MANAGER"),
  ]);
  const state = sp.state === "all" || sp.state === "empty" ? sp.state : "present";
  const list = await listRecommendationDocuments(session.companyId, { ...sp, state, offset: utcOffset });
  const managerOptions = new Map(managers.map(({ id, name }) => [id, name]));
  for (const { manager } of list) if (manager) managerOptions.set(manager.id, manager.name);
  const selected = previewId(sp);
  const document = list.find((row) => row.id === selected);
  const forDisplay = (date: Date) => localDate(date, utcOffset).split("-").reverse().join(".");
  const workCount = document?.lines.filter((line) => line.kind === "WORK").length ?? 0;

  return (
    <div className="flex flex-col gap-4">
      <PageTitle>Рекомендации</PageTitle>
      <PreviewPane
        selected={selected}
        panel={document ? (
          <>
            <PreviewTitle title={vehicleTitle(document.vehicle)} sub="Состояние документа" href={`${PATH}/${document.id}`} open="Открыть рекомендации" />
            <PreviewRow label="Клиент">{document.vehicle.client.name}</PreviewRow>
            <PreviewRow label="VIN">{document.vehicle.vin}</PreviewRow>
            <PreviewRow label="Обновлено">{forDisplay(document.updatedAt)}</PreviewRow>
            <PreviewRow label="Менеджер">{document.manager?.name ?? "Не указан"}</PreviewRow>
            <PreviewRow label="Работы">{workCount}</PreviewRow>
            <PreviewRow label="Запчасти">{document.lines.length - workCount}</PreviewRow>
            <PreviewRow label="Состояние">{document.lines.length > 0 ? "Есть позиции" : "Пусто"}</PreviewRow>
          </>
        ) : <PreviewHint what="автомобиль" open="документ рекомендаций по автомобилю" />}
        list={
          <Card>
            <LiveForm className="mb-4 flex flex-wrap items-end gap-2">
              <Field label="Обновлено с"><Input type="date" name="from" defaultValue={sp.from} /></Field>
              <Field label="Обновлено по"><Input type="date" name="to" defaultValue={sp.to} /></Field>
              <Field label="Поиск" className="min-w-52 flex-1"><Input name="q" defaultValue={sp.q} placeholder="Автомобиль, VIN, клиент или позиция" /></Field>
              <Field label="Менеджер">
                <Select name="managerId" defaultValue={sp.managerId ?? ""}>
                  <option value="">Все</option>
                  <option value="none">Не указан</option>
                  {[...managerOptions].map(([id, name]) => <option key={id} value={id}>{name}</option>)}
                </Select>
              </Field>
              <Field label="Состояние">
                <Select name="state" defaultValue={state}>
                  <option value="all">Все</option><option value="present">Есть позиции</option><option value="empty">Пусто</option>
                </Select>
              </Field>
              <button className="rounded-md bg-blue-600 px-3 py-1.5 text-sm font-medium text-white">Найти</button>
              <Link href={PATH} className="px-1 py-1.5 text-sm text-blue-700 hover:underline">Сбросить</Link>
              <Link href={`${PATH}/print`} target="_blank" className="px-1 py-1.5 text-sm text-blue-700 hover:underline">Печать открытых</Link>
            </LiveForm>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead><tr className="border-b">
                  <th className={th}>Автомобиль</th><th className={th}>Клиент</th><th className={th}>Обновлено</th><th className={th}>Менеджер</th>
                  <th className={th}>Позиций</th><th className={th}>Состояние</th>
                </tr></thead>
                <tbody>
                  {list.map((row) => (
                    <ListRow key={row.id} previewHref={previewHref(PATH, sp, row.id)} openHref={`${PATH}/${row.id}`} selected={selected === row.id}>
                      <td className={`${td} text-blue-700`}>{vehicleTitle(row.vehicle)}</td>
                      <td className={td}>{row.vehicle.client.name}</td>
                      <td className={td}>{forDisplay(row.updatedAt)}</td>
                      <td className={td}>{row.manager?.name ?? "—"}</td>
                      <td className={td}>{row.lines.length}</td>
                      <td className={td}><Badge tone={row.lines.length ? "blue" : "slate"}>{row.lines.length ? "Есть позиции" : "Пусто"}</Badge></td>
                    </ListRow>
                  ))}
                  {!list.length && <tr><td colSpan={6} className={`${td} text-slate-500`}>Ничего не найдено</td></tr>}
                </tbody>
              </table>
            </div>
          </Card>
        }
      />
    </div>
  );
}
