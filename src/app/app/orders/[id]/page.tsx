import { DocumentMessages, DocumentNotice } from "@/components/document-messages";
import Link from "next/link";
import type { ReactNode } from "react";
import { notFound } from "next/navigation";
import { ActionForm, Submit } from "@/components/form";
import { Card, Field, Input, PageTitle, Select, td, th } from "@/components/ui";
import { requireSession } from "@/lib/auth";
import { NotFoundError } from "@/lib/errors";
import { docNo, formatDate, formatQty, orderNo, vehicleTitle } from "@/lib/format";
import { formatRub, lineTotal } from "@/lib/money";
import { carModelsByMake } from "@/lib/services/car-catalog";
import { listGroups, listWorkGroups } from "@/lib/services/catalog";
import { listEmployees } from "@/lib/services/employees";
import { prisma } from "@/lib/db";
import { listCashboxes } from "@/lib/services/cash";
import { clientOrderStats, getOrder, orderSummary } from "@/lib/services/orders";
import { vehicleRecommendations } from "@/lib/services/recommendations";
import { RecommendationSections } from "@/app/app/recommendations/sections";
import { can } from "@/lib/permissions";
import { Attachments } from "@/components/attachments";
import { ContactLinks } from "@/components/contact-links";
import { dicts } from "@/lib/services/dictionaries";
import { FUEL_LEVELS, getInspection } from "@/lib/services/inspections";
import { InspectionEditor } from "./inspection-editor";
import { OrderLineTables, OrderPartsRequestForm } from "./order-line-tables";
import { orderPartsRequests, requestStatusLabel } from "@/lib/services/parts-requests";
import {
  addPaymentAction,
  diagnosticCloseWarning,
  addAlignmentReminderWork,
  saveInspectionAction,
  postAction,
  unpostAction,
  updateHeaderAction,
  removeOrderPartRequestLineAction,
} from "../actions";
import { DocToolbar } from "@/components/doc-toolbar";
import { listWorkplaces } from "@/lib/services/appointments";
import { getCompany } from "@/lib/services/settings";
import { localDate, localTime } from "@/lib/time";
import { latestVehicleMileages } from "@/lib/services/vehicle-mileage";
import { OrderVehicleFields } from "../order-vehicle-fields";
import { OrderBookingFields } from "../order-booking-fields";
import { OrderBookingRows } from "../order-booking-rows";
import { CloseCreatedOrderTab } from "../new/close-created-order-tab";
import { OrderCustomerVehicle, OrderReasonFields, OrderTabs, orderTab } from "../order-form-fields";
import { OrderProgressBadge } from "../order-progress-badge";
import { VehicleDocuments } from "./vehicle-documents";
import { isAlignmentOverdue } from "@/lib/services/alignment-reminder";
import { EquipmentPanel } from "./equipment-panel";
import { isLocalRuntime } from "@/lib/local-runtime";

const METHODS = { CASH: "Наличные", CARD: "Карта", BANK_TRANSFER: "Безнал", SBP: "СБП" } as const;

const money = (kop: number) => (kop / 100).toFixed(2).replace(".", ",");

function Tile({ label, children, note, tone }: { label: string; children: ReactNode; note?: ReactNode; tone?: "red" | "green" }) {
  return (
    <div className="rounded-md bg-slate-50 px-3 py-2.5">
      <div className="text-sm text-slate-500">{label}</div>
      <div className={`text-xl font-semibold tabular-nums ${tone === "red" ? "text-red-600" : tone === "green" ? "text-green-700" : ""}`}>{children}</div>
      {note && <div className="text-xs text-slate-500">{note}</div>}
    </div>
  );
}

export default async function OrderPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ tab?: string; created?: string }>;
}) {
  const s = await requireSession();
  const { id } = await params;
  const sp = await searchParams;
  const tab = orderTab(sp.tab);
  const o = await getOrder(s.companyId, id).catch((e) => {
    if (e instanceof NotFoundError) notFound();
    throw e;
  });
  const [managers, executors, cashboxes, summary, recommendations, stats] = await Promise.all([
    listEmployees(s.companyId, "MANAGER"),
    listEmployees(s.companyId, "EXECUTOR"),
    listCashboxes(s.companyId).then((b) => b.filter((x) => !x.hidden)),
    orderSummary(s.companyId, id),
    vehicleRecommendations(s.companyId, o.vehicleId),
    clientOrderStats(s.companyId, o.clientId),
  ]);
  const [inspection, lists] = await Promise.all([getInspection(s.companyId, id), dicts(s.companyId, ["DAMAGE_TYPE", "KIT_ITEM", "REPAIR_KIND"])]);
  const cashier = can(s.perms, "cash", "CREATE");
  const car = o.vehicle ? vehicleTitle(o.vehicle) : "автомобиль";
  const message = `Здравствуйте, ${o.client.name}! Пишем по заказ-наряду ${orderNo(o.number, o.numberPrefix, s.documentFormat)} (${car}). ${s.companyName}`;
  const posted = o.status === "POSTED";
  const now = Date.now();
  const linesEditable = !posted && !s.cloudReadOnly && can(s.perms, "orders", "EDIT");
  const canPost = !o.arhProduction && !s.cloudReadOnly && can(s.perms, "orders", "FULL");
  const bookingEditable = linesEditable && can(s.perms, "schedule", "EDIT");
  const bookingCreatable = linesEditable && can(s.perms, "schedule", "CREATE");
  const appointments = o.appointments.filter(({ stage }) => stage !== "CANCELLED");
  const canAddVehicle = tab === "info" && !o.vehicleId && linesEditable && can(s.perms, "clients", "EDIT");
  const [workplaces, odometers, company, carForm] = await Promise.all([
    tab === "info" && (bookingEditable || bookingCreatable) ? listWorkplaces(s.companyId) : [],
    latestVehicleMileages(s.companyId, tab === "info" ? o.client.vehicles.map((v) => v.id) : [], { orderId: o.id, acceptedAt: o.acceptedAt }),
    tab === "info" ? getCompany(s.companyId) : null,
    canAddVehicle ? Promise.all([carModelsByMake(s.companyId), dicts(s.companyId, ["COLOR"])]).then(([catalog, { COLOR }]) =>
      ({ clientId: o.clientId, catalog, colors: COLOR })) : undefined,
  ]);
  const offset = company?.utcOffset ?? 0;
  const timeInput = (instant: Date) => `${localDate(instant, offset)}T${localTime(instant, offset)}`;
  const canCreateLine = linesEditable && can(s.perms, "catalog", "CREATE");
  const canRequestPart = linesEditable && !o.arhProduction && can(s.perms, "catalog", "VIEW");
  const requests = tab === "lines" && !o.arhProduction && can(s.perms, "orders") ? await orderPartsRequests(s.companyId, id) : [];
  const productIds = o.items.flatMap((line) => line.productId ? [line.productId] : []);
  const [workGroups, productGroups, balances] = await Promise.all([
    tab === "lines" && canCreateLine ? listWorkGroups(s.companyId).then(({ groups }) => groups) : [],
    tab === "lines" && canCreateLine ? listGroups(s.companyId) : [],
    tab === "lines" && productIds.length ? prisma.stockMove.groupBy({
      by: ["productId"], where: { companyId: s.companyId, productId: { in: productIds } }, _sum: { qty: true },
    }) : [],
  ]);
  const stockByProduct = new Map(balances.map((balance) => [balance.productId, Number(balance._sum.qty ?? 0)]));
  const t = o.totals;
  const counts = { inspection: inspection.damages.length, lines: o.works.length + o.items.length, recommendations: recommendations?.lines.length };
  const equipment = isLocalRuntime() || !can(s.perms,"orders") ? null : await prisma.equipmentOrder.findFirst({where:{companyId:s.companyId,workOrderId:id},select:{status:true,device:{select:{enabled:true,agentLastSeenAt:true}},result:{select:{id:true}},commands:{orderBy:[{createdAt:"desc"},{id:"desc"}],take:1,select:{kind:true,status:true,errorCode:true}}}});
  const vehicleReports = tab === "documents" && !isLocalRuntime() && o.vehicleId && can(s.perms,"orders","VIEW") ? await prisma.vehicleDocument.findMany({where:{companyId:s.companyId,vehicleId:o.vehicleId},select:{id:true,performedAt:true,receivedAt:true,source:true,parseStatus:true,rawData:true},orderBy:{receivedAt:"desc"}}) : [];
  const equipmentEnabled = equipment ? equipment.device.enabled : !isLocalRuntime() && can(s.perms,"orders") && Boolean(await prisma.equipmentDevice.findFirst({where:{companyId:s.companyId,kind:"TECHNOVECTOR",enabled:true},select:{id:true}}));
  const lastAlignment = !isLocalRuntime() && !posted && o.vehicleId && can(s.perms,"orders","VIEW") ? await prisma.vehicleDocument.findFirst({where:{companyId:s.companyId,vehicleId:o.vehicleId,source:"TECHNOVECTOR",performedAt:{lte:new Date(now)},rawData:{path:["adjustmentConfirmed"],equals:true}},orderBy:{performedAt:"desc"},select:{performedAt:true}}):null;
  const alignmentOverdue = lastAlignment?.performedAt && isAlignmentOverdue(lastAlignment.performedAt,new Date(now));
  const alignmentSettings = alignmentOverdue && linesEditable ? await prisma.company.findUnique({
    where: { id: s.companyId }, select: { alignmentReminderWorkId: true },
  }) : null;
  const alignmentWork = alignmentSettings?.alignmentReminderWorkId ? await prisma.work.findFirst({
    where: { companyId: s.companyId, id: alignmentSettings.alignmentReminderWorkId },
    select: { id: true, name: true },
  }) : null;
  const lastVisit = stats.orders.find((x) => x.id !== o.id && x.vehicleId === o.vehicleId && x.acceptedAt <= o.acceptedAt);

  return (
    <DocumentMessages className="flex flex-col gap-4">
      {sp.created === "1" && <CloseCreatedOrderTab />}
      <PageTitle notice={<DocumentNotice />} tab={`${orderNo(o.number, o.numberPrefix, s.documentFormat)} ${o.client.name}`}
        actions={
          <DocToolbar exitHref="/app/orders" editable={linesEditable} post={canPost ? postAction.bind(null, o.id) : undefined}
            beforePost={canPost && !posted && !isLocalRuntime() ? diagnosticCloseWarning.bind(null,o.id) : undefined}
            postAndClose unpost={canPost && posted ? unpostAction.bind(null, o.id) : undefined} />
        }
      >
        {orderNo(o.number, o.numberPrefix, s.documentFormat)} от {formatDate(o.acceptedAt)}{" "}
        <OrderProgressBadge source={{ status: o.status, appointments: o.appointments }} renderedAt={now} />
      </PageTitle>


      {alignmentOverdue && lastAlignment?.performedAt && <div role="status" className="rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
        <strong>Рекомендуется проверка развала-схождения.</strong> Последняя подтверждённая регулировка: {formatDate(lastAlignment.performedAt)}. Прошло более шести месяцев. <Link className="underline" href={`/app/orders/${id}?tab=documents`}>История отчётов</Link>
        {linesEditable && (alignmentWork ? <ActionForm action={addAlignmentReminderWork.bind(null,id)} className="mt-2 flex flex-wrap items-center gap-2"><input type="hidden" name="refId" value={alignmentWork.id}/><span>{alignmentWork.name}</span><Submit>Добавить работу</Submit></ActionForm> : <p className="mt-2">Работа не настроена или удалена. Выберите услугу в настройках интеграций.</p>)}
      </div>}
      <OrderTabs orderId={o.id} tab={tab} counts={counts} hasDebt={t.due > 0} />

      <div className="flex flex-wrap items-center gap-x-6 gap-y-1 border-b border-dashed border-slate-200 pb-3 text-sm text-slate-500">
        <span>
          Клиент:{" "}
          <Link href={`/app/clients/${o.client.id}`} className="font-medium text-slate-800 hover:text-blue-600">
            {o.client.name}
          </Link>
        </span>
        {o.vehicle && (
          <span>
            Автомобиль: <b className="font-medium text-slate-800">{vehicleTitle(o.vehicle)}</b>
          </span>
        )}
        <span className="flex flex-wrap gap-x-4 tabular-nums md:ml-auto">
          <span>
            Итого <b className="text-slate-800">{formatRub(t.total)}</b>
          </span>
          <span>
            Оплачено <b className="text-slate-800">{formatRub(t.paid)}</b>
          </span>
          {t.due > 0 ? (
            <span className="text-red-600">
              К оплате <b>{formatRub(t.due)}</b>
            </span>
          ) : t.due < 0 ? (
            <span className="text-amber-700">
              Переплата <b>{formatRub(-t.due)}</b>
            </span>
          ) : (
            t.total > 0 && <span className="text-green-700">Оплачен полностью</span>
          )}
        </span>
      </div>

      {tab === "info" && company && (
        <ActionForm doc action={updateHeaderAction.bind(null, o.id)} className="flex flex-col gap-3">
          <input type="hidden" name="clientId" value={o.clientId} />
          <input type="hidden" name="organizationId" value={o.organizationId ?? ""} />
          <OrderCustomerVehicle customer={
            <dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1.5 text-sm">
              <dt className="text-slate-500">ФИО / наименование</dt>
              <dd className="min-w-0 wrap-break-word">
                <Link href={`/app/clients/${o.client.id}`} className="font-medium text-blue-600 hover:underline">
                  {o.client.name}
                </Link>
              </dd>
              <dt className="text-slate-500">Телефон</dt>
              <dd>
                {o.client.phone ?? "не указан"}
                <ContactLinks phone={o.client.phone} text={message} />
              </dd>
              {(o.client.discount > 0 || o.client.partsDiscount > 0) && (
                <>
                  <dt className="text-slate-500">Скидка</dt>
                  <dd>
                    {[o.client.discount > 0 && `работы ${o.client.discount}%`, o.client.partsDiscount > 0 && `товары ${o.client.partsDiscount}%`]
                      .filter(Boolean)
                      .join(", ")}
                  </dd>
                </>
              )}
              {o.client.source && (
                <>
                  <dt className="text-slate-500">Откуда узнал</dt>
                  <dd>{o.client.source}</dd>
                </>
              )}
            </dl>
          } vehicle={
            <OrderVehicleFields key={`${o.vehicleId}:${o.mileage}`} initialId={o.vehicleId} mileage={o.mileage} disabled={!linesEditable} locked={!!o.vehicleId} creation={carForm}
              vehicles={o.client.vehicles.map(({ id, make, model, year, vin, plate }) => ({
                id, make, model, year, vin, plate, lastMileage: odometers[id]?.mileage,
              }))} />
          } />
          <Card title="Записи на ремонт">
            <div className="space-y-4">
              {!appointments.length && !bookingCreatable && <p className="text-sm text-slate-500">Записей пока нет.</p>}
              {appointments.map((appointment, index) => {
                const defaults = { start: timeInput(appointment.startAt), end: timeInput(appointment.endAt), workplaceId: appointment.workplaceId };
                const posts = workplaces.some(({ id }) => id === appointment.workplaceId) ? workplaces : [...workplaces, appointment.workplace];
                return <section key={appointment.id} className="space-y-2 border-b border-slate-200 pb-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-sm font-medium">Запись {index + 1}</h3>
                    {can(s.perms, "schedule", "VIEW") &&
                      <Link href={`/app/schedule/${appointment.id}`} className="text-sm text-blue-700 hover:underline">Открыть в календаре</Link>}
                  </div>
                  <OrderBookingFields key={`${defaults.start}:${defaults.end}:${defaults.workplaceId}`}
                    workplaces={posts} dayStart={company.dayStart} dayEnd={company.dayEnd}
                    defaults={defaults} appointmentId={appointment.id} disabled={!bookingEditable} />
                </section>;
              })}
              {bookingCreatable && <OrderBookingRows key={appointments.map(({ id }) => id).join(":")}
                workplaces={workplaces} dayStart={company.dayStart} dayEnd={company.dayEnd} initialRow={!appointments.length} />}
            </div>
          </Card>
          <OrderReasonFields
            managers={o.manager && !managers.some(({ id }) => id === o.managerId) ? [o.manager, ...managers] : managers}
            managerId={o.managerId} reason={o.reason} comment={o.comment} reasons={lists.REPAIR_KIND} disabled={!linesEditable}
          />
        </ActionForm>
      )}

      {tab === "inspection" && (
        <>
          <Card
            title="Акт осмотра"
            actions={
              <Link href={`/app/orders/${o.id}/inspection`} target="_blank" className="text-sm text-blue-600 hover:underline">
                Печать акта
              </Link>
            }
          >
            <InspectionEditor orderId={o.id} damages={inspection.damages} types={lists.DAMAGE_TYPE} readOnly={posted} />
            <div className="mt-4 flex flex-col gap-3 border-t border-slate-200 pt-4">
                <ActionForm doc action={saveInspectionAction.bind(null, o.id)} className="flex flex-col gap-3">
                  <div className="flex flex-wrap items-end gap-4">
                    <Field label="Топливо">
                      <Select name="fuel" defaultValue={inspection.fuel ?? ""} disabled={posted}>
                        <option value="">Не указано</option>
                        {FUEL_LEVELS.map((f) => (
                          <option key={f} value={f}>
                            {f === 0 ? "Пустой бак" : f === 100 ? "Полный бак" : `${f / 25}/4 бака`}
                          </option>
                        ))}
                      </Select>
                    </Field>
                    <label className="flex items-center gap-1 pb-2 text-sm">
                      <input type="checkbox" name="dirty" defaultChecked={inspection.dirty} disabled={posted} /> Грязный автомобиль
                    </label>
                    <label className="flex items-center gap-1 pb-2 text-sm">
                      <input type="checkbox" name="dark" defaultChecked={inspection.dark} disabled={posted} /> Принят в тёмное время
                    </label>
                  </div>
                  <fieldset className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
                    <legend className="mb-1 text-slate-600">Комплектность</legend>
                    {[...lists.KIT_ITEM, ...inspection.items.filter((x) => !lists.KIT_ITEM.includes(x))].map((k) => (
                      <label key={k} className="flex items-center gap-1">
                        <input type="checkbox" name="items" value={k} defaultChecked={inspection.items.includes(k)} disabled={posted} /> {k}
                      </label>
                    ))}
                  </fieldset>
                  <Field label="Примечания">
                    <Input name="notes" defaultValue={inspection.notes ?? ""} disabled={posted} placeholder="Личные вещи в салоне, следы ремонта и т.п." />
                  </Field>
                  {!posted && (
                    <div>
                      <Submit variant="ghost">Сохранить акт</Submit>
                    </div>
                  )}
                </ActionForm>
                <p className="text-xs text-slate-500">Фото автомобиля прикрепите ниже в «Файлы и фото», они попадут в печатный акт.</p>
            </div>
          </Card>

          <Attachments companyId={s.companyId} kind="ORDER" docId={o.id} path={`/app/orders/${o.id}`} />
        </>
      )}

      {tab === "lines" && (
        <>
          {!!recommendations?.lines.length && (
            <div className="flex flex-wrap items-center gap-x-3 rounded-md border border-blue-200 bg-blue-50 px-3 py-2 text-sm text-blue-900">
              <span>По этому автомобилю есть рекомендации · {recommendations.lines.length}</span>
              <Link href={`/app/orders/${o.id}?tab=recommendations`} className="font-medium underline">Открыть рекомендации</Link>
            </div>
          )}
          {!o.arhProduction && (canRequestPart || requests.length > 0) && (
            <Card title="Требования на запчасти">
              {canRequestPart && <>
                <p className="mb-3 text-sm text-slate-600">Запрос резервирует запчасти; после выдачи они автоматически попадут в заказ-наряд. Не добавляйте их повторно в таблицу запчастей.</p>
                <OrderPartsRequestForm orderId={o.id} />
              </>}
              {requests.length > 0 && <div className="mt-3 overflow-x-auto">
                <table className="w-full text-sm">
                  <thead><tr className="border-b">
                    <th className={th}>Требование</th><th className={th}>Запчасть</th><th className={th}>Количество</th>
                    <th className={th}>Возвращено</th><th className={th}>Статус</th><th className={th} />
                  </tr></thead>
                  <tbody>{requests.flatMap(r => r.lines.map(l => (
                    <tr key={l.id} className="border-b last:border-0">
                      <td className={td}>{can(s.perms, "stock") ?
                        <Link className="text-blue-700 underline" href={`/app/stock/requests?status=ALL&preview=${r.id}`}>{docNo("ТР", r.number, null, s.documentFormat)}</Link> :
                        docNo("ТР", r.number, null, s.documentFormat)}</td>
                      <td className={td}>{l.product.name}{l.product.article && ` · ${l.product.article}`}</td>
                      <td className={td}>{formatQty(Number(l.qty))} {l.product.unit}</td>
                      <td className={td}>{formatQty(Number(l.returnedQty))}</td>
                      <td className={td}>{requestStatusLabel(r.status)}</td>
                      <td className={td}>{linesEditable && r.status === "NEW" && <ActionForm action={removeOrderPartRequestLineAction.bind(null, o.id, r.id, l.id)}>
                        <Submit variant="ghost">Убрать из требования</Submit>
                      </ActionForm>}</td>
                    </tr>
                  )))}</tbody>
                </table>
              </div>}
            </Card>
          )}
          <OrderLineTables equipment={(equipment || equipmentEnabled) && <EquipmentPanel id={id} status={equipment?.status ?? null} command={equipment?.commands[0] ?? null} editable={linesEditable} enabled={equipmentEnabled} hasReport={Boolean(equipment?.result)} lastSeen={equipment?.device.agentLastSeenAt?.toISOString() ?? null} />} key={o.id} orderId={o.id} editable={linesEditable} canCreate={canCreateLine}
            canPrice={s.perms.flags.prices} canDiscount={s.perms.flags.discounts}
            executors={executors.map(({ id, name }) => ({ id, name }))} managers={managers.map(({ id, name }) => ({ id, name }))} workGroups={workGroups.map(({ id, name }) => ({ id, name }))}
            productGroups={productGroups.map(({ id, name }) => ({ id, name }))}
            works={o.works.map((line) => {
              const { id, name, price, discount, discountSum, executor, manager, work } = line;
              const qty = Number(line.normHours);
              return { kind: "WORK", id, name, price, discount, discountSum, executor: executor && { id: executor.id, name: executor.name }, manager: manager && { id: manager.id, name: manager.name }, qty,
                unitNormHours: Number(line.unitNormHours ?? qty), multiplicity: Number(line.multiplicity ?? 1),
                facts: [
                  ["Группа работ", work?.group?.name],
                  ["Норма по справочнику", work?.normHours == null ? null : `${formatQty(Number(work.normHours))} ч.`],
                  ["Фиксированная цена по справочнику", work?.price ? formatRub(work.price) : null],
                  ["Процент исполнителя", (line.executorPercent ?? work?.executorPercent) == null ? null : `${line.executorPercent ?? work?.executorPercent}%`],
                  ["Нормочасы с учётом кратности", `${formatQty(qty)} ч.`],
                  ["Фактическое время", line.actualMinutes === null ? null : `${line.actualMinutes} мин`],
                  ["Стоимость со скидкой", formatRub(lineTotal({ qty, price, discount, discountSum }))],
                ],
              };
            })}
            items={o.items.map((line) => {
              const { id, name, article, price, discount, discountSum, note, manager, product } = line;
              const qty = Number(line.qty);
              const brand = line.brand ?? product?.brand ?? null;
              const unit = line.unit ?? product?.unit ?? "шт";
              const stock = product ? (stockByProduct.get(product.id) ?? 0) : null;
              return { kind: "ITEM", id, name, article, brand, unit, stock, note, qty, price, discount, discountSum, manager: manager && { id: manager.id, name: manager.name },
                facts: [
                  ["Артикул", article], ["Производитель", brand], ["Ед. изм.", unit],
                  ["Группа товаров", product?.group?.name], ["Штрихкод", product?.barcode],
                  ["Минимальный остаток", product?.minQty == null ? null : formatQty(Number(product.minQty))],
                  ["Склад", stock === null ? null : `Основной · остаток ${formatQty(stock)} ${unit}`],
                  ["Стоимость со скидкой", formatRub(lineTotal({ qty, price, discount, discountSum }))],
                  ...(s.perms.flags.costs && line.cost !== null ? [["Закупочная цена", formatRub(line.cost)] as [string, string]] : []),
                ],
              };
            })}
          />

        </>
      )}

      {tab === "documents" && <VehicleDocuments reports={vehicleReports.map(r=>({id:r.id,date:(r.performedAt??r.receivedAt).toISOString(),source:r.source,parseStatus:r.parseStatus,actualDate:!!r.performedAt,rawData:r.source === "TECHNOVECTOR" || r.source === "LAUNCH" ? r.rawData : undefined,adjustmentConfirmed:!!(r.rawData && typeof r.rawData === "object" && !Array.isArray(r.rawData) && r.rawData.adjustmentConfirmed === true),canConfirm:!s.cloudReadOnly && can(s.perms,"orders","EDIT") && r.parseStatus === "PARTIAL" && !!r.performedAt && r.performedAt <= new Date(now)})).sort((a,b)=>b.date.localeCompare(a.date))} hasVehicle={!!o.vehicleId} orderId={id} />}
      {tab === "recommendations" && (o.vehicle ? (
        <>
          <div className="flex flex-wrap items-center gap-3">
            <span className="font-medium">{vehicleTitle(o.vehicle)}</span>
            {recommendations && <Link href={`/app/recommendations/${recommendations.id}`} className="text-sm text-blue-700 hover:underline">Открыть документ автомобиля</Link>}
          </div>
          <RecommendationSections document={recommendations} orderId={o.id} editable={linesEditable}
            canPrice={s.perms.flags.prices} />
        </>
      ) : <Card><p className="text-sm text-slate-600">Выберите автомобиль в заказ-наряде, чтобы открыть его рекомендации.</p></Card>)}

      {tab === "payment" && (
        <>
          <Card title="Оплаты">
            {o.arhProduction && <p className="text-sm text-slate-600">Оплата по заявке АвтоРемХаб управляется ARH.</p>}
            <div className="mb-3 grid grid-cols-2 gap-2 text-sm sm:grid-cols-3">
              <div>
                Итого: <b>{formatRub(t.total)}</b>
              </div>
              <div>
                Оплачено: <b>{formatRub(t.paid)}</b>
              </div>
              <div className={t.due > 0 ? "text-red-600" : t.due < 0 ? "text-amber-700" : "text-green-700"}>
                {t.due > 0 ? "К оплате" : t.due < 0 ? "Переплата" : "Оплачен полностью"}
                {t.due !== 0 && <b>: {formatRub(Math.abs(t.due))}</b>}
              </div>
            </div>
            {o.payments.length > 0 && (
              <ul className="mb-3 flex flex-col gap-1 text-sm">
                {o.payments.map((p) => (
                  <li key={p.id}>
                    {formatDate(p.paidAt, true)} · {METHODS[p.method]}
                    {p.cashbox && ` (${p.cashbox.name})`} ·{" "}
                    <b className={p.amount < 0 ? "text-red-600" : ""}>{formatRub(p.amount)}</b>
                    {p.comment && <span className="text-slate-500"> · {p.comment}</span>}
                  </li>
                ))}
              </ul>
            )}
            {cashier && !o.arhProduction && (
            <ActionForm key={t.due} action={addPaymentAction.bind(null, o.id)} reset className="flex flex-wrap items-end gap-3">
              <Field label="Сумма, ₽">
                <Input name="amount" inputMode="decimal" defaultValue={t.due > 0 ? money(t.due) : ""} className="w-32" required />
              </Field>
              <Field label="Способ">
                <Select name="method" defaultValue="CARD">
                  {Object.entries(METHODS).map(([k, v]) => (
                    <option key={k} value={k}>
                      {v}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="Касса">
                <Select name="cashboxId" defaultValue="">
                  <option value="">Автоматически</option>
                  {cashboxes.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="Комментарий">
                <Input name="comment" />
              </Field>
              <label className="flex items-center gap-1 pb-2 text-sm">
                <input type="checkbox" name="refund" value="1" /> возврат
              </label>
              <Submit variant="ghost">Провести оплату</Submit>
            </ActionForm>
            )}
          </Card>

          {s.perms.flags.costs && (
            <Card title="Экономика наряда">
              <dl className="grid grid-cols-2 gap-x-6 gap-y-1 text-sm sm:grid-cols-3">
                <div>
                  <dt className="text-slate-500">Себестоимость товаров</dt>
                  <dd className="font-medium">{formatRub(summary.cost)}</dd>
                </div>
                <div>
                  <dt className="text-slate-500">Исполнителям</dt>
                  <dd className="font-medium">{formatRub(summary.executors)}</dd>
                </div>
                <div>
                  <dt className="text-slate-500">Менеджерам</dt>
                  <dd className="font-medium">{formatRub(summary.manager)}</dd>
                </div>
                <div>
                  <dt className="text-slate-500">Прибыль</dt>
                  <dd className={`font-semibold ${summary.profit < 0 ? "text-red-600" : "text-green-700"}`}>{formatRub(summary.profit)}</dd>
                </div>
                <div>
                  <dt className="text-slate-500">Запчасти к работам</dt>
                  <dd className="font-medium">{summary.itemsToWorks === null ? "—" : summary.itemsToWorks.toLocaleString("ru-RU")}</dd>
                </div>
              </dl>
              {summary.manualItems && (
                <p className="mt-2 text-xs text-slate-500">Товары, введённые вручную, а не из номенклатуры, посчитаны без себестоимости.</p>
              )}
            </Card>
          )}
        </>
      )}

      {tab === "client" && (
        <>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            <Tile label="Визитов" note={stats.first ? `первый ${formatDate(stats.first)}` : undefined}>
              {stats.visits}
            </Tile>
            <Tile label="Потратил всего" note={stats.visits > 0 && `средний чек ${formatRub(stats.average)}`}>
              {formatRub(stats.total)}
            </Tile>
            <Tile label="Долг по всем нарядам" tone={stats.due > 0 ? "red" : undefined}>
              {stats.due > 0 ? formatRub(stats.due) : "нет"}
            </Tile>
            <Tile label="Прошлый визит" note={lastVisit?.mileage != null ? `пробег ${lastVisit.mileage.toLocaleString("ru-RU")} км` : undefined}>
              {lastVisit ? formatDate(lastVisit.acceptedAt) : "—"}
            </Tile>
          </div>

          <Card
            title="История обращений"
            actions={
              <Link href={`/app/clients/${o.client.id}`} className="text-sm text-blue-600 hover:underline">
                Карточка клиента
              </Link>
            }
          >
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b">
                    <th className={th}>Номер</th>
                    <th className={th}>Дата</th>
                    <th className={th}>Автомобиль</th>
                    <th className={th}>Причина</th>
                    <th className={th}>Статус</th>
                    <th className={`${th} text-right`}>Сумма</th>
                    <th className={`${th} text-right`}>Долг</th>
                  </tr>
                </thead>
                <tbody>
                  {stats.orders.map((x) => (
                    <tr key={x.id} className={`border-b last:border-0 ${x.id === o.id ? "bg-blue-50" : ""}`}>
                      <td className={td}>
                        <Link href={`/app/orders/${x.id}?tab=client`} className="text-blue-600 hover:underline">
                          {orderNo(x.number, x.numberPrefix, s.documentFormat)}
                        </Link>
                      </td>
                      <td className={td}>{formatDate(x.acceptedAt)}</td>
                      <td className={td}>{x.vehicle ? vehicleTitle(x.vehicle) : ""}</td>
                      <td className={td}>{x.reason}</td>
                      <td className={td}>
                        <OrderProgressBadge source={{ status: x.status, appointments: x.appointments }} renderedAt={now} />
                      </td>
                      <td className={`${td} text-right whitespace-nowrap`}>{formatRub(x.totals.total)}</td>
                      <td className={`${td} text-right whitespace-nowrap ${x.totals.due > 0 ? "text-red-600" : ""}`}>
                        {x.totals.due > 0 ? formatRub(x.totals.due) : ""}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>

        </>
      )}
    </DocumentMessages>
  );
}
