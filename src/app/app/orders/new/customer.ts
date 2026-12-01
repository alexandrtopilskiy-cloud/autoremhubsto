import { NotFoundError } from "@/lib/errors";
import { getClient } from "@/lib/services/clients";
import { latestVehicleMileages } from "@/lib/services/vehicle-mileage";

export async function orderCustomer(companyId: string, clientId: string) {
  const client = await getClient(companyId, clientId).catch((error: unknown) => {
    if (error instanceof NotFoundError) return null;
    throw error;
  });
  if (!client) return null;
  const mileages = await latestVehicleMileages(companyId, client.vehicles.map(({ id }) => id));
  return {
    id: client.id,
    name: client.name,
    phone: client.phone,
    vehicles: client.vehicles.map(({ id, make, model, year, vin, plate }) => ({
      id, make, model, year, vin, plate, lastMileage: mileages[id]?.mileage,
    })),
  };
}
