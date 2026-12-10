import axios from "axios";
import { getIntegration } from "./integrations";
import { IntegrationProvider } from "@prisma/client";

const EUROAVTO_API_URL = process.env.EURO_AUTO_URL;

// Кэш для токена
let cachedToken: string | null = null;
let tokenExpiry: number | null = null;

export type EuroavtoCartSummary = {
  id: string;
  created_at: string;
  items: { number: number; price: number };
};

export type EuroavtoCartItem = {
  id: string;
  offer_id: string;
  product_id: string;
  store_id: string;
  quantity: number;
  price: number;
};

export type EuroavtoCartProduct = {
  name: {
    id?: string;
    name: string;
  };
  condition?: string;
  comment?: string;
  manufacturer_code: string;
};

export type EuroavtoCartManufacturerCode = {
  code: string;
  manufacturer: {
    id: string;
    name: string;
  };
  media?: unknown; // Если нужно, можно описать точнее
};

export type EuroavtoCartItemsData = {
  items: EuroavtoCartItem[];
  products: Record<string, EuroavtoCartProduct>;
  manufacturer_codes: Record<string, EuroavtoCartManufacturerCode>;
};

async function getEuroavtoToken() {
  if (cachedToken && tokenExpiry && Date.now() < tokenExpiry) {
    return cachedToken;
  }

  const integration = await getIntegration(IntegrationProvider.EUROAVTO);
  if (!integration?.credentials?.login || !integration?.credentials?.password) {
    throw new Error("Логин и пароль ЕвроАвто не настроены");
  }

  const { login, password } = integration.credentials;

  const params = new URLSearchParams();
  params.append("login", login);
  params.append("password", password);

  const res = await axios.post(`${EUROAVTO_API_URL}/auth`, params, {
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
  });

  if (res.data?.data?.token) {
    cachedToken = res.data.data.token;
    // Токен обычно живет долго, поставим кэш на 12 часов
    tokenExpiry = Date.now() + 1000 * 60 * 60 * 12; 
    return cachedToken;
  }
  throw new Error("Не удалось получить токен ЕвроАвто");
}

export async function checkEuroavtoConnection(): Promise<{ success: boolean; message: string }> {
  try {
    await getEuroavtoToken();
    return { success: true, message: "Подключение успешно!" };
  } catch (error: unknown) {
    return { success: false, message: error instanceof Error ? error.message : "Ошибка подключения" };
  }
}

// Типизация (на основе документации)
export type EuroavtoItem = {
  id: string;
  order: { id: string };
  offer_id: string;
  price: number;
  quantity: number;
  product_id: string;
  created_at: string;
  state: { name: string };
};

export type EuroavtoProduct = {
  name: { name: string };
  comment?: string;
  manufacturer_code: string;
};

export type EuroavtoManufacturerCode = {
  code: string;
  manufacturer: { name: string };
};

export type EuroavtoResponse = {
  data: {
    items: EuroavtoItem[];
    products: Record<string, EuroavtoProduct>;
    manufacturer_codes: Record<string, EuroavtoManufacturerCode>;
  };
};

export type EuroavtoMappedOrder = {
  id: string;
  orderId: string; // У ЕвроАвто orderId - это строка
  createdAt: string;
  state: string;
  price: number; // В рублях
  qty: number;
  article: string;
  brand: string;
  name: string;
};

export async function fetchEuroavtoOrders() {
  const token = await getEuroavtoToken();
  
  const res = await axios.get<EuroavtoResponse>(`${EUROAVTO_API_URL}/orders/items`, {
    headers: { Authorization: `Bearer ${token}` },
  });

  const { items, products, manufacturer_codes } = res.data.data;

  // Склеиваем данные в плоский массив
  return items.map(item => {
    const product = products[item.product_id];
    const mCode = product ? manufacturer_codes[product.manufacturer_code] : null;
    
    // Формируем красивое название: "Основное название (Комментарий)"
    const name = product?.name?.name || "Неизвестный товар";
    const comment = product?.comment ? ` (${product.comment})` : "";
    
    return {
      id: item.id,
      orderId: item.order.id,
      createdAt: item.created_at,
      state: item.state.name, // 'received', 'pending_receipt' и т.д.
      price: item.price, // Скорее всего в рублях, проверим при тесте
      qty: item.quantity,
      // Данные для сопоставления с Product
      article: mCode?.code || product?.manufacturer_code || "Без артикула",
      brand: mCode?.manufacturer?.name || "Без бренда",
      name: `${name}${comment}`,
    };
  });
}

// Получаем список корзин
export async function fetchEuroavtoCarts(): Promise<EuroavtoCartSummary[]> {
  const token = await getEuroavtoToken();
  const res = await axios.get(`${EUROAVTO_API_URL}/carts`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  
  if (res.data?.data?.carts) {
    return res.data.data.carts;
  }
  return [];
}

// Получаем товары конкретной корзины
export async function fetchEuroavtoCartItems(cartId: string): Promise<EuroavtoCartItemsData> {
  const token = await getEuroavtoToken();
  const res = await axios.get(`${EUROAVTO_API_URL}/carts/items`, {
    headers: { Authorization: `Bearer ${token}` },
    params: { cart_id: cartId },
  });
  
  if (res.data?.data) {
    return {
      items: res.data.data.items || [],
      products: res.data.data.products || {},
      manufacturer_codes: res.data.data.manufacturer_codes || {},
    };
  }
  return { items: [], products: {}, manufacturer_codes: {} };
}
