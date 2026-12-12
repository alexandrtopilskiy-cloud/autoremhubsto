import { prisma } from "@/lib/db";
import { UserError } from "@/lib/errors";
import { addWorkFromCatalog, lockEditableOrder } from "./orders";
import { isAlignmentOverdue } from "./alignment-reminder";

export async function addConfiguredAlignmentWork(
  companyId: string, orderId: string, requestedId: string, allowDiscount: boolean, now = new Date(),
): Promise<void> {
  await prisma.$transaction(async tx=>{
   await lockEditableOrder(tx,companyId,orderId);
   const order=await tx.workOrder.findFirst({where:{id:orderId,companyId},select:{vehicleId:true}});
   if(!order?.vehicleId)throw new UserError("Автомобиль не выбран");
   const settings = await tx.company.findUnique({
     where: { id: companyId }, select: { alignmentReminderWorkId: true },
   });
   const refId = settings?.alignmentReminderWorkId;
   if (!refId || refId !== requestedId) throw new UserError("Настройка услуги изменилась. Обновите страницу.");
   const work = await tx.work.findFirst({ where: { id: refId, companyId }, select: { id: true } });
   if (!work) throw new UserError("Настроенная работа удалена из справочника");
   const last=await tx.vehicleDocument.findFirst({where:{companyId,vehicleId:order.vehicleId,source:"TECHNOVECTOR",performedAt:{lte:now},rawData:{path:["adjustmentConfirmed"],equals:true}},orderBy:{performedAt:"desc"},select:{performedAt:true}});
   if(!last?.performedAt||!isAlignmentOverdue(last.performedAt,now))throw new UserError("Напоминание больше не актуально");
   const existing=await tx.workOrderWork.findFirst({where:{orderId,workId:refId},select:{id:true}});
   if(existing)throw new UserError("Эта работа уже добавлена");
   await addWorkFromCatalog(companyId,orderId,{refId,discount:allowDiscount ? undefined : 0},tx);
  });

}
