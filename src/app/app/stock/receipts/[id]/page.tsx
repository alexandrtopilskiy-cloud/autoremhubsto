import Link from "next/link";
import { listCashboxes } from "@/lib/services/cash";
import { DocumentMessages, DocumentNotice } from "@/components/document-messages";
import { Attachments } from "@/components/attachments";
import { notFound } from "next/navigation";
import { ActionForm, Submit } from "@/components/form";
import { Allowed } from "@/components/manager-only";
import { Badge, Card, Field, Input, PageTitle, Select, td, th } from "@/components/ui";
import { requireSession } from "@/lib/auth";
import { NotFoundError } from "@/lib/errors";
import { formatDate, formatQty, receiptNo } from "@/lib/format";
import { formatRub } from "@/lib/money";
import { listProducts } from "@/lib/services/catalog";
import { getReceipt, listSuppliers, receiptLineSum } from "@/lib/services/stock";
import {
  addReceiptLineAction,
  addReceiptPaymentAction,
  postReceiptAction,
  removeReceiptLineAction,
  unpostReceiptAction,
  updateReceiptAction,
} from "../../actions";
import { ProductSelect } from "../../product-select";
import { TrashButton } from "@/components/trash-button";
import { DocToolbar } from "@/components/doc-toolbar";
import { trashDocAction } from "@/app/app/trash-actions";
import { can } from "@/lib/permissions";

export default async function ReceiptPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ tab?: string }> }) {
  const s = await requireSession();
  const { id } = await params;
  const paymentTab = (await searchParams).tab === "payment";
  const r = await getReceipt(s.companyId, id).catch((e) => {
    if (e instanceof NotFoundError) notFound();
    throw e;
  });
  const canPay = !s.cloudReadOnly && can(s.perms, "cash", "CREATE");
  const [suppliers, products, cashboxes] = await Promise.all([
    paymentTab ? [] : listSuppliers(s.companyId),
    paymentTab ? [] : listProducts(s.companyId),
    paymentTab && canPay ? listCashboxes(s.companyId).then((boxes) => boxes.filter((box) => !box.hidden)) : [],
  ]);
  const path = `/app/stock/receipts/${r.id}`;
  const posted = r.status === "POSTED";
  const editable = !posted && !s.cloudReadOnly && can(s.perms, "stock", "EDIT");
  const canPost = !s.cloudReadOnly && can(s.perms, "stock", "FULL");
  return (
    <DocumentMessages className="flex flex-col gap-4">
      <Allowed perms={s.perms} section="stock" flag="costs">
        <PageTitle notice={<DocumentNotice />} tab={`${receiptNo(r.number, r.numberPrefix, s.documentFormat)}`}
          actions={
            <DocToolbar
              exitHref="/app/stock/receipts"
              editable={editable}
              post={canPost ? postReceiptAction.bind(null, r.id) : undefined}
              postLabel="Провести: оприходовать товар"
              unpost={posted && canPost ? unpostReceiptAction.bind(null, r.id) : undefined}
              trash={!posted && canPost && <TrashButton icon action={trashDocAction.bind(null, "RECEIPT", r.id, "/app/stock/receipts")} />}
            />
          }
        >
          Приход {receiptNo(r.number, r.numberPrefix, s.documentFormat)} от {formatDate(r.date)}{" "}
          <Badge tone={posted ? "green" : "amber"}>{posted ? "Проведён" : "Черновик"}</Badge>
        </PageTitle>
        <nav aria-label="Разделы прихода товара" className="flex gap-4 border-b border-slate-200 text-sm">
          <Link href={path} aria-current={!paymentTab ? "page" : undefined}
            className={`border-b-2 px-2 py-2 ${!paymentTab ? "border-slate-700 font-medium" : "border-transparent"}`}>Товары</Link>
          <Link href={`${path}?tab=payment`} aria-current={paymentTab ? "page" : undefined}
            className={`border-b-2 px-2 py-2 ${paymentTab ? "border-slate-700 font-medium" : "border-transparent"}`}>Оплата</Link>
        </nav>
        {!paymentTab && <>

        <Card>
          <ActionForm doc action={updateReceiptAction.bind(null, r.id)} className="flex flex-wrap items-end gap-3">
            <Field label="Поставщик">
              <Select name="supplierId" defaultValue={r.supplierId ?? ""} disabled={!editable}>
                <option value="">Не указан</option>
                {suppliers.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Документ поставщика">
              <Input name="supplierDoc" defaultValue={r.supplierDoc ?? ""} disabled={!editable} />
            </Field>
            <Field label="Комментарий" className="min-w-64 flex-1">
              <Input name="comment" defaultValue={r.comment ?? ""} disabled={!editable} />
            </Field>
          </ActionForm>
        </Card>
        <Card title={`Товары · ${formatRub(r.total)}`}>
          <table className="mb-3 w-full text-sm">
            <thead>
              <tr className="border-b">
                <th className={th}>Наименование</th>
                <th className={th}>Артикул</th>
                <th className={`${th} text-right`}>Кол-во</th>
                <th className={`${th} text-right`}>Закупочная цена</th>
                <th className={`${th} text-right`}>Сумма</th>
                <th className={th} />
              </tr>
            </thead>
            <tbody>
              {r.lines.map((l) => (
                <tr key={l.id} className="border-b last:border-0">
                  <td className={td}>{l.product.name}</td>
                  <td className={td}>{l.product.article}</td>
                  <td className={`${td} text-right`}>
                    {formatQty(Number(l.qty))} {l.product.unit}
                  </td>
                  <td className={`${td} text-right whitespace-nowrap`}>{formatRub(l.cost)}</td>
                  <td className={`${td} text-right whitespace-nowrap`}>{formatRub(receiptLineSum(l))}</td>
                  <td className={`${td} text-right`}>
                    {editable && (
                      <ActionForm action={removeReceiptLineAction.bind(null, r.id, l.id)}>
                        <button className="text-red-600 hover:underline" title="Удалить">
                          ✕
                        </button>
                      </ActionForm>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {editable && (
            <ActionForm action={addReceiptLineAction.bind(null, r.id)} reset className="flex flex-wrap items-end gap-3">
              <Field label="Товар" className="min-w-64 flex-1">
                <ProductSelect products={products} />
              </Field>
              <Field label="Кол-во">
                <Input name="qty" defaultValue="1" inputMode="decimal" className="w-24" />
              </Field>
              <Field label="Закупочная цена, ₽">
                <Input name="cost" inputMode="decimal" className="w-32" required />
              </Field>
              <Submit variant="ghost">Добавить</Submit>
            </ActionForm>
          )}
        </Card>
        </>}
        {paymentTab && (
          <Card title="Оплаты поставщику">
            <dl className="mb-3 flex flex-wrap gap-4 text-sm">
              <div><dt>Сумма прихода</dt><dd className="font-medium">{formatRub(r.total)}</dd></div>
              <div><dt>Оплачено</dt><dd className="font-medium">{formatRub(r.paid)}</dd></div>
              <div><dt>{r.due < 0 ? "Переплата" : "К оплате"}</dt><dd className="font-medium">{formatRub(Math.abs(r.due))}</dd></div>
            </dl>
            {r.payments.length === 0 && <p className="mb-3 text-sm text-slate-600">Оплат пока нет.</p>}
            {r.payments.length > 0 && (
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b">
                  <th className={th}>Дата</th>
                  <th className={th}>Касса / счёт</th>
                  <th className={th}>Комментарий</th>
                  <th className={`${th} text-right`}>Сумма</th>
                </tr>
              </thead>
              <tbody>
                {r.payments.map((p) => (
                  <tr key={p.id} className="border-b last:border-0">
                    <td className={td}>{formatDate(p.date)}</td>
                    <td className={td}>{p.cashbox.name}</td>
                    <td className={td}>{p.comment}</td>
                    <td className={`${td} text-right whitespace-nowrap`}>{formatRub(-p.amount)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            )}
            {canPay && r.supplierId && cashboxes.length > 0 && <ActionForm
              action={addReceiptPaymentAction.bind(null, r.id)} reset successMessage="Оплата добавлена"
              className="mt-4 flex flex-wrap items-end gap-3">
              <Field label="Сумма, ₽">
                <Input name="amount" inputMode="decimal" required defaultValue={r.due > 0 ? (r.due / 100).toFixed(2) : ""} />
              </Field>
              <Field label="Касса / счёт">
                <Select name="cashboxId" required defaultValue={cashboxes.length === 1 ? cashboxes[0].id : ""}>
                  <option value="">Выберите</option>
                  {cashboxes.map((box) => <option key={box.id} value={box.id}>{box.name}</option>)}
                </Select>
              </Field>
              <Field label="Комментарий"><Input name="comment" /></Field>
              <Submit>Добавить оплату</Submit>
            </ActionForm>}
            {canPay && !r.supplierId && <p className="text-sm text-slate-600">Укажите поставщика на вкладке «Товары», чтобы добавить оплату.</p>}
            {canPay && !!r.supplierId && !cashboxes.length && <p className="text-sm text-slate-600">Для оплаты нужна действующая касса или счёт.</p>}
          </Card>
        )}
        {!paymentTab && <Attachments companyId={s.companyId} kind="RECEIPT" docId={r.id} path={path} />}
      </Allowed>
    </DocumentMessages>
  );
}
