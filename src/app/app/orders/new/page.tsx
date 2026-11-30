import Link from "next/link";
import { ActionForm, Submit } from "@/components/form";
import { Card, Field, Input, PageTitle, Select } from "@/components/ui";
import { requireSession } from "@/lib/auth";
import { vehicleTitle } from "@/lib/format";
import { getClient, listClients } from "@/lib/services/clients";
import { listEmployees } from "@/lib/services/employees";
import { createOrderAction } from "../actions";
import { dicts } from "@/lib/services/dictionaries";
import { DictList } from "@/components/dict-list";
import { LiveForm } from "@/components/busy";
import { can } from "@/lib/permissions";
import { listWorkplaces } from "@/lib/services/appointments";
import { latestVehicleMileages } from "@/lib/services/vehicle-mileage";
import { slotBooking } from "@/lib/services/order-booking";
import { OrderBookingFields } from "../order-booking-fields";
import { OrderVehicleFields } from "../order-vehicle-fields";

export default async function NewOrderPage({ searchParams }: { searchParams: Promise<{ clientId?: string; q?: string; workplaceId?: string; date?: string; start?: string; end?: string; endDate?: string }> }) {
  const s = await requireSession();
  const lists = await dicts(s.companyId, ["REPAIR_KIND"]);
  const { clientId, q, workplaceId, date, start, end, endDate } = await searchParams;
  const canBook = !s.cloudReadOnly && can(s.perms, "schedule", "CREATE");
  const defaults = canBook ? slotBooking({ workplaceId, date, start, end, endDate }) : undefined;
  const slot = new URLSearchParams();
  if (defaults) {
    for (const [key, value] of Object.entries({ workplaceId, date, start, end, endDate })) if (value) slot.set(key, value);
  }
  const client = clientId ? await getClient(s.companyId, clientId).catch(() => null) : null;

  if (!client) {
    const clients = await listClients(s.companyId, q);
    return (
      <div className="flex flex-col gap-4">
        <PageTitle>Новый заказ-наряд: выберите клиента</PageTitle>
        <Card>
          <LiveForm className="mb-3 flex flex-wrap gap-2">
            {[...slot].map(([key, value]) => <input key={key} type="hidden" name={key} value={value} />)}
            <Input name="q" defaultValue={q} placeholder="Имя, телефон, госномер или VIN" className="min-w-72" />
            <button className="rounded-md border border-slate-300 px-3 py-1.5 text-sm">Найти</button>
          </LiveForm>
          <ul className="flex flex-col divide-y text-sm">
            {clients.map((c) => (
              <li key={c.id} className="py-2">
                <Link href={`/app/orders/new?${new URLSearchParams([...slot, ["clientId", c.id]])}`} className="text-blue-600 hover:underline">
                  {c.name}
                </Link>
                <span className="text-slate-500"> {c.phone} {c.vehicles.map(vehicleTitle).join(", ")}</span>
              </li>
            ))}
          </ul>
          <p className="mt-3 text-sm text-slate-600">
            Нет в списке? <Link href="/app/clients" className="text-blue-600">Добавьте клиента</Link>
          </p>
        </Card>
      </div>
    );
  }

  const [employees, workplaces, odometers] = await Promise.all([
    listEmployees(s.companyId, "MANAGER"),
    canBook ? listWorkplaces(s.companyId) : [],
    latestVehicleMileages(s.companyId, client.vehicles.map((v) => v.id)),
  ]);
  return (
    <div className="flex flex-col gap-4">
      <PageTitle>Новый заказ-наряд</PageTitle>
      <ActionForm action={createOrderAction} className="flex flex-col gap-3">
        <input type="hidden" name="clientId" value={client.id} />
        <Card title="Клиент">
          <p className="text-sm font-medium">{client.name}</p>
          <p className="text-sm text-slate-600">{client.phone ?? "Телефон не указан"}</p>
        </Card>
        <Card title="Автомобиль">
          <OrderVehicleFields required initialId={client.vehicles[0]?.id}
            vehicles={client.vehicles.map(({ id, make, model, year, vin, plate }) => ({
              id, make, model, year, vin, plate, lastMileage: odometers[id]?.mileage,
            }))} />
          {client.vehicles.length === 0 &&
            <Link href={`/app/clients/${client.id}?tab=cars&car=new`} className="mt-2 inline-block text-sm text-blue-700 hover:underline">
              Добавить автомобиль в карточке клиента
            </Link>}
        </Card>
        {canBook && <Card title="Запись">
          <OrderBookingFields workplaces={workplaces} defaults={defaults} />
        </Card>}
        <Card title="Обращение">
          <div className="flex flex-wrap gap-3">
            <Field label="Ответственный">
              <Select name="managerId" defaultValue="">
                <option value="">Не указан</option>
                {employees.map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}
              </Select>
            </Field>
            <Field label="Причина обращения" className="min-w-48 flex-1">
              <Input name="reason" list="repair-kinds" />
              <DictList id="repair-kinds" items={lists.REPAIR_KIND} />
            </Field>
          </div>
        </Card>
        {client.vehicles.length > 0 && <div><Submit>Создать заказ-наряд</Submit></div>}
      </ActionForm>
    </div>
  );
}
