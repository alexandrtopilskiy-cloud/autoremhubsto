"use server";
import { requireSession } from "@/lib/auth";
import { can } from "@/lib/permissions";
import { prisma } from "@/lib/db";
import { isLocalRuntime } from "@/lib/local-runtime";
import { revalidatePath } from "next/cache";

export async function queueAlignment(id: string, kind: "ADD" | "UPDATE" | "REMOVE" | "REPORT"): Promise<{error?: string}> {
 const s = await requireSession();
 if (isLocalRuntime() || s.cloudReadOnly || !can(s.perms,"orders","EDIT")) return {error:"Недостаточно прав"};
 if (!["ADD","UPDATE","REMOVE","REPORT"].includes(kind)) return {error:"Неизвестная команда"};
 try {
  await prisma.$transaction(async tx => {
   const order = await tx.workOrder.findFirst({where:{id,companyId:s.companyId},include:{client:true,vehicle:true,equipmentOrder:true}});
   if (!order || !order.vehicle || (order.status === "POSTED" && kind !== "REPORT")) throw new Error("invalid order");
   let request = order.equipmentOrder;
   if (!request && kind !== "ADD") throw new Error("missing request");
   if (kind === "REMOVE" && request?.status === "PENDING") {
    const cancelled = await tx.equipmentCommand.updateMany({where:{equipmentOrderId:request.id,kind:"ADD",status:"PENDING",attempts:0},data:{status:"FAILED",errorCode:"CANCELLED"}});
    if (cancelled.count !== 1) throw new Error("already dispatched");
    await tx.equipmentOrder.update({where:{id:request.id},data:{status:"WITHDRAWN"}});
    return;
   }
   const device = await tx.equipmentDevice.findFirst({where:{companyId:s.companyId,kind:"TECHNOVECTOR",enabled:true,...(request ? {id:request.deviceId}: {})},orderBy:{createdAt:"asc"}});
   if (!device) throw new Error("disabled");
   const payload = {IntegrationSource:0,ClientName:order.client.name,VIN:order.vehicle.vin ?? "",LicensePlate:order.vehicle.plate ?? "",Milleage:order.mileage ?? null,CarMark:order.vehicle.make,CarModel:order.vehicle.model,CarYear:order.vehicle.year ?? null,Note:order.reason ?? ""};
   if (!request) request = await tx.equipmentOrder.create({data:{companyId:s.companyId,workOrderId:id,deviceId:device.id,payload}});
   if (kind === "REMOVE" || kind === "UPDATE") await tx.equipmentCommand.updateMany({where:{equipmentOrderId:request.id,kind:"REPORT",status:"PENDING"},data:{status:"FAILED",errorCode:"CANCELLED"}});
   if (kind === "REPORT" && await tx.equipmentCommand.count({where:{equipmentOrderId:request.id,kind:"REPORT",status:{in:["PENDING","LEASED"]}}})) return;
   const active = await tx.equipmentCommand.count({where:{equipmentOrderId:request.id,status:{in:["PENDING","LEASED","NEEDS_REVIEW"]}}});
   if (active) throw new Error("active command");
   if (kind==="ADD" && !["PENDING","WITHDRAWN"].includes(request.status)) throw new Error("invalid state");
   if (kind!=="ADD" && request.status!=="SENT") throw new Error("invalid state");
   if (kind==="ADD" || kind==="UPDATE") await tx.equipmentOrder.update({where:{id:request.id},data:{payload}});
   await tx.equipmentCommand.create({data:{equipmentOrderId:request.id,kind,...(kind==="ADD" || kind==="UPDATE" ? {payload}: {})}});
  },{isolationLevel:"Serializable"});
  revalidatePath("/app/orders/"+id);
  return {};
 } catch {return {error:"Команда не поставлена в очередь. Проверьте состояние заявки, оборудования и ожидающих операций."};}
}
