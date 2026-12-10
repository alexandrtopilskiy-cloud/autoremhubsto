"use client";

import { useState, useTransition, useMemo, useEffect } from "react";
import { useRouter } from "next/navigation";
import { 
  getEuroavtoOrdersAction, 
  createEuroavtoReceiptAction,
  getEuroavtoCartsAction,
  getEuroavtoCartItemsAction
} from "./euroavto-actions";
import { 
  EuroavtoMappedOrder, 
  EuroavtoCartSummary, 
  EuroavtoCartItem,
  EuroavtoCartProduct,
  EuroavtoCartManufacturerCode
} from "@/lib/services/euroavto";
import { SelectedEuroavtoPart } from "@/lib/services/euroavto-receipt";

export function EuroavtoImportModal() {
  const [isOpen, setIsOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<"orders" | "cart">("orders");

  // Данные для заказов
  const [orders, setOrders] = useState<EuroavtoMappedOrder[]>([]);
  
  // Данные для корзины
  const [carts, setCarts] = useState<EuroavtoCartSummary[]>([]);
  const [selectedCartId, setSelectedCartId] = useState<string | null>(null);
  const [cartItems, setCartItems] = useState<EuroavtoCartItem[]>([]);
  const [cartProducts, setCartProducts] = useState<Record<string, EuroavtoCartProduct>>({});
  const [cartManufacturerCodes, setCartManufacturerCodes] = useState<Record<string, EuroavtoCartManufacturerCode>>({});

  const [selectedParts, setSelectedParts] = useState<Set<string>>(new Set());
  const [isPending, startTransition] = useTransition();
  const router = useRouter();

  // Загрузка данных при открытии или смене вкладки
  useEffect(() => {
    if (!isOpen) return;

    const loadData = async () => {
      setLoading(true);
      setError(null);
      setSelectedParts(new Set());

      if (activeTab === "orders") {
        const res = await getEuroavtoOrdersAction();
        if (res.success && res.orders) setOrders(res.orders as EuroavtoMappedOrder[]);
        else setError(res.error || "Ошибка загрузки заказов");
      } else {
        const res = await getEuroavtoCartsAction();
        if (res.success && res.carts) {
          setCarts(res.carts);
          if (res.carts.length === 1) {
            handleSelectCart(res.carts[0].id);
          } else {
            setSelectedCartId(null);
            setCartItems([]);
          }
        } else {
          setError(res.error || "Ошибка загрузки корзин");
        }
      }
      setLoading(false);
    };

    loadData();
  }, [isOpen, activeTab]);

  const handleSelectCart = async (cartId: string) => {
    setSelectedCartId(cartId);
    setLoading(true);
    const res = await getEuroavtoCartItemsAction(cartId);
    if (res.success && res.data) {
      setCartItems(res.data.items);
      setCartProducts(res.data.products);
      setCartManufacturerCodes(res.data.manufacturer_codes);
    } else {
      setError(res.error || "Ошибка загрузки товаров корзины");
    }
    setLoading(false);
  };

  // === ЛОГИКА ДЛЯ ЗАКАЗОВ ===
  const partKey = (orderId: string, id: string) => `${orderId}_${id}`;
  
  const togglePart = (orderId: string, id: string) => {
    const key = partKey(orderId, id);
    const next = new Set(selectedParts);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    setSelectedParts(next);
  };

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

  // === ЛОГИКА ДЛЯ КОРЗИНЫ ===
  const cartItemKey = (id: string) => `cart_${id}`;
  
  const toggleCartItem = (id: string) => {
    const key = cartItemKey(id);
    const next = new Set(selectedParts);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    setSelectedParts(next);
  };

  const toggleAllCartItems = (checked: boolean) => {
    const next = new Set(selectedParts);
    cartItems.forEach(item => {
      const key = cartItemKey(item.id);
      if (checked) next.add(key);
      else next.delete(key);
    });
    setSelectedParts(next);
  };

  // Подсчет итоговой суммы
  const totalSum = useMemo(() => {
    let sum = 0;
    if (activeTab === "orders") {
      orders.forEach(order => {
        if (selectedParts.has(partKey(order.orderId, order.id))) {
          sum += order.price * order.qty;
        }
      });
    } else {
      cartItems.forEach(item => {
        if (selectedParts.has(cartItemKey(item.id))) {
          sum += item.price * item.quantity;
        }
      });
    }
    return sum;
  }, [selectedParts, orders, cartItems, activeTab]);

  const handleCreate = () => {
    let itemsToAdd: SelectedEuroavtoPart[] = [];

    if (activeTab === "orders") {
      itemsToAdd = orders
        .filter(order => selectedParts.has(partKey(order.orderId, order.id)))
        .map(order => ({
          id: order.id,
          orderId: order.orderId,
          article: order.article,
          brand: order.brand,
          name: order.name,
          qty: order.qty,
          price: order.price,
        }));
    } else {
      itemsToAdd = cartItems
        .filter(item => selectedParts.has(cartItemKey(item.id)))
        .map(item => {
          const product = cartProducts[item.product_id];
          const mCode = product ? cartManufacturerCodes[product.manufacturer_code] : null;
          const name = product?.name?.name || "Неизвестный товар";
          const comment = product?.comment ? ` (${product.comment})` : "";
          return {
            id: item.id,
            orderId: `Корзина ${selectedCartId}`,
            article: mCode?.code || product?.manufacturer_code || "Без артикула",
            brand: mCode?.manufacturer?.name || "Без бренда",
            name: `${name}${comment}`,
            qty: item.quantity,
            price: item.price,
          };
        });
    }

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

  return (
    <>
      <button onClick={() => setIsOpen(true)} className="rounded-md bg-blue-600 px-3 py-2 text-sm font-medium text-white hover:bg-blue-700">
        Получить из ЕвроАвто
      </button>

      {isOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="flex max-h-[90vh] w-full max-w-5xl flex-col rounded-lg bg-white shadow-xl">
            <div className="flex items-center justify-between border-b p-4">
              <h2 className="text-lg font-semibold">Данные из ЕвроАвто</h2>
              <button onClick={() => setIsOpen(false)} className="text-slate-500 hover:text-slate-800">✕</button>
            </div>

            {/* Вкладки */}
            <div className="flex border-b px-4">
              <button 
                className={`px-4 py-3 text-sm font-medium ${activeTab === "orders" ? "border-b-2 border-blue-600 text-blue-600" : "text-slate-500"}`}
                onClick={() => setActiveTab("orders")}
              >
                Заказы
              </button>
              <button 
                className={`px-4 py-3 text-sm font-medium ${activeTab === "cart" ? "border-b-2 border-blue-600 text-blue-600" : "text-slate-500"}`}
                onClick={() => setActiveTab("cart")}
              >
                Корзина
              </button>
            </div>
            
            <div className="flex-1 overflow-auto p-4">
              {loading && <p>Загрузка...</p>}
              {error && <p className="text-red-600">{error}</p>}
              
              {/* === ВКЛАДКА ЗАКАЗЫ === */}
              {activeTab === "orders" && !loading && !error && (
                <>
                  {orders.length === 0 && <p className="text-slate-500">Нет доступных заказов.</p>}
                  {Object.entries(groupedOrders).map(([orderId, items]) => {
                    const allSelected = items.every(p => selectedParts.has(partKey(p.orderId, p.id)));
                    return (
                      <div key={orderId} className="mb-4 border rounded-md overflow-hidden">
                        <div className="bg-slate-50 p-3 flex items-center justify-between border-b">
                          <div className="flex items-center gap-3">
                            <input type="checkbox" checked={allSelected} onChange={(e) => toggleOrder(items, e.target.checked)} className="w-4 h-4 cursor-pointer" />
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
                            {items.map((p, idx) => {
                              const isSelected = selectedParts.has(partKey(p.orderId, p.id));
                              return (
                                <tr key={p.id + idx} className={`border-t cursor-pointer ${isSelected ? 'bg-blue-50' : 'hover:bg-slate-50'}`} onClick={() => togglePart(p.orderId, p.id)}>
                                  <td className="p-2 text-center"><input type="checkbox" checked={isSelected} onChange={() => {}} className="w-4 h-4 cursor-pointer" /></td>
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
                </>
              )}

              {/* === ВКЛАДКА КОРЗИНА === */}
              {activeTab === "cart" && !loading && !error && (
                <div>
                  {carts.length > 1 && (
                    <div className="mb-4">
                      <label className="block text-sm font-medium mb-1">Выберите корзину:</label>
                      <select 
                        value={selectedCartId || ""} 
                        onChange={(e) => handleSelectCart(e.target.value)}
                        className="border rounded p-2 w-full max-w-xs"
                      >
                        <option value="" disabled>Выберите корзину</option>
                        {carts.map(c => (
                          <option key={c.id} value={c.id}>
                            Корзина №{c.id} ({c.items.number} шт, {c.items.price} ₽)
                          </option>
                        ))}
                      </select>
                    </div>
                  )}

                  {selectedCartId && (
                    <>
                      {cartItems.length === 0 && <p className="text-slate-500">В корзине нет товаров.</p>}
                      {cartItems.length > 0 && (
                        <div className="border rounded-md overflow-hidden">
                          <div className="bg-slate-50 p-3 flex items-center gap-3 border-b">
                            <input 
                              type="checkbox" 
                              checked={cartItems.length > 0 && cartItems.every(i => selectedParts.has(cartItemKey(i.id)))} 
                              onChange={(e) => toggleAllCartItems(e.target.checked)} 
                              className="w-4 h-4 cursor-pointer" 
                            />
                            <span className="font-semibold">Выбрать все</span>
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
                              {cartItems.map((item, idx) => {
                                const isSelected = selectedParts.has(cartItemKey(item.id));
                                const product = cartProducts[item.product_id];
                                const mCode = product ? cartManufacturerCodes[product.manufacturer_code] : null;
                                const name = product?.name?.name || "Неизвестный товар";
                                const brand = mCode?.manufacturer?.name || "Без бренда";
                                const article = mCode?.code || product?.manufacturer_code || "Без артикула";

                                return (
                                  <tr key={item.id + idx} className={`border-t cursor-pointer ${isSelected ? 'bg-blue-50' : 'hover:bg-slate-50'}`} onClick={() => toggleCartItem(item.id)}>
                                    <td className="p-2 text-center"><input type="checkbox" checked={isSelected} onChange={() => {}} className="w-4 h-4 cursor-pointer" /></td>
                                    <td className="p-2 font-mono">{article}</td>
                                    <td className="p-2">{name}</td>
                                    <td className="p-2">{brand}</td>
                                    <td className="p-2 text-right">{item.quantity}</td>
                                    <td className="p-2 text-right">{item.price} ₽</td>
                                  </tr>
                                );
                              })}
                            </tbody>
                          </table>
                        </div>
                      )}
                    </>
                  )}
                </div>
              )}
            </div>

            {/* Подвал */}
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
