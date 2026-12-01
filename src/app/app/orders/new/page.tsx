import { ActionForm, Submit } from "@/components/form";
import { Card, Field, Input, PageTitle, Select } from "@/components/ui";
import { requireSession } from "@/lib/auth";
import { listEmployees } from "@/lib/services/employees";
import { createOrderAction } from "../actions";
import { dicts } from "@/lib/services/dictionaries";
import { DictList } from "@/components/dict-list";
import { can } from "@/lib/permissions";
import { listWorkplaces } from "@/lib/services/appointments";
import { slotBooking } from "@/lib/services/order-booking";
import { NewOrderBookingRows } from "./booking-rows";
import { NewOrderCustomerFields } from "./customer-fields";
import { orderCustomer } from "./customer";

export default async function NewOrderPage({ searchParams }: { searchParams: Promise<{ clientId?: string; workplaceId?: string; date?: string; start?: string; end?: string; endDate?: string }> }) {
  const s = await requireSession();
  const lists = await dicts(s.companyId, ["REPAIR_KIND"]);
  const { clientId, workplaceId, date, start, end, endDate } = await searchParams;
  const canBook = !s.cloudReadOnly && can(s.perms, "schedule", "CREATE");
  const defaults = canBook ? slotBooking({ workplaceId, date, start, end, endDate }) : undefined;
  const [employees, workplaces, customer] = await Promise.all([
    listEmployees(s.companyId, "MANAGER"),
    canBook ? listWorkplaces(s.companyId) : [],
    clientId ? orderCustomer(s.companyId, clientId) : null,
  ]);
  return (
    <div className="flex flex-col gap-4">
      <PageTitle>Новый заказ-наряд</PageTitle>
      <ActionForm action={createOrderAction} className="flex flex-col gap-3">
        <NewOrderCustomerFields initial={customer} />
        {canBook && <Card title="Записи на ремонт">
          <NewOrderBookingRows workplaces={workplaces} defaults={defaults} />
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
        <div><Submit>Создать заказ-наряд</Submit></div>
      </ActionForm>
    </div>
  );
}
