import {createHash} from "node:crypto";
import {prisma} from "@/lib/db";
import {extractPdfText} from "./pdf-text";
import {parseLaunchText} from "./diagnostic-text";

export async function ingestLaunchPdf(companyId:string,pdf:Uint8Array,receivedAt=new Date()){
 const sha256=createHash("sha256").update(pdf).digest("hex");
 const rawText=await extractPdfText(pdf);
 const rawData=parseLaunchText(rawText);
 if(!rawData.vin)return {status:"UNMATCHED_VIN" as const};
 const vin=rawData.vin;
 return prisma.$transaction(async tx=>{
  const company=await tx.company.findUniqueOrThrow({where:{id:companyId},select:{utcOffset:true}});
  const vehicles=await tx.vehicle.findMany({where:{companyId,vin:{equals:vin,mode:"insensitive"}},select:{id:true},take:2});
  if(vehicles.length!==1)return {status:"UNMATCHED_VIN" as const};
  const vehicleId=vehicles[0].id;
  const existing=await tx.vehicleDocument.findUnique({where:{companyId_vehicleId_sha256:{companyId,vehicleId,sha256}},select:{id:true}});
  if(existing)return {status:"DUPLICATE" as const,id:existing.id};
  const performedAt=rawData.localDateTime?new Date(Date.parse(rawData.localDateTime+"Z")-company.utcOffset*60000):null;
  const orders=performedAt&&performedAt<=receivedAt?await tx.workOrder.findMany({where:{companyId,vehicleId,acceptedAt:{lte:performedAt},closedAt:null,status:{not:"POSTED"}},select:{id:true},take:2}):[];
  const document=await tx.vehicleDocument.upsert({where:{companyId_vehicleId_sha256:{companyId,vehicleId,sha256}},create:{companyId,vehicleId,workOrderId:orders.length===1?orders[0].id:null,source:"LAUNCH",performedAt,receivedAt,pdf:new Uint8Array(pdf),sha256,rawText,rawData,parseStatus:"PARTIAL",parserVersion:"launch-text-1"},update:{},select:{id:true}});
  return {status:"STORED" as const,id:document.id};
 },{isolationLevel:"Serializable"});
}
