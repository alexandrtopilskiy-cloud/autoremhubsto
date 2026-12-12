import {prisma} from "@/lib/db";
import {pollDiagnosticMailbox} from "./diagnostic-mail";
import {processDiagnosticInbox} from "./diagnostic-inbox";

import {alignmentPendingFilter, extractAlignmentDocument} from "./alignment-document";

let running=false;
export async function runDiagnosticCycle(companyId?:string){
 if(running)return false;
 running=true;
 try{
  const now=Date.now();
  const mailboxes=await prisma.diagnosticMailbox.findMany({where:{enabled:true,...(companyId?{companyId}:{})},select:{id:true,companyId:true,lastCheckedAt:true,intervalSeconds:true}});
  for(const mailbox of mailboxes){
   if(!companyId&&mailbox.lastCheckedAt&&now-mailbox.lastCheckedAt.getTime()<Math.max(60,mailbox.intervalSeconds)*1000)continue;
   try{await pollDiagnosticMailbox(mailbox.companyId,mailbox.id);}
   catch{console.error("DIAGNOSTIC_MAIL_CYCLE_FAILED");}
  }
  const entries=await prisma.diagnosticInbox.findMany({where:{status:"PENDING",...(companyId?{companyId}:{})},orderBy:{receivedAt:"asc"},take:20,select:{id:true,companyId:true}});
  for(const entry of entries){
   try{await processDiagnosticInbox(entry.companyId,entry.id);}
   catch{console.error("DIAGNOSTIC_INBOX_CYCLE_FAILED");}
  }
  const alignment=await prisma.vehicleDocument.findMany({where:{source:"TECHNOVECTOR",...alignmentPendingFilter,...(companyId?{companyId}:{})},orderBy:{receivedAt:"asc"},take:10,select:{id:true,companyId:true}});
  for(const doc of alignment){
   try{await extractAlignmentDocument(doc.companyId,doc.id);}
   catch{console.error("ALIGNMENT_DOCUMENT_CYCLE_FAILED");}
  }
  return true;
 }finally{running=false;}
}
