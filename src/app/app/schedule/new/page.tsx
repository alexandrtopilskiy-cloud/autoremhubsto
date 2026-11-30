import Link from "next/link";
import { ActionForm, Submit } from "@/components/form";
import { Card, Field, Input, PageTitle, Select } from "@/components/ui";
import { requireSession } from "@/lib/auth";
import { listWorkplaces } from "@/lib/services/appointments";
import { listClients } from "@/lib/services/clients";
import { listEmployees } from "@/lib/services/employees";
import { getCompany } from "@/lib/services/settings";
import { isDateStr, isTimeStr, todayLocal } from "@/lib/time";
import { bookExistingOrderAction, createAppointmentAction } from "../actions";
import { AppointmentFields } from "../appointment-fields";
import { dicts } from "@/lib/services/dictionaries";
import { can } from "@/lib/permissions";
import { findBookableOrders } from "@/lib/services/lists";
import { orderNo, vehicleTitle } from "@/lib/format";
import { LiveForm } from "@/components/busy";
import { slotBooking } from "@/lib/services/order-booking";
import { OrderBookingFields } from "../../orders/order-booking-fields";

export default async function NewAppointmentPage({
  searchParams,
}: {
  searchParams: Promise<{ date?: string; workplaceId?: string; start?: string; end?: string; clientId?: string; q?: string }>;
}) {
  const s = await requireSession();
  const sp = await searchParams;
  const slot = slotBooking(sp);
  const [company, workplaces] = await Promise.all([getCompany(s.companyId), listWorkplaces(s.companyId)]);
  if (slot) {
    const selectedPost = workplaces.find((post) => post.id === slot.workplaceId);
    const canBook = !s.cloudReadOnly && can(s.perms, "schedule", "CREATE") && !!selectedPost;
    const canChoose = canBook && can(s.perms, "orders", "EDIT");
    const orders = canChoose ? await findBookableOrders(s.companyId, sp.q) : [];
    const query = new URLSearchParams({ date: sp.date!, start: sp.start!, end: sp.end!, workplaceId: slot.workplaceId });
    return (
      <div className="flex flex-col gap-4">
        <PageTitle>Запись на ремонт</PageTitle>
        <Card title={`${sp.date!.split("-").reverse().join(".")} · ${sp.start}–${sp.end} · ${selectedPost?.name ?? "Пост недоступен"}`}>
          {canBook && can(s.perms, "orders", "CREATE") && (
            <Link href={`/app/orders/new?${query}`} className="inline-block rounded-md bg-blue-600 px-3 py-2 text-sm font-medium text-white hover:bg-blue-700">
              Создать заказ-наряд
            </Link>
          )}
          {!canBook && <p className="text-sm text-slate-600">Запись на этот пост недоступна.</p>}
        </Card>
        {canChoose && <Card title="Выбрать существующий заказ-наряд">
          <LiveForm action="/app/schedule/new" className="mb-3 flex flex-wrap items-end gap-2">
            {[...query].map(([key, value]) => <input key={key} type="hidden" name={key} value={value} />)}
            <Field label="Поиск заказ-наряда" className="min-w-64 flex-1">
              <Input name="q" defaultValue={sp.q} placeholder="Номер, клиент, VIN или госномер" />
            </Field>
            <button className="rounded-md border border-slate-300 px-3 py-1.5 text-sm">Найти</button>
          </LiveForm>
          {orders.length ? <ActionForm action={bookExistingOrderAction} className="space-y-3">
            <Field label="Заказ-наряд">
              <Select name="orderId" required defaultValue="">
                <option value="">Выберите заказ-наряд</option>
                {orders.map((order) => <option key={order.id} value={order.id}>
                  {orderNo(order.number, order.numberPrefix)} · {order.client.name} · {order.vehicle && vehicleTitle(order.vehicle)}
                </option>)}
              </Select>
            </Field>
            <OrderBookingFields workplaces={workplaces} defaults={slot} />
            <Submit>Записать выбранный заказ-наряд</Submit>
          </ActionForm> : <p className="text-sm text-slate-500">Свободных заказ-нарядов с автомобилем по этому поиску нет.</p>}
        </Card>}
        <Link href={`/app/schedule?date=${sp.date}`} className="text-sm text-blue-600 hover:underline">К календарю</Link>
      </div>
    );
  }
  const [lists, clients, employees] = await Promise.all([
    dicts(s.companyId, ["REPAIR_KIND"]),
    listClients(s.companyId),
    listEmployees(s.companyId),
  ]);
  return (
    <div className="flex flex-col gap-4">
      <PageTitle>Новая запись</PageTitle>
      <Card>
        <ActionForm action={createAppointmentAction} className="flex flex-wrap items-end gap-3">
          <AppointmentFields
            reasons={lists.REPAIR_KIND}
            workplaces={workplaces}
            clients={clients}
            employees={employees}
            d={{
              date: isDateStr(sp.date) ? sp.date : todayLocal(company.utcOffset),
              workplaceId: sp.workplaceId,
              start: isTimeStr(sp.start) ? sp.start : undefined,
              end: isTimeStr(sp.end) ? sp.end : undefined,
              clientId: sp.clientId,
            }}
          />
          <Submit>Записать</Submit>
        </ActionForm>
        <p className="mt-3 text-xs text-slate-500">
          Выберите клиента из базы или впишите имя и телефон нового: карточка клиента создастся, когда по записи откроют заказ-наряд.
        </p>
      </Card>
    </div>
  );
}
