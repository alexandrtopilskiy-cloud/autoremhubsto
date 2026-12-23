import Link from "next/link";
import { notFound } from "next/navigation";
import { ActionForm, Submit } from "@/components/form";
import { Card, PageTitle } from "@/components/ui";
import { requireSession } from "@/lib/auth";
import { NotFoundError } from "@/lib/errors";
import { orderNo } from "@/lib/format";
import { formatRub } from "@/lib/money";
import { ARH_CLIENT } from "@/lib/services/arh-reservation-details";
import { APPOINTMENT_STAGES, getAppointment, getArhAppointmentView, listWorkplaces, arhHoldStage } from "@/lib/services/appointments";
import { listClients } from "@/lib/services/clients";
import { listEmployees } from "@/lib/services/employees";
import { getCompany } from "@/lib/services/settings";
import { dateLabel, localDate, localTime } from "@/lib/time";
import { prisma } from "@/lib/db";
import { createOrderFromAppointmentAction, saveArhProductionAction, setAppointmentStageAction, updateAppointmentAction } from "../actions";
import { ContactLinks } from "@/components/contact-links";
import { AppointmentFields } from "../appointment-fields";
import { dicts } from "@/lib/services/dictionaries";
import { can } from "@/lib/permissions";
import { OrderProgressBadge } from "../../orders/order-progress-badge";

export default async function AppointmentPage({ params }: { params: Promise<{ id: string }> }) {
  const s = await requireSession();
  const lists = await dicts(s.companyId, ["REPAIR_KIND"]);
  const { id } = await params;
  const a = await getAppointment(s.companyId, id).catch((e) => {
    if (e instanceof NotFoundError) notFound();
    throw e;
  });
  const arh = await getArhAppointmentView(s.companyId, id);
  if (arh) {
    const company = await getCompany(s.companyId);
    const tz = company.utcOffset;
    const details = arh.details;
    const production = arh.production;
    const editing = !!production && production.stage < 7 && process.env.STO_ARH_PRODUCTION_WRITES === "1" && !s.cloudReadOnly && can(s.perms, "schedule", "EDIT");
    const [employees, products] = production ? await Promise.all([
      listEmployees(s.companyId), editing && production.snapshot.parts.some(p => !p.fromManager) ? prisma.product.findMany({ where: { companyId: s.companyId }, select:{ id:true,name:true,article:true,brand:true,unit:true }, orderBy:{name:"asc"} }) : [],
    ]) : [[], []];
    return <div className="flex flex-col gap-4">
      <PageTitle>Запись {details?.requestNumber ?? "ARH"}</PageTitle>
      <Card>
        <p className="font-semibold">{arh.state === "HELD" ? arhHoldStage.label : arh.state === "CONFIRMED" ? (production?.stage === 7 || production?.stage === 10) ? "Выполнена" : production?.stage === 6 ? "Готова к выдаче" : production?.stage === 5 ? "В работе" : "Подтверждена" : "Резерв снят"}</p>
        <p className="mt-2 text-sm text-slate-600">Запись управляется АвтоРемХаб. Изменение времени, поста и статуса доступно только в ARH.</p>
        <dl className="grid gap-2 sm:grid-cols-2 mt-3">
          <dt>Клиент</dt><dd>{ARH_CLIENT}</dd>
          {arh.state === "HELD" && <><dt>Зарезервировал</dt><dd>{ARH_CLIENT}</dd></>}
          <dt>Автомобиль</dt><dd>{details ? [details.vehicle.make, details.vehicle.model, details.vehicle.plate, details.vehicle.vin].filter(Boolean).join(" · ") : "Данные ещё не переданы ARH"}</dd>
          <dt>Причина обращения</dt><dd>{details?.requestNumber ?? "Номер ещё не передан ARH"}</dd>
          <dt>Сумма к оплате СТО</dt><dd>{production ? formatRub(production.snapshot.amount) : details ? formatRub(details.amount) : "—"}</dd>
        </dl>
      </Card>
      <Card title="Работы">
        <div className="overflow-x-auto"><table className="w-full text-sm"><thead><tr>
          <th className="text-left">Работа</th><th>Норма, ч</th><th>Количество</th><th>Пост</th><th>Время</th>
        </tr></thead><tbody>{arh.operations.map(op => <tr key={op.operationId} className="border-t">
          <td>{op.work?.name ?? "Наименование ещё не передано"}</td><td>{op.work?.normHours ?? "—"}</td><td>{op.work?.quantity ?? "—"}</td>
          <td>{op.workplace.name}</td><td>{dateLabel(localDate(op.startAt, tz))} {localTime(op.startAt, tz)}–{localDate(op.endAt, tz) !== localDate(op.startAt, tz) && `${dateLabel(localDate(op.endAt, tz))} `}{localTime(op.endAt, tz)}</td>
        </tr>)}</tbody></table></div>
      </Card>

      {production && <Card title="Производственный учёт">
        {production.order && can(s.perms,"orders","VIEW") && <Link className="text-blue-600" href={`/app/orders/${production.order.id}`}>Открыть {orderNo(production.order.number, production.order.numberPrefix, s.documentFormat)}</Link>}
        <p className="text-sm my-2">{production.snapshot.partsFromManager ? "ЗЧ от УК" : "ЗЧ СТО"} · Статус и состав заявки поступают из ARH.</p>
        <ActionForm action={saveArhProductionAction.bind(null,id,production.revision,production.localRevision)} className="flex flex-col gap-3">
          <fieldset disabled={!editing} className="flex flex-col gap-3">
            <label className="text-sm">Ответственный менеджер <select name="managerId" className="border rounded p-1" defaultValue={production.localData.managerId ?? ""}>
              <option value="">Не назначен</option>{employees.filter(e=>e.kind==="MANAGER").map(e=><option key={e.id} value={e.id}>{e.name}</option>)}
            </select></label>
            <div className="overflow-x-auto"><table className="w-full text-sm"><thead><tr><th>Работа</th><th>Механик</th><th>Факт, мин</th></tr></thead><tbody>
              {production.snapshot.works.map(w => {
                const local = production.localData.works.find(a=>a.operationId===w.operationId);
                return <tr key={w.operationId} className="border-t"><td>{w.name} · {w.normHours} ч × {w.quantity}</td>
                  <td><select name={`executor:${w.operationId}`} className="border rounded p-1" defaultValue={local?.executorId ?? ""}>
                    <option value="">Не назначен</option>{employees.filter(e=>e.kind==="EXECUTOR").map(e=><option key={e.id} value={e.id}>{e.name}</option>)}
                  </select></td>
                  <td><input name={`minutes:${w.operationId}`} type="number" min={0} max={100000} step={1} className="border rounded p-1 w-24" defaultValue={local?.actualMinutes ?? ""}/></td>
                </tr>;
              })}
            </tbody></table></div>
            {production.snapshot.parts.length > 0 && <div className="overflow-x-auto"><table className="w-full text-sm"><thead><tr><th>Запчасть</th><th>Источник</th><th>Номенклатура СТО</th></tr></thead><tbody>
              {production.snapshot.parts.map(part => <tr key={part.lineId} className="border-t"><td>{part.name} · {part.article} · {part.quantity} {part.unit}</td><td>{part.fromManager ? "УК" : "СТО"}</td><td>
                {part.fromManager ? "Без списания" : editing ? <select name={`product:${part.lineId}`} className="border rounded p-1 max-w-xs" defaultValue={production.localData.parts.find(p=>p.lineId===part.lineId)?.productId ?? ""}>
                  <option value="">Не сопоставлена</option>{products.filter(p=>p.unit.toLowerCase().trim()===part.unit.toLowerCase().trim()).map(p=><option key={p.id} value={p.id}>{p.name} · {p.article} · {p.brand}</option>)}
                </select> : production.localData.parts.some(p=>p.lineId===part.lineId) ? "Сопоставлена" : "Не сопоставлена"}
              </td></tr>)}
            </tbody></table></div>}
          </fieldset>
          {editing && <Submit>Сохранить производственный учёт</Submit>}
        </ActionForm>
        {(production.stage === 5 || production.stage === 6) && <div className="text-sm mt-2">
          {!production.localData.managerId || production.snapshot.works.some(w => !production.localData.works.some(l => l.operationId === w.operationId && l.executorId && l.actualMinutes !== null)) ||
            production.snapshot.parts.some(p => !p.fromManager && !production.localData.parts.some(l => l.lineId === p.lineId)) ?
            <p className="text-amber-800">Производственный учёт не заполнен. Назначьте ответственного менеджера, механиков, фактическое время каждой работы и сопоставьте запчасти СТО.</p> :
            <p className="text-slate-600">Обязательные поля заполнены. ARH проверит данные при завершении ремонта и выдаче.</p>}
          <p className="text-slate-600">Заказ-наряд формируется только после подтверждения выдачи в ARH.</p>
        </div>}
      </Card>}
      <Link href={`/app/schedule?date=${localDate(a.startAt, tz)}`} className="text-sm text-blue-600">← К календарю</Link>
    </div>;
  }
  const [company, workplaces, clients, employees] = await Promise.all([
    getCompany(s.companyId),
    listWorkplaces(s.companyId, { all: true }),
    listClients(s.companyId),
    listEmployees(s.companyId),
  ]);
  const tz = company.utcOffset;
  const date = localDate(a.startAt, tz);
  const endDate = localDate(a.endAt, tz);
  const editable = can(s.perms, "schedule", "EDIT") && !s.cloudReadOnly && a.order?.status !== "POSTED";
  const clientChoices = a.client && !clients.some((client) => client.id === a.clientId) ? [a.client, ...clients] : clients;
  const who = a.client?.name ?? a.contactName;
  const phone = a.client?.phone ?? a.contactPhone;
  const reminder = `Здравствуйте${who ? `, ${who}` : ""}! Напоминаем о записи в ${company.name} ${dateLabel(date)} в ${localTime(a.startAt, tz)}.`;
  return (
    <div className="flex flex-col gap-4">
      <PageTitle tab={`Запись ${a.client?.name ?? dateLabel(date)}`}
        actions={
          a.order ? (
            <Link href={`/app/orders/${a.order.id}`} className="rounded-md border border-slate-300 bg-white px-3 py-2 text-sm hover:bg-slate-50">
              Открыть {orderNo(a.order.number, a.order.numberPrefix, s.documentFormat)}
            </Link>
          ) : a.stage !== "CANCELLED" ? (
            <ActionForm action={createOrderFromAppointmentAction.bind(null, a.id)}>
              <Submit>Создать заказ-наряд</Submit>
            </ActionForm>
          ) : null
        }
      >
        Запись на {dateLabel(date)}, {localTime(a.startAt, tz)}–{endDate !== date && `${dateLabel(endDate)} `}{localTime(a.endAt, tz)} · {a.workplace.name}
      </PageTitle>
      <div className="flex flex-wrap gap-1">
        {a.order && <OrderProgressBadge source={{ status: a.order.status, appointments: a.order.appointments }} renderedAt={Date.now()} />}
        {editable && APPOINTMENT_STAGES.filter((x) => !a.order || (a.stage === "CANCELLED" ? x.value === "NEW" : x.value === "CANCELLED")).map((x) => (
          <ActionForm key={x.value} action={setAppointmentStageAction.bind(null, a.id, x.value)}>
            <button className={`rounded-full border px-3 py-1 text-sm ${a.stage === x.value ? `${x.color} font-semibold ring-2 ring-offset-1` : "border-slate-300 bg-white"}`}>
              {a.order ? x.value === "CANCELLED" ? "Отменить запись" : "Восстановить запись" : x.label}
            </button>
          </ActionForm>
        ))}
      </div>
      {phone && (
        <p className="text-sm">
          {who} {phone}
          <ContactLinks phone={phone} text={reminder} />
        </p>
      )}
      <Card title="Запись">
        <ActionForm action={updateAppointmentAction.bind(null, a.id)} className="flex flex-wrap items-end gap-3">
          <fieldset disabled={!editable} className="flex flex-wrap items-end gap-3">
          <AppointmentFields linked={!!a.order}
            reasons={lists.REPAIR_KIND}
            workplaces={workplaces}
            clients={clientChoices}
            employees={employees}
            d={{
              workplaceId: a.workplaceId,
              date,
              endDate,
              start: localTime(a.startAt, tz),
              end: localTime(a.endAt, tz),
              clientId: a.clientId,
              vehicleId: a.vehicleId,
              contactName: a.contactName,
              contactPhone: a.contactPhone,
              reason: a.reason,
              amount: a.amount,
              masterId: a.masterId,
            }}
          />
          </fieldset>
          {editable && <Submit variant="ghost">Сохранить</Submit>}
        </ActionForm>
      </Card>
      <Link href={`/app/schedule?date=${date}`} className="text-sm text-blue-600">
        ← К календарю на {dateLabel(date)}
      </Link>
    </div>
  );
}
