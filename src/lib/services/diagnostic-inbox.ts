import {createHash} from "node:crypto";
import type { Prisma } from "@prisma/client";
import {prisma} from "@/lib/db";
import {ingestLaunchPdf} from "./diagnostic-ingest";

export async function enqueueDiagnosticPdf(companyId:string,source:string,pdf:Uint8Array,receivedAt=new Date(),db:Pick<Prisma.TransactionClient,"diagnosticInbox">=prisma){
 if(pdf.byteLength>24*1024*1024||Buffer.from(pdf.subarray(0,5)).toString()!=="%PDF-")throw new Error("INVALID_PDF");
 const sha256=createHash("sha256").update(pdf).digest("hex");
 return db.diagnosticInbox.upsert({where:{companyId_sha256:{companyId,sha256}},create:{companyId,source,sha256,pdf:new Uint8Array(pdf),receivedAt},update:{},select:{id:true,status:true}});
}

export async function processDiagnosticInbox(companyId:string,id:string){
 const entry=await prisma.diagnosticInbox.findFirst({where:{id,companyId}});
 if(!entry)throw new Error("INBOX_NOT_FOUND");
 if(entry.status==="STORED")return {status:entry.status,documentId:entry.documentId};
 if(entry.source!=="LAUNCH"){
  await prisma.diagnosticInbox.updateMany({where:{id,companyId,status:{not:"STORED"}},data:{status:"NEEDS_REVIEW",errorCode:"UNSUPPORTED_SOURCE"}});
  return {status:"NEEDS_REVIEW"};
 }
 try{
  const result=await ingestLaunchPdf(companyId,entry.pdf,entry.receivedAt);
  if(result.status==="UNMATCHED_VIN"){
   await prisma.diagnosticInbox.updateMany({where:{id,companyId,status:{not:"STORED"}},data:{status:"NEEDS_REVIEW",errorCode:"UNMATCHED_VIN"}});
   return {status:"NEEDS_REVIEW"};
  }
  await prisma.diagnosticInbox.updateMany({where:{id,companyId},data:{status:"STORED",documentId:result.id,errorCode:null}});
  return {status:"STORED",documentId:result.id};
 }catch{
  await prisma.diagnosticInbox.updateMany({where:{id,companyId,status:{not:"STORED"}},data:{status:"FAILED",errorCode:"PROCESSING_FAILED"}});
  return {status:"FAILED"};
 }
}
