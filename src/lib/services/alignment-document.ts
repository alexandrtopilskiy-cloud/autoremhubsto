import {createHash} from "node:crypto";
import {prisma} from "@/lib/db";
import {extractPdfText} from "./pdf-text";

export async function extractAlignmentDocument(companyId:string,id:string){
 const doc=await prisma.vehicleDocument.findFirst({where:{id,companyId,source:"TECHNOVECTOR",parseStatus:"PENDING"},select:{pdf:true,sha256:true}});
 if(!doc)return;
 try{
  if(createHash("sha256").update(doc.pdf).digest("hex")!==doc.sha256)throw new Error("INTEGRITY");
  const rawText=await extractPdfText(doc.pdf);
  await prisma.vehicleDocument.updateMany({where:{id,companyId,sha256:doc.sha256,parseStatus:"PENDING"},data:{rawText,parseStatus:rawText.trim()?"PARTIAL":"NEEDS_REVIEW",parserVersion:"technovector-text-1"}});
 }catch{
  await prisma.vehicleDocument.updateMany({where:{id,companyId,sha256:doc.sha256,parseStatus:"PENDING"},data:{parseStatus:"FAILED"}});
 }
}
