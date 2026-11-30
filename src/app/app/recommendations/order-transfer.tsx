"use client";

import { createContext, useContext, useId, useRef, useState, useTransition, type Dispatch, type ReactNode, type SetStateAction } from "react";
import { useRouter } from "next/navigation";
import { recommendationOrderChoicesAction, transferRecommendationsToOrderAction } from "./actions";

const OrderTransfer = createContext<{
  selected: Set<string>;
  setSelected: Dispatch<SetStateAction<Set<string>>>;
  canOpen: boolean;
  open: () => void;
} | null>(null);

export function useRecommendationOrderTransfer() {
  return useContext(OrderTransfer);
}

const primary = "rounded-md bg-blue-600 px-3 py-2 text-sm font-medium text-white disabled:opacity-50";
const secondary = "rounded-md border border-slate-300 px-3 py-2 text-sm font-medium disabled:opacity-50";

export function RecommendationOrderTransfer({ documentId, lineIds, canCreate, children }: {
  documentId: string; lineIds: string[]; canCreate: boolean; children: ReactNode;
}) {
  const router = useRouter();
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const ids = lineIds.filter((id) => selected.has(id));
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [orders, setOrders] = useState<{ id: string; label: string }[]>([]);
  const [target, setTarget] = useState("");
  const [error, setError] = useState<string>();
  const [pending, start] = useTransition();

  function open() {
    if (!ids.length || pending || dialog.current?.open) return;
    setOrders([]);
    setTarget("");
    setError(undefined);
    dialog.current?.showModal();
    start(async () => {
      const result = await recommendationOrderChoicesAction(documentId);
      setOrders(result.orders);
      setError(result.error);
    });
  }

  function transfer(orderId: string | null) {
    if (!ids.length || pending) return;
    setError(undefined);
    start(async () => {
      const result = await transferRecommendationsToOrderAction(documentId, orderId, ids);
      if (result.error) setError(result.error);
      if (result.orderId) {
        setSelected(new Set());
        dialog.current?.close();
        router.push(`/app/orders/${result.orderId}?tab=lines`);
      }
    });
  }

  return (
    <OrderTransfer.Provider value={{ selected, setSelected, canOpen: ids.length > 0 && !pending, open }}>
      {children}
      <dialog ref={dialog} aria-labelledby={titleId} onCancel={(event) => { if (pending) event.preventDefault(); }}
        className="fixed inset-0 m-auto w-[calc(100%-2rem)] max-w-lg rounded-lg border border-slate-200 bg-white p-5 text-slate-900 shadow-xl backdrop:bg-black/40">
        <form className="flex flex-col gap-4" onSubmit={(event) => { event.preventDefault(); if (target) transfer(target); }}>
          <div>
            <h2 id={titleId} className="text-lg font-semibold">Добавить в ЗН</h2>
            <p className="mt-1 text-sm text-slate-600">Позиций к переносу: {ids.length}. После переноса они будут убраны из рекомендаций.</p>
          </div>
          <label className="flex flex-col gap-1 text-sm font-medium">
            Заказ-наряд по этому автомобилю
            <select value={target} onChange={(event) => setTarget(event.target.value)} disabled={pending || !orders.length}
              className="w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm disabled:bg-slate-50">
              <option value="">{pending && !orders.length ? "Загрузка…" : orders.length ? "Выберите заказ-наряд" : "Нет доступных заказ-нарядов"}</option>
              {orders.map((order) => <option key={order.id} value={order.id}>{order.label}</option>)}
            </select>
          </label>
          {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
          <div className="flex flex-wrap justify-end gap-2">
            <button type="button" className={secondary} disabled={pending} onClick={() => dialog.current?.close()}>Отмена</button>
            {canCreate && <button type="button" className={secondary} disabled={pending} onClick={() => transfer(null)}>Создать новый ЗН</button>}
            <button type="submit" className={primary} disabled={pending || !target}>Добавить в выбранный ЗН</button>
          </div>
        </form>
      </dialog>
    </OrderTransfer.Provider>
  );
}
