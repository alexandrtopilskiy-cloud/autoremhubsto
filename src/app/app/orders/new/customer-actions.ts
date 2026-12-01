"use server";

import { requireSession } from "@/lib/auth";
import { vehicleTitle } from "@/lib/format";
import { assertCan } from "@/lib/permissions";
import { listClients } from "@/lib/services/clients";
import { orderCustomer } from "./customer";

export async function searchOrderCustomers(query: string) {
  const session = await requireSession();
  assertCan(session.perms, "orders", "CREATE");
  const clients = await listClients(session.companyId, query.slice(0, 120));
  return clients.slice(0, 15).map(({ id, name, phone, vehicles }) => ({
    id, name, phone, vehicles: vehicles.map(vehicleTitle).join(", "),
  }));
}

export async function selectOrderCustomer(clientId: string) {
  const session = await requireSession();
  assertCan(session.perms, "orders", "CREATE");
  return orderCustomer(session.companyId, clientId);
}
