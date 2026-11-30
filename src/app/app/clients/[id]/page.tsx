import Link from "next/link";
import { notFound } from "next/navigation";
import { ActionForm, Submit } from "@/components/form";
import { Badge, Card, PageTitle, td, th } from "@/components/ui";
import { requireSession } from "@/lib/auth";
import { NotFoundError } from "@/lib/errors";
import { formatDate, orderNo, vehicleTitle } from "@/lib/format";
import { MAX_BANK_ACCOUNTS, MAX_CONTACTS } from "@/lib/client-codes";
import { CLIENT_KINDS, getClient } from "@/lib/services/clients";
import { latestVehicleMileages } from "@/lib/services/vehicle-mileage";
import { OrderProgressBadge } from "../../orders/order-progress-badge";
import { listRecommendations } from "@/lib/services/recommendations";
import { formatRub } from "@/lib/money";
import {
  addBankAccountAction,
  addContactAction,
  addVehicleAction,
  archiveClientAction,
  deleteBankAccountAction,
  deleteContactAction,
  updateBankAccountAction,
  updateClientAction,
  updateContactAction,
  updateVehicleAction,
} from "../actions";
import { BankAccountFields, ClientEmailField, ClientPricingFields, ContactFields, VehicleFields } from "../client-fields";
import { ClientBankTab, ClientIdentityFields, ClientKindProvider } from "../client-identity-fields";
import { ClientStatistics, firstParam } from "./statistics";
import { ClientVehicleDialog, ClientVehicleList } from "./vehicle-list";
import { can } from "@/lib/permissions";
import { listCategories } from "@/lib/services/prices";
import { dicts } from "@/lib/services/dictionaries";
import { carModelsByMake } from "@/lib/services/car-catalog";

/** Вкладки карточки; выбранная хранится в адресе (?tab=), чтобы после сохранения форм оставаться на ней. */
const TABS = [
  { key: "main", label: "Основное" },
  { key: "bank", label: "Банковские счета" },
  { key: "cars", label: "Автомобили" },
  { key: "history", label: "История заказ-нарядов" },
  { key: "statistics", label: "Статистика по клиенту" },
] as const;
type Tab = (typeof TABS)[number]["key"];

const del = "rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-600 hover:border-red-300 hover:text-red-700";

export default async function ClientPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const s = await requireSession();
  const [{ id }, sp] = await Promise.all([params, searchParams]);
  const client = await getClient(s.companyId, id).catch((e) => {
    if (e instanceof NotFoundError) notFound();
    throw e;
  });
  const canEdit = can(s.perms, "clients", "EDIT") && !s.cloudReadOnly;
  const canViewOrders = can(s.perms, "orders", "VIEW");
  const tabs = TABS.filter((tab) => tab.key !== "statistics" || canViewOrders);
  const requestedTab = firstParam(sp.tab);
  const tab = requestedTab === "bank" && client.kind === "PERSON" ? "main" : tabs.find((x) => x.key === requestedTab)?.key ?? "main";
  const carId = firstParam(sp.car);
  const car = tab === "cars" ? client.vehicles.find((vehicle) => vehicle.id === carId) : undefined;
  const newCar = tab === "cars" && canEdit && carId === "new";
  const [lists, categories, carCatalog, recs, odometers] = await Promise.all([
    dicts(s.companyId, tab === "main" ? ["CLIENT_SOURCE"] : car || newCar ? ["COLOR"] : []),
    tab === "main" ? listCategories(s.companyId) : [],
    car || newCar ? carModelsByMake(s.companyId) : {},
    tab === "history" ? listRecommendations(s.companyId, { clientId: client.id, status: "OPEN" }) : [],
    latestVehicleMileages(s.companyId, tab === "cars" ? client.vehicles.map((vehicle) => vehicle.id) : []),
  ]);
  const counts: Partial<Record<Tab, number>> = {
    bank: client.bankAccounts.length,
    cars: client.vehicles.length,
    history: client.workOrders.length,
  };
  const href = (t: Tab) => `/app/clients/${client.id}?tab=${t}`;
  const mainForm = `client-main-${client.id}`;
  const latestReading = car ? odometers[car.id] : undefined;
  const kind = CLIENT_KINDS.find((k) => k.value === client.kind);

  return (
    <div className="flex flex-col gap-4">
      <PageTitle tab={client.name}
        actions={
          <div className="flex gap-2">
            <Link
              href={`/app/estimates/new?clientId=${client.id}`}
              className="rounded-md border border-slate-300 bg-white px-3 py-2 text-sm hover:bg-slate-50"
            >
              Калькуляция
            </Link>
            <Link
              href={`/app/orders/new?clientId=${client.id}`}
              className="rounded-md bg-blue-600 px-3 py-2 text-sm font-medium text-white hover:bg-blue-700"
            >
              Новый заказ-наряд
            </Link>
            <form action={archiveClientAction.bind(null, client.id, !client.archived)}>
              <button className="rounded-md border border-slate-300 bg-white px-3 py-2 text-sm">
                {client.archived ? "Вернуть из архива" : "В архив"}
              </button>
            </form>
          </div>
        }
      >
        {client.name}{" "}
        <span className="text-sm font-normal text-slate-500">
          {kind?.label}
          {client.code && ` · ID ${client.code}`}
        </span>{" "}
        {client.archived && <Badge>в архиве</Badge>}
      </PageTitle>

      <ClientKindProvider key={`${client.id}:${client.kind}`} initialKind={client.kind}>
        <nav className="flex flex-wrap gap-x-6 gap-y-1 border-b border-slate-200">
          {tabs.map((x) => {
            const className = `-mb-px flex items-center gap-1.5 border-b-2 py-2 text-[15px] ${x.key === tab ? "border-blue-500 font-medium text-blue-600" : "border-transparent text-slate-600 hover:text-blue-600"}`;
            const label = <>
              {x.label}
              {!!counts[x.key] && <span className="rounded-full bg-slate-100 px-1.5 text-xs font-medium text-slate-600">{counts[x.key]}</span>}
            </>;
            return x.key === "bank"
              ? <ClientBankTab key={x.key} savedKind={client.kind} href={href(x.key)} className={className}>{label}</ClientBankTab>
              : <Link key={x.key} href={href(x.key)} scroll={false} className={className}>{label}</Link>;
          })}
        </nav>

        {tab === "main" && (
          <>
            <Card>
              <fieldset disabled={!canEdit}>
                <ClientIdentityFields form={mainForm} c={{
                  kind: client.kind, name: client.name, personLastName: client.personLastName, personFirstName: client.personFirstName,
                  personMiddleName: client.personMiddleName, registeredName: client.registeredName, legalForm: client.legalForm,
                  inn: client.inn, kpp: client.kpp, ogrn: client.ogrn, legalAddress: client.legalAddress,
                  actualAddress: client.actualAddress, comment: client.comment,
                }} />
              </fieldset>
            </Card>
            <h2 className="font-semibold">Контакты</h2>
            {client.contacts.map((c, i) => (
              <Card key={c.id} title={`${i === 0 ? "Основной контакт" : `Контакт ${i + 1}`}${c.code ? ` · ID ${c.code}` : ""}`}>
                <ActionForm action={updateContactAction.bind(null, client.id, c.id)} className="flex flex-col gap-3">
                  <fieldset disabled={!canEdit}><ContactFields c={c} /></fieldset>
                  {canEdit && <div><Submit variant="ghost">Сохранить</Submit></div>}
                </ActionForm>
                {canEdit && <form action={deleteContactAction.bind(null, client.id, c.id)} className="mt-2">
                  <button className={del}>Удалить контакт</button>
                </form>}
              </Card>
            ))}
            {canEdit && (client.contacts.length < MAX_CONTACTS ? (
              <Card title="Новый контакт">
                <ActionForm action={addContactAction.bind(null, client.id)} reset className="flex flex-col gap-3">
                  <ContactFields c={{ phone: client.contacts.length === 0 ? client.phone : undefined }} />
                  <div>
                    <Submit>Добавить контакт</Submit>
                  </div>
                </ActionForm>
              </Card>
            ) : (
              <p className="text-sm text-slate-500">У клиента {MAX_CONTACTS} контактов, больше добавить нельзя.</p>
            ))}
            {!canEdit && client.contacts.length === 0 && client.phone && (
              <p className="text-sm">Телефон: {client.phone}</p>
            )}
            <Card>
              <ActionForm id={mainForm} action={updateClientAction.bind(null, client.id)} className="flex flex-col gap-3">
                <fieldset disabled={!canEdit} className="flex flex-col gap-3">
                  <ClientEmailField email={client.email} />
                  <ClientPricingFields c={client} categories={categories} sources={lists.CLIENT_SOURCE} />
                </fieldset>
                {canEdit && <div><Submit>Сохранить карточку</Submit></div>}
              </ActionForm>
            </Card>
          </>
        )}
      </ClientKindProvider>

      {tab === "bank" && (
        <div className="flex flex-col gap-3">
          {client.bankAccounts.map((b, i) => (
            <Card key={b.id} title={`Счёт ${i + 1}${b.code ? ` · ID ${b.code}` : ""}`}>
              <ActionForm action={updateBankAccountAction.bind(null, client.id, b.id)} className="flex flex-col gap-3">
                <fieldset disabled={!canEdit}><BankAccountFields b={b} /></fieldset>
                {canEdit && <div><Submit variant="ghost">Сохранить</Submit></div>}
              </ActionForm>
              {canEdit && <form action={deleteBankAccountAction.bind(null, client.id, b.id)} className="mt-2">
                <button className={del}>Удалить счёт</button>
              </form>}
            </Card>
          ))}
          {canEdit && (client.bankAccounts.length < MAX_BANK_ACCOUNTS ? (
            <Card title="Новый банковский счёт">
              <ActionForm action={addBankAccountAction.bind(null, client.id)} reset className="flex flex-col gap-3">
                <BankAccountFields />
                <div>
                  <Submit>Добавить счёт</Submit>
                </div>
              </ActionForm>
            </Card>
          ) : (
            <p className="text-sm text-slate-500">У клиента {MAX_BANK_ACCOUNTS} счёта, больше добавить нельзя.</p>
          ))}
          {!canEdit && client.bankAccounts.length === 0 && <p className="text-sm text-slate-500">Банковских счетов пока нет.</p>}
        </div>
      )}

      {tab === "cars" && (
        <>
          <ClientVehicleList key={client.id} vehicles={client.vehicles} href={href("cars")} initialId={car?.id} canEdit={canEdit} odometers={odometers} />
          {car && <ClientVehicleDialog key={car.id} title={vehicleTitle(car)} href={href("cars")}>
            <p className="rounded-md bg-slate-50 px-3 py-2 text-sm">
              Последний пробег: <b>{latestReading
                ? `${latestReading.mileage.toLocaleString("ru-RU")} км от ${formatDate(latestReading.acceptedAt)}`
                : "нет данных"}</b>
            </p>
            <ActionForm action={updateVehicleAction.bind(null, client.id, car.id)} className="space-y-3">
              <fieldset disabled={!canEdit}><VehicleFields v={car} colors={lists.COLOR} catalog={carCatalog} /></fieldset>
              {canEdit && <Submit>Сохранить автомобиль</Submit>}
            </ActionForm>
          </ClientVehicleDialog>}
          {newCar && <ClientVehicleDialog key="new" title="Новый автомобиль" href={href("cars")}>
            <ActionForm action={addVehicleAction.bind(null, client.id)} reset className="space-y-3">
              <VehicleFields colors={lists.COLOR} catalog={carCatalog} />
              <Submit>Добавить автомобиль</Submit>
            </ActionForm>
          </ClientVehicleDialog>}
        </>
      )}

      {tab === "statistics" && <ClientStatistics companyId={s.companyId} userId={s.userId} clientId={client.id}
        vehicles={client.vehicles} params={sp} />}

      {tab === "history" && (
        <>
          <Card title="История заказ-нарядов">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b">
                  <th className={th}>Номер</th>
                  <th className={th}>Дата</th>
                  <th className={th}>Автомобиль</th>
                  <th className={th}>Статус</th>
                </tr>
              </thead>
              <tbody>
                {client.workOrders.map((o) => (
                  <tr key={o.id} className="border-b last:border-0">
                    <td className={td}>
                      <Link className="text-blue-600 hover:underline" href={`/app/orders/${o.id}`}>
                        {orderNo(o.number, o.numberPrefix)}
                      </Link>
                    </td>
                    <td className={td}>{formatDate(o.acceptedAt)}</td>
                    <td className={td}>{o.vehicle ? vehicleTitle(o.vehicle) : ""}</td>
                    <td className={td}><OrderProgressBadge source={{ status: o.status, appointment: o.appointment }} renderedAt={Date.now()} /></td>
                  </tr>
                ))}
                {client.workOrders.length === 0 && (
                  <tr>
                    <td colSpan={4} className={`${td} text-slate-500`}>
                      Заказ-нарядов пока нет
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </Card>

          {recs.length > 0 && (
            <Card title={`Невыполненные рекомендации · ${recs.length}`}>
              <ul className="flex flex-col gap-1 text-sm">
                {recs.map((r) => (
                  <li key={r.id}>
                    {formatDate(r.createdAt)} · {r.vehicle ? `${vehicleTitle(r.vehicle)} · ` : ""}
                    <b>{r.name}</b>
                    {r.price > 0 && ` · ${formatRub(Math.round(Number(r.qty) * r.price))}`}
                    {r.order && (
                      <Link href={`/app/orders/${r.order.id}`} className="text-blue-600 hover:underline">
                        {" "}
                        · из {orderNo(r.order.number, r.order.numberPrefix)}
                      </Link>
                    )}
                  </li>
                ))}
              </ul>
            </Card>
          )}
        </>
      )}
    </div>
  );
}
