"use server";

import { revalidatePath } from "next/cache";
import { requireSession } from "@/lib/auth";
import { can } from "@/lib/permissions";
import { prisma } from "@/lib/db";
import { isLocalRuntime } from "@/lib/local-runtime";
import { rotateEquipmentToken } from "@/lib/services/equipment-agent-auth";

export async function configureEquipment(deviceId: string | null, operation: "create" | "enable" | "disable" | "rotate"): Promise<{ error?: string; token?: string }> {
  const s = await requireSession();
  if (isLocalRuntime() || s.cloudReadOnly || !can(s.perms, "settings", "FULL")) return { error: "Недостаточно прав или автономный режим" };
  try {
    if (operation === "create") {
      await prisma.$transaction(async tx => {
        const existing = await tx.equipmentDevice.findFirst({ where: { companyId: s.companyId, kind: "TECHNOVECTOR" } });
        if (!existing) await tx.equipmentDevice.create({ data: { companyId: s.companyId, name: "ТехноВектор 7" } });
      }, { isolationLevel: "Serializable" });
    } else {
      if (!deviceId) return { error: "Оборудование не найдено" };
      const device = await prisma.equipmentDevice.findFirst({ where: { id: deviceId, companyId: s.companyId, kind: "TECHNOVECTOR" } });
      if (!device) return { error: "Оборудование не найдено" };
      if (operation === "rotate") {
        const token = await rotateEquipmentToken(s.companyId, deviceId);
        revalidatePath("/app/settings/integrations");
        return { token };
      }
      if (operation !== "enable" && operation !== "disable") return { error: "Неизвестная операция" };
      if (operation === "enable" && !device.agentTokenHash) return { error: "Сначала сформируйте токен" };
      await prisma.equipmentDevice.updateMany({ where: { id: deviceId, companyId: s.companyId }, data: { enabled: operation === "enable" } });
    }
    revalidatePath("/app/settings/integrations");
    return {};
  } catch {
    return { error: "Не удалось сохранить настройки оборудования" };
  }
}
