import {spawn} from "node:child_process";
import {resolve} from "node:path";
import {z} from "zod";
import {prisma} from "@/lib/db";
import {decrypt} from "@/lib/crypto";
import {enqueueDiagnosticPdf} from "./diagnostic-inbox";

const messageSchema=z.object({uid:z.number().int().positive(),uidValidity:z.string().regex(/^\d+$/),source:z.string().nullable().optional(),pdfs:z.array(z.string()).optional(),error:z.string().optional()});
async function readMail(config:object):Promise<string>{
 return new Promise((resolveOutput,reject)=>{
  const child=spawn("python3",[resolve(process.cwd(),"scripts/diagnostic-imap.py")],{shell:false,stdio:["pipe","pipe","pipe"]});
  const chunks:Buffer[]=[];let bytes=0;let done=false;
  const finish=(error?:Error)=>{if(done)return;done=true;clearTimeout(timer);if(error){child.kill("SIGKILL");reject(error);}else resolveOutput(Buffer.concat(chunks).toString("utf8"));};
  const timer=setTimeout(()=>finish(new Error("IMAP_TIMEOUT")),90000);
  child.stdout.on("data",(chunk:Buffer)=>{bytes+=chunk.length;if(bytes>52*1024*1024)finish(new Error("IMAP_OUTPUT_LIMIT"));else chunks.push(chunk);});
  child.stderr.resume();
  child.on("error",()=>finish(new Error("IMAP_RUNTIME_FAILED")));
  child.stdin.on("error",()=>finish(new Error("IMAP_INPUT_FAILED")));
  child.on("close",code=>finish(code===0?undefined:new Error("IMAP_READ_FAILED")));
  child.stdin.end(JSON.stringify(config));
 });
}
export async function pollDiagnosticMailbox(companyId:string,id:string){
 const mailbox=await prisma.diagnosticMailbox.findFirst({where:{id,companyId,enabled:true},include:{sources:{where:{enabled:true}}}});
 if(!mailbox)return {status:"DISABLED"};
 try{
  const allowed=(process.env.STO_DIAGNOSTIC_IMAP_HOSTS??"").split(",").map(x=>x.trim().toLowerCase());
  if(mailbox.port!==993||(allowed.some(Boolean)&&!allowed.includes(mailbox.host)))throw new Error("IMAP_HOST_DENIED");
  const output=await readMail({host:mailbox.host,port:mailbox.port,login:mailbox.login,password:decrypt(mailbox.encryptedPassword),afterUid:mailbox.afterUid.toString(),uidValidity:mailbox.uidValidity,sources:mailbox.sources.map(s=>({parser:s.parser,subjects:s.subjects,senders:s.senders}))});
  for(const line of output.split("\n").filter(Boolean)){
   const message=messageSchema.parse(JSON.parse(line));
   if(mailbox.uidValidity&&mailbox.uidValidity!==message.uidValidity)throw new Error("IMAP_UID_CHANGED");
   const errorCode=message.error?"IMAP_MESSAGE_REVIEW":message.source&&!message.pdfs?.length?"IMAP_ATTACHMENT_MISSING":null;
   if(!errorCode&&message.source)for(const encoded of message.pdfs??[])await enqueueDiagnosticPdf(companyId,message.source,Buffer.from(encoded,"base64"));
   await prisma.$transaction(async tx=>{
    const advanced=await tx.diagnosticMailbox.updateMany({where:{id,companyId,enabled:true,afterUid:mailbox.afterUid,uidValidity:mailbox.uidValidity},data:{afterUid:BigInt(message.uid),uidValidity:message.uidValidity,lastCheckedAt:new Date(),lastError:null}});
    if(advanced.count!==1)throw new Error("IMAP_CURSOR_CHANGED");
    if(errorCode)await tx.diagnosticMailIssue.upsert({where:{mailboxId_uidValidity_uid:{mailboxId:id,uidValidity:message.uidValidity,uid:BigInt(message.uid)}},create:{mailboxId:id,uidValidity:message.uidValidity,uid:BigInt(message.uid),errorCode},update:{errorCode}});
   });
  }
  await prisma.diagnosticMailbox.updateMany({where:{id,companyId},data:{lastCheckedAt:new Date(),lastError:null}});
  return {status:"OK"};
 }catch{
  await prisma.diagnosticMailbox.updateMany({where:{id,companyId},data:{lastCheckedAt:new Date(),lastError:"IMAP_PROCESSING_FAILED"}});
  return {status:"FAILED"};
 }
}

export async function checkDiagnosticMailbox(companyId:string){
 const mailbox=await prisma.diagnosticMailbox.findFirst({where:{companyId},orderBy:{id:"asc"}});
 if(!mailbox)return false;
 const allowed=(process.env.STO_DIAGNOSTIC_IMAP_HOSTS??"").split(",").map(x=>x.trim().toLowerCase());
 if((allowed.some(Boolean)&&!allowed.includes(mailbox.host))||mailbox.port!==993)return false;
 try{return (await readMail({host:mailbox.host,port:mailbox.port,login:mailbox.login,password:decrypt(mailbox.encryptedPassword),checkOnly:true})).trim()==="OK";}
 catch{return false;}
}
