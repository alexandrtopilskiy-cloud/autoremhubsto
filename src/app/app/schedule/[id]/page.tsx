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
import { createOrderFromAppointmentAction, setAppointmentStageAction, updateAppointmentAction } from "../actions";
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
    return <div className="flex flex-col gap-4">
      <PageTitle>Запись {details?.requestNumber ?? "ARH"}</PageTitle>
      <Card>
        <p className="font-semibold">{arh.state === "HELD" ? arhHoldStage.label : arh.state === "CONFIRMED" ? "Подтверждена" : "Резерв снят"}</p>
        <p className="mt-2 text-sm text-slate-600">Запись управляется АвтоРемХаб. Изменение времени, поста и статуса доступно только в ARH.</p>
        <dl className="grid gap-2 sm:grid-cols-2 mt-3">
          <dt>Клиент</dt><dd>{ARH_CLIENT}</dd>
          <dt>Автомобиль</dt><dd>{details ? [details.vehicle.make, details.vehicle.model, details.vehicle.plate, details.vehicle.vin].filter(Boolean).join(" · ") : "Данные ещё не переданы ARH"}</dd>
          <dt>Причина обращения</dt><dd>{details?.requestNumber ?? "Номер ещё не передан ARH"}</dd>
          <dt>Сумма к оплате СТО</dt><dd>{details ? formatRub(details.amount) : "—"}</dd>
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
