import axios from "axios";
import { getIntegration } from "./integrations";
import { IntegrationProvider } from "@prisma/client";

const AUTOEURO_API_URL = process.env.AUTOEURO_URL;

async function getAutoeuroToken() {
  const integration = await getIntegration(IntegrationProvider.AUTOEVRO);
  if (!integration?.credentials?.apiKey) {
    throw new Error("API-ключ АвтоЕвро не настроен");
  }
  return integration.credentials.apiKey;
}

export async function checkAutoeuroConnection(): Promise<{ success: boolean; message: string }> {
  try {
    const token = await getAutoeuroToken();
    
    // Согласно документации, авторизация через заголовок "key"
    const res = await axios.get(`${AUTOEURO_API_URL}/get_balance/`, {
      headers: { "key": token },
      timeout: 10000,
    });

    if (res.status === 200 && res.data?.DATA) {
      return { success: true, message: "Подключение успешно!" };
    }
    return { success: false, message: "Неожиданный ответ от API" };
  } catch (error: unknown) {
    if (axios.isAxiosError(error) && error.response) {
      return { success: false, message: `Ошибка API: ${error.response.data?.ERROR?.message || error.message}` };
    }
    return { success: false, message: error instanceof Error ? error.message : "Ошибка подключения" };
  }
}

// Тип для ответа get_orders (согласно документации)
export type AutoeuroOrderItem = {
  brand: string;
  code: string;
  name: string;
  price: number;
  amount: number;
  unit: string;
  status: string;
  order_id: number;
  order_date: string;
  order_number: string;
  delivery: string;
};

export async function fetchAutoeuroOrders(fromDate?: string, toDate?: string): Promise<AutoeuroOrderItem[]> {
  const token = await getAutoeuroToken();
  
  // Используем Record<string, unknown> вместо any
  const params: Record<string, unknown> = {};
  if (fromDate && toDate) {
    params.filters = { from: fromDate, to: toDate };
  }

  const res = await axios.get(`${AUTOEURO_API_URL}/get_orders/`, {
    headers: { "key": token },
    params: params,
    timeout: 15000,
  });

  // Безопасный вывод в лог
//  console.log("Autoeuro RAW response:", JSON.stringify(res.data, null, 2));

  if (res.status === 200 && res.data?.DATA) {
    return res.data.DATA as AutoeuroOrderItem[];
  }
  
  if (res.data?.ERROR) {
    // Безопасное извлечение сообщения об ошибке
    const errorData = res.data.ERROR as { message?: string };
    throw new Error(errorData.message || "Ошибка при получении заказов");
  }

  return [];
}
