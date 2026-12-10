"use client";

import { useState, useTransition, useMemo } from "react";
import { useRouter } from "next/navigation";
import { getAutoeuroOrdersAction, createAutoeuroReceiptAction } from "./autoeuro-actions";
import { AutoeuroOrderItem } from "@/lib/services/autoeuro";

export function AutoeuroImportModal() {
  const [isOpen, setIsOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [orders, setOrders] = useState<AutoeuroOrderItem[]>([]);
  const [error, setError] = useState<string | null>(null);

  // === ДОБАВЛЯЕМ СОСТОЯНИЕ ДЛЯ ВКЛАДОК ===
  const [activeTab, setActiveTab] = useState<"orders" | "cart">("orders");

  const [selectedParts, setSelectedParts] = useState<Set<string>>(new Set());
  const [isPending, startTransition] = useTransition();
  const router = useRouter();

  const handleOpen = async () => {
    setIsOpen(true);
    setLoading(true);
    setError(null);
    setSelectedParts(new Set());
    setActiveTab("orders"); // Сбрасываем на вкладку заказов при открытии

    const res = await getAutoeuroOrdersAction();
    if (res.success && res.orders) {
      setOrders(res.orders as AutoeuroOrderItem[]);
    } else {
      setError(res.error || "Ошибка загрузки");
    }
    setLoading(false);
  };

  // Уникальный ключ позиции: order_id + code (артикул)
  const partKey = (orderId: number, code: string) => `${orderId}_${code}`;

  const togglePart = (orderId: number, code: string) => {
    const key = partKey(orderId, code);
    const next = new Set(selectedParts);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    setSelectedParts(next);
  };

  const toggleOrder = (orderId: number, items: AutoeuroOrderItem[], checked: boolean) => {
    const next = new Set(selectedParts);
    items.forEach(item => {
      const key = partKey(orderId, item.code);
      if (checked) next.add(key);
      else next.delete(key);
    });
    setSelectedParts(next);
  };

  // Группируем по order_id для отображения
  const groupedOrders = useMemo(() => {
    return orders.reduce((acc, item) => {
      const oid = String(item.order_id);
      if (!acc[oid]) acc[oid] = [];
      acc[oid].push(item);
      return acc;
    }, {} as Record<string, AutoeuroOrderItem[]>);
  }, [orders]);

  const handleCreate = () => {
    const itemsToAdd = orders
      .filter(order => selectedParts.has(partKey(order.order_id, order.code)))
      .map(order => ({
        id: partKey(order.order_id, order.code),
        orderId: String(order.order_id),
        article: order.code,
        brand: order.brand,
        name: order.name,
        qty: order.amount,
        price: order.price,
      }));

    if (itemsToAdd.length === 0) return;

    startTransition(async () => {
      const res = await createAutoeuroReceiptAction(itemsToAdd);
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
      if (selectedParts.has(partKey(order.order_id, order.code))) {
        sum += order.price * order.amount;
      }
    });
    return sum;
  }, [selectedParts, orders]);

  return (
    <>
      <button onClick={handleOpen} className="rounded-md bg-blue-600 px-3 py-2 text-sm font-medium text-white hover:bg-blue-700">
        Получить из АвтоЕвро
      </button>

      {isOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="flex max-h-[90vh] w-full max-w-5xl flex-col rounded-lg bg-white shadow-xl">
            <div className="flex items-center justify-between border-b p-4">
              <h2 className="text-lg font-semibold">Заказы из АвтоЕвро</h2>
              <button onClick={() => setIsOpen(false)} className="text-slate-500 hover:text-slate-800">✕</button>
            </div>

            {/* === ПЕРЕКЛЮЧАТЕЛЬ ВКЛАДОК === */}
            <div className="flex border-b px-4">
              <button 
                className={`px-4 py-3 text-sm font-medium ${activeTab === "orders" ? "border-b-2 border-blue-600 text-blue-600" : "text-slate-500 hover:text-slate-800"}`}
                onClick={() => setActiveTab("orders")}
              >
                Заказы
              </button>
              <button 
                className={`px-4 py-3 text-sm font-medium ${activeTab === "cart" ? "border-b-2 border-blue-600 text-blue-600" : "text-slate-500 hover:text-slate-800"}`}
                onClick={() => setActiveTab("cart")}
              >
                Корзина
              </button>
            </div>
            
            <div className="flex-1 overflow-auto p-4">
              {/* === ВКЛАДКА "ЗАКАЗЫ" === */}
              {activeTab === "orders" && (
                <>
                  {loading && <p>Загрузка...</p>}
                  {error && <p className="text-red-600">{error}</p>}
                  {!loading && !error && orders.length === 0 && <p className="text-slate-500">Нет доступных заказов.</p>}
                  
                  {!loading && Object.entries(groupedOrders).map(([orderId, items]) => {
                    const allSelected = items.every(p => selectedParts.has(partKey(p.order_id, p.code)));
                    
                    return (
                      <div key={orderId} className="mb-4 border rounded-md overflow-hidden">
                        <div className="bg-slate-50 p-3 flex items-center justify-between border-b">
                          <div className="flex items-center gap-3">
                            <input 
                              type="checkbox" 
                              checked={allSelected}
                              onChange={(e) => toggleOrder(Number(orderId), items, e.target.checked)}
                              className="w-4 h-4 cursor-pointer"
                            />
                            <span className="font-semibold">Заказ №{orderId}</span>
                            <span className="text-sm text-slate-500">от {items[0].order_date}</span>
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
                              <th className="p-2">Статус</th>
                            </tr>
                          </thead>
                          <tbody>
                            {items.map((p, idx) => { // <--- Добавили idx
                              const isSelected = selectedParts.has(partKey(p.order_id, p.code));
                              return (
                                <tr 
                                  key={partKey(p.order_id, p.code) + idx} // <--- Добавили idx в key
                                  className={`border-t cursor-pointer ${isSelected ? 'bg-blue-50' : 'hover:bg-slate-50'}`}
                                  onClick={() => togglePart(p.order_id, p.code)}
                                >
                                  <td className="p-2 text-center">
                                    <input 
                                      type="checkbox" 
                                      checked={isSelected}
                                      onChange={() => {}}
                                      className="w-4 h-4 cursor-pointer"
                                    />
                                  </td>
                                  <td className="p-2 font-mono">{p.code}</td>
                                  <td className="p-2">{p.name}</td>
                                  <td className="p-2">{p.brand}</td>
                                  <td className="p-2 text-right">{p.amount}</td>
                                  <td className="p-2 text-right">{p.price} ₽</td>
                                  <td className="p-2 text-slate-500">{p.status}</td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                    );
                  })}
                </>
              )}

              {/* === ВКЛАДКА "КОРЗИНА" (ЗАГЛУШКА) === */}
              {activeTab === "cart" && (
                <div className="flex flex-col items-center justify-center py-12 text-center">
                  <p className="text-lg font-medium text-slate-800">Ожидаем доработки API со стороны поставщика</p>
                  <p className="mt-2 text-sm text-slate-500">
                    В API АвтоЕвро v2 корзина не поддерживается. 
                    Пожалуйста, оформляйте заказы на сайте АвтоЕвро, после чего они появятся во вкладке «Заказы».
                  </p>
                </div>
              )}
            </div>

            {/* === ПОДВАЛ (КНОПКА СОЗДАНИЯ) - ТОЛЬКО ДЛЯ ВКЛАДКИ "ЗАКАЗЫ" === */}
            {activeTab === "orders" && (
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
            )}
          </div>
        </div>
      )}
    </>
  );
}
