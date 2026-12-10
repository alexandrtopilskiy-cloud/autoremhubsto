import { DocumentMessages, DocumentNotice } from "@/components/document-messages";
import { notFound } from "next/navigation";
import { ActionForm } from "@/components/form";
import { Card, PageTitle } from "@/components/ui";
import { DocToolbar } from "@/components/doc-toolbar";
import { requireSession } from "@/lib/auth";
import { carModelsByMake } from "@/lib/services/car-catalog";
import { listEmployees } from "@/lib/services/employees";
import { createOrderAction } from "../actions";
import { dicts } from "@/lib/services/dictionaries";
import { can } from "@/lib/permissions";
import { OFFLINE_READ_ONLY_MESSAGE } from "@/lib/errors";
import { listWorkplaces } from "@/lib/services/appointments";
import { slotBooking } from "@/lib/services/order-booking";
import { OrderBookingRows } from "../order-booking-rows";
import { getCompany } from "@/lib/services/settings";
import { NewOrderCustomerFields } from "./customer-fields";
import { orderCustomer } from "./customer";
import { OrderReasonFields, OrderTabs } from "../order-form-fields";

export default async function NewOrderPage({ searchParams }: { searchParams: Promise<{ clientId?: string; workplaceId?: string; date?: string; start?: string; end?: string; endDate?: string }> }) {
  const s = await requireSession();
  if (s.cloudReadOnly) return <Card><p role="status">{OFFLINE_READ_ONLY_MESSAGE}</p></Card>;
  if (!can(s.perms, "orders", "CREATE")) notFound();
  const { clientId, workplaceId, date, start, end, endDate } = await searchParams;
  const canBook = can(s.perms, "schedule", "CREATE");
  const defaults = canBook ? slotBooking({ workplaceId, date, start, end, endDate }) : undefined;
  const canAddVehicle = can(s.perms, "clients", "EDIT");
  const [employees, workplaces, customer, lists, company, catalog] = await Promise.all([
    listEmployees(s.companyId, "MANAGER"),
    canBook ? listWorkplaces(s.companyId) : [],
    clientId ? orderCustomer(s.companyId, clientId) : null,
    dicts(s.companyId, canAddVehicle ? ["REPAIR_KIND", "COLOR"] : ["REPAIR_KIND"]),
    canBook ? getCompany(s.companyId) : null,
    canAddVehicle ? carModelsByMake(s.companyId) : undefined,
  ]);
  return (
    <DocumentMessages>
      <ActionForm doc action={createOrderAction} className="flex flex-col gap-4">
        <PageTitle notice={<DocumentNotice />} tab="Новый заказ-наряд" actions={<DocToolbar exitHref="/app/orders" editable create />}>
          Новый заказ-наряд
        </PageTitle>
        <OrderTabs tab="info" />
        <p className="text-sm text-slate-600">Выберите клиента и автомобиль, затем сохраните заказ-наряд, чтобы открыть остальные вкладки.</p>
        <NewOrderCustomerFields initial={customer} carForm={catalog ? { catalog, colors: lists.COLOR } : undefined} />
        {company && <Card title="Записи на ремонт">
          <OrderBookingRows workplaces={workplaces} defaults={defaults} dayStart={company.dayStart} dayEnd={company.dayEnd} initialRow />
        </Card>}
        <OrderReasonFields managers={employees} reasons={lists.REPAIR_KIND} />
      </ActionForm>
    </DocumentMessages>
  );
}
