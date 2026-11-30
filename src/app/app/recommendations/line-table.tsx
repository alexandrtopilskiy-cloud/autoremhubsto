"use client";

import { useState, useTransition } from "react";
import type { LineKind } from "@prisma/client";
import { td, th } from "@/components/ui";
import { formatQty } from "@/lib/format";
import { discountLabel, formatRub, lineTotal } from "@/lib/money";
import type { RecommendationOperation } from "@/lib/services/recommendations";
import { changeRecommendationLinesAction } from "./actions";
import { useRecommendationOrderTransfer } from "./order-transfer";

type Line = {
  id: string;
  name: string;
  qty: number;
  price: number;
  article: string | null;
  brand: string | null;
  unit: string | null;
  comment: string | null;
  discount: number;
  discountSum: number | null;
};

const button = "rounded-md border px-3 py-1.5 text-sm font-medium disabled:opacity-50";

export function RecommendationLineTable({ documentId, orderId, kind, lines, editable }: {
  documentId?: string; orderId?: string; kind: LineKind; lines: Line[]; editable: boolean;
}) {
  const transfer = useRecommendationOrderTransfer();
  const [localSelected, setLocalSelected] = useState<Set<string>>(() => new Set());
  const selected = transfer?.selected ?? localSelected;
  const setSelected = transfer?.setSelected ?? setLocalSelected;
  const [error, setError] = useState<string>();
  const [pending, start] = useTransition();
  const ids = lines.filter((line) => selected.has(line.id)).map((line) => line.id);
  const all = lines.length > 0 && ids.length === lines.length;
  const works = kind === "WORK";
  function selectLines(lineIds: string[], checked: boolean) {
    setSelected((previous) => {
      const next = new Set(previous);
      for (const id of lineIds) {
        if (checked) next.add(id);
        else next.delete(id);
      }
      return next;
    });
  }
  const edit = (operation: RecommendationOperation) => {
    if (!documentId || !ids.length) return;
    if (operation === "REMOVE" && !window.confirm(`Удалить выбранные рекомендации (${ids.length})?`)) return;
    setError(undefined);
    start(async () => {
      const result = await changeRecommendationLinesAction(documentId, orderId, kind, operation, ids);
      if (result?.error) setError(result.error);
      if (result?.ok) selectLines(ids, false);
    });
  };
  const columnCount = 2 + Number(editable) + (works ? 0 : 3) + 3;

  return (
    <>
      {editable && <div role="group" aria-label={works ? "Действия с работами" : "Действия с запчастями"} className="mb-3 flex flex-wrap gap-2">
        <button type="button" className={`${button} border-red-200 text-red-700`} disabled={pending || !ids.length} onClick={() => edit("REMOVE")}>Удалить</button>
        <button type="button" className={`${button} border-slate-300`} disabled={pending || !ids.length} onClick={() => edit("COPY")}>Скопировать</button>
        {orderId && <button type="button" className={`${button} border-blue-600 bg-blue-600 text-white`} disabled={pending || !ids.length} onClick={() => edit("MOVE")}>Перенести в ЗН</button>}
        {transfer && <button type="button" className={`${button} border-blue-600 bg-blue-600 text-white`} disabled={pending || !transfer.canOpen} onClick={transfer.open}>Добавить в ЗН</button>}
      </div>}
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead><tr className="border-b">
            {editable && <th className={th}><input type="checkbox" aria-label={works ? "Выбрать все работы" : "Выбрать все запчасти"} checked={all} disabled={pending || !lines.length} onChange={() => selectLines(lines.map((line) => line.id), !all)} /></th>}
            <th className={th}>Наименование</th>
            {!works && <><th className={th}>Артикул</th><th className={th}>Производитель</th><th className={th}>Ед. изм.</th></>}
            <th className={th}>{works ? "Нормочасы" : "Количество"}</th>
            <th className={th}>Цена</th>
            <th className={th}>Скидка</th>
            <th className={th}>Стоимость</th>
          </tr></thead>
          <tbody>
            {lines.map((line) => <tr key={line.id} className={`border-b last:border-0 ${selected.has(line.id) ? "bg-blue-50" : ""}`}>
              {editable && <td className={td}><input type="checkbox" aria-label={`Выбрать: ${line.name}`} checked={selected.has(line.id)} disabled={pending} onChange={(event) => selectLines([line.id], event.target.checked)} /></td>}
              <td className={td}>{line.name}{line.comment && <div className="text-slate-500">{line.comment}</div>}</td>
              {!works && <><td className={td}>{line.article || "—"}</td><td className={td}>{line.brand || "—"}</td><td className={td}>{line.unit || "шт"}</td></>}
              <td className={td}>{formatQty(line.qty)}</td>
              <td className={`${td} whitespace-nowrap`}>{formatRub(line.price)}</td>
              <td className={td}>{discountLabel(line) || "—"}</td>
              <td className={`${td} whitespace-nowrap`}>{formatRub(lineTotal(line))}</td>
            </tr>)}
            {!lines.length && <tr><td className={`${td} text-slate-500`} colSpan={columnCount}>Позиций пока нет</td></tr>}
          </tbody>
        </table>
      </div>
      {error && <p className="mt-3 text-sm text-red-700" role="alert">{error}</p>}
    </>
  );
}
