import type { RecommendationLine } from "@prisma/client";
import { ActionForm, Submit } from "@/components/form";
import { Card, Field, Input } from "@/components/ui";
import { addRecommendationLineAction } from "./actions";
import { RecommendationLineTable } from "./line-table";

export function RecommendationSections({ document, orderId, editable, canPrice }: {
  document: { id: string; lines: RecommendationLine[] } | null; orderId?: string; editable: boolean;
  canPrice: boolean;
}) {
  const target = orderId ? { orderId } : document ? { documentId: document.id } : null;
  return (
    <>
      <p className="text-sm text-slate-600">Запчасти в рекомендациях не резервируют и не списывают остатки склада.</p>
      {(["WORK", "ITEM"] as const).map((kind) => {
        const works = kind === "WORK";
        const label = works ? "Добавить работу" : "Добавить запчасть";
        const lines = (document?.lines ?? []).filter((line) => line.kind === kind).map(
          ({ id, name, qty, price, article, brand, unit, comment, discount, discountSum }) => ({
            id, name, qty: Number(qty), price, article, brand, unit, comment, discount, discountSum,
          }),
        );
        return (
          <Card key={kind} title={works ? "Работы" : "Запчасти"}>
            <RecommendationLineTable key={document?.id} documentId={document?.id} orderId={orderId} kind={kind} lines={lines}
              editable={editable} />
            {editable && target && (
              <ActionForm action={addRecommendationLineAction.bind(null, target, kind)} reset className="mt-4 flex flex-wrap items-end gap-2">
                <Field label="Наименование" className="min-w-48 flex-1"><Input name="name" required /></Field>
                {!works && <Field label="Артикул"><Input name="article" className="w-28" /></Field>}
                <Field label={works ? "Нормочасы" : "Количество"}><Input name="qty" defaultValue="1" inputMode="decimal" className="w-24" required /></Field>
                {canPrice && <Field label="Цена, ₽"><Input name="price" inputMode="decimal" className="w-24" /></Field>}
                {!works && <Field label="Комментарий" className="min-w-36 flex-1"><Input name="comment" /></Field>}
                <Submit variant="ghost">{label}</Submit>
              </ActionForm>
            )}
          </Card>
        );
      })}
    </>
  );
}
