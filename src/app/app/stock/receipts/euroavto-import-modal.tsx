"use client";

import { useState, useTransition, useMemo } from "react";
import { useRouter } from "next/navigation";
import { getEuroavtoOrdersAction, createEuroavtoReceiptAction } from "./euroavto-actions";
import { EuroavtoMappedOrder } from "@/lib/services/euroavto";

export function EuroavtoImportModal() {
  const [isOpen, setIsOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [orders, setOrders] = useState<EuroavtoMappedOrder[]>([]);
  const [error, setError] = useState<string | null>(null);

  const [selectedParts, setSelectedParts] = useState<Set<string>>(new Set());
  const [isPending, startTransition] = useTransition();
  const router = useRouter();

  const handleOpen = async () => {
    setIsOpen(true);
    setLoading(true);
    setError(null);
    setSelectedParts(new Set());

    const res = await getEuroavtoOrdersAction();
    if (res.success && res.orders) {
      setOrders(res.orders as EuroavtoMappedOrder[]);
    } else {
      setError(res.error || "Ошибка загрузки");
    }
    setLoading(false);
  };

  // Уникальный ключ позиции: orderId + id (ID самой позиции)
  const partKey = (orderId: string, id: string) => `${orderId}_${id}`;

  const togglePart = (orderId: string, id: string) => {
    const key = partKey(orderId, id);
    const next = new Set(selectedParts);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    setSelectedParts(next);
  };

  // Группируем заказы по orderId для отображения
  const groupedOrders = useMemo(() => {
    return orders.reduce((acc, item) => {
      if (!acc[item.orderId]) acc[item.orderId] = [];
      acc[item.orderId].push(item);
      return acc;
    }, {} as Record<string, EuroavtoMappedOrder[]>);
  }, [orders]);

  const toggleOrder = (orderItems: EuroavtoMappedOrder[], checked: boolean) => {
    const next = new Set(selectedParts);
    orderItems.forEach(item => {
      const key = partKey(item.orderId, item.id);
      if (checked) next.add(key);
      else next.delete(key);
    });
    setSelectedParts(next);
  };

  const handleCreate = () => {
    const itemsToAdd = orders
      .filter(order => selectedParts.has(partKey(order.orderId, order.id)))
      .map(order => ({
        id: order.id,
        orderId: order.orderId,
        article: order.article,
        brand: order.brand,
        name: order.name,
        qty: order.qty,
        price: order.price, // В рублях
      }));

    if (itemsToAdd.length === 0) return;

    startTransition(async () => {
      const res = await createEuroavtoReceiptAction(itemsToAdd);
      if (res.success && res.receiptId) {
        router.push(`/app/stock/receipts/${res.receiptId}`);
      } else {
        alert(res.error || "Ошибка при создании");
      }
    });
  };

  // Подсчет итоговой суммы
  const totalSum = useMemo(() => {
    let sum = 0;
    orders.forEach(order => {
      if (selectedParts.has(partKey(order.orderId, order.id))) {
        sum += order.price * order.qty;
      }
    });
    return sum;
  }, [selectedParts, orders]);

  return (
    <>
      <button onClick={handleOpen} className="rounded-md bg-blue-600 px-3 py-2 text-sm font-medium text-white hover:bg-blue-700">
        Получить из ЕвроАвто
      </button>

      {isOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="flex max-h-[90vh] w-full max-w-5xl flex-col rounded-lg bg-white shadow-xl">
            <div className="flex items-center justify-between border-b p-4">
              <h2 className="text-lg font-semibold">Заказы из ЕвроАвто</h2>
              <button onClick={() => setIsOpen(false)} className="text-slate-500 hover:text-slate-800">✕</button>
            </div>
            
            <div className="flex-1 overflow-auto p-4">
              {loading && <p>Загрузка...</p>}
              {error && <p className="text-red-600">{error}</p>}
              {!loading && !error && orders.length === 0 && <p className="text-slate-500">Нет доступных заказов.</p>}
              
              {!loading && Object.entries(groupedOrders).map(([orderId, items]) => {
                const allSelected = items.every(p => selectedParts.has(partKey(p.orderId, p.id)));
                
                return (
                  <div key={orderId} className="mb-4 border rounded-md overflow-hidden">
                    <div className="bg-slate-50 p-3 flex items-center justify-between border-b">
                      <div className="flex items-center gap-3">
                        <input 
                          type="checkbox" 
                          checked={allSelected}
                          onChange={(e) => toggleOrder(items, e.target.checked)}
                          className="w-4 h-4 cursor-pointer"
                        />
                        <span className="font-semibold">Заказ №{orderId}</span>
                        <span className="text-sm text-slate-500">от {items[0].createdAt}</span>
                      </div>
                    </div>
                    
                    <table className="w-full text-sm">
                      <thead className="text-left text-slate-500 bg-white">
                        <tr>
                          <th className="p-2 w-10"></th>
                          <th className="p-2">Артикул</th>
                          <th className="p-2">Название</th>
                          <th className="p-2">Бренд</th>
                          <th className="p-2 text-right">Кол-во</th>
                          <th className="p-2 text-right">Цена</th>
                        </tr>
                      </thead>
                      <tbody>
                        {items.map((p) => {
                          const isSelected = selectedParts.has(partKey(p.orderId, p.id));
                          return (
                            <tr 
                              key={p.id} 
                              className={`border-t cursor-pointer ${isSelected ? 'bg-blue-50' : 'hover:bg-slate-50'}`}
                              onClick={() => togglePart(p.orderId, p.id)}
                            >
                              <td className="p-2 text-center">
                                <input 
                                  type="checkbox" 
                                  checked={isSelected}
                                  onChange={() => {}} // Обрабатываем клик на строке
                                  className="w-4 h-4 cursor-pointer"
                                />
                              </td>
                              <td className="p-2 font-mono">{p.article}</td>
                              <td className="p-2">{p.name}</td>
                              <td className="p-2">{p.brand}</td>
                              <td className="p-2 text-right">{p.qty}</td>
                              <td className="p-2 text-right">{p.price} ₽</td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                );
              })}
            </div>

            <div className="border-t p-4 flex items-center justify-between bg-slate-50 rounded-b-lg">
              <div className="text-sm">
                Выбрано позиций: <span className="font-bold">{selectedParts.size}</span>
                {totalSum > 0 && (
                  <span className="ml-4">Сумма: <span className="font-bold">{totalSum.toFixed(2)} ₽</span></span>
                )}
              </div>
              <button 
                onClick={handleCreate}
                disabled={isPending || selectedParts.size === 0}
                className="rounded-md bg-green-600 px-4 py-2 text-sm font-medium text-white hover:bg-green-700 disabled:opacity-50"
              >
                {isPending ? "Создание..." : "Создать приход"}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}