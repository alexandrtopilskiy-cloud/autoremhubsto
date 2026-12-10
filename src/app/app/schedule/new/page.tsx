import Link from "next/link";
import { ActionForm, Submit } from "@/components/form";
import { Card, PageTitle } from "@/components/ui";
import { requireSession } from "@/lib/auth";
import { listWorkplaces } from "@/lib/services/appointments";
import { listClients } from "@/lib/services/clients";
import { listEmployees } from "@/lib/services/employees";
import { getCompany } from "@/lib/services/settings";
import { addDays, isDateStr, isTimeStr, minutesToTime, todayLocal } from "@/lib/time";
import { createAppointmentAction } from "../actions";
import { AppointmentFields } from "../appointment-fields";
import { dicts } from "@/lib/services/dictionaries";
import { can } from "@/lib/permissions";
import { vehicleTitle } from "@/lib/format";
import { slotBooking } from "@/lib/services/order-booking";
import { ExistingOrderPicker } from "./existing-order-picker";
import { prisma } from "@/lib/db";

export default async function NewAppointmentPage({
  searchParams,
}: {
  searchParams: Promise<{ date?: string; workplaceId?: string; start?: string; end?: string; clientId?: string; endDate?: string; standalone?: string }>;
}) {
  const s = await requireSession();
  const input = await searchParams;
  const [company, workplaces] = await Promise.all([getCompany(s.companyId), listWorkplaces(s.companyId)]);
  const date = isDateStr(input.date) ? input.date : todayLocal(company.utcOffset);
  const endMinute = Math.min(company.dayStart + 60, company.dayEnd);
  const sp = input.standalone || slotBooking(input) || !workplaces.length ? input : {
    ...input, date, workplaceId: workplaces[0].id,
    start: minutesToTime(company.dayStart), end: minutesToTime(endMinute % 1440),
    endDate: endMinute === 1440 ? addDays(date, 1) : undefined,
  };
  const slot = input.standalone ? undefined : slotBooking(sp);
  if (slot) {
    const selectedPost = workplaces.find((post) => post.id === slot.workplaceId);
    const canBook = !s.cloudReadOnly && can(s.perms, "schedule", "CREATE") && !!selectedPost;
    const canChoose = canBook && can(s.perms, "orders", "EDIT");
    const clients = canChoose ? await prisma.client.findMany({
      where: { companyId: s.companyId, OR: [{ archived: false }, { workOrders: { some: { status: "DRAFT" } } }] },
      select: { id: true, name: true, phone: true, vehicles: { select: { id: true, make: true, model: true, year: true, plate: true, vin: true } } },
      orderBy: [{ name: "asc" }, { id: "asc" }],
    }) : [];
    const query = new URLSearchParams({ date: sp.date!, start: sp.start!, end: sp.end!, workplaceId: slot.workplaceId });
    if (sp.endDate) query.set("endDate", sp.endDate);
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
          <ExistingOrderPicker workplaces={workplaces} slot={slot} dayStart={company.dayStart} dayEnd={company.dayEnd} clients={clients.map((client) => ({
            id: client.id, label: [client.name, client.phone].filter(Boolean).join(" · "),
            vehicles: client.vehicles.map((vehicle) => ({ id: vehicle.id, label: [vehicleTitle(vehicle), vehicle.vin].filter(Boolean).join(" · ") })),
          }))} />
        </Card>}
        <div className="flex flex-wrap gap-3 text-sm text-blue-600">
          <Link href={`/app/schedule?date=${sp.date}`} className="hover:underline">К календарю</Link>
          {canBook && <Link href={`/app/schedule/new?${query}&standalone=1`} className="hover:underline">Запись без заказ-наряда</Link>}
        </div>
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
