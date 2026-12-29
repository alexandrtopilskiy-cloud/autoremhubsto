import {spawn} from "node:child_process";
import {resolve} from "node:path";
import {z} from "zod";
import {prisma} from "@/lib/db";
import {decrypt} from "@/lib/crypto";
import {enqueueDiagnosticPdf} from "./diagnostic-inbox";
import {lockReserve} from "./offline-reserve";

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
  let afterUid=mailbox.afterUid;
  let uidValidity=mailbox.uidValidity;
  for(const line of output.split("\n").filter(Boolean)){
   const message=messageSchema.parse(JSON.parse(line));
   if(uidValidity&&uidValidity!==message.uidValidity)throw new Error("IMAP_UID_CHANGED");
   const errorCode=message.error?"IMAP_MESSAGE_REVIEW":message.source&&!message.pdfs?.length?"IMAP_ATTACHMENT_MISSING":null;
   await prisma.$transaction(async tx=>{
    await lockReserve(tx,companyId);
    const advanced=await tx.diagnosticMailbox.updateMany({where:{id,companyId,enabled:true,afterUid,uidValidity},data:{afterUid:BigInt(message.uid),uidValidity:message.uidValidity,lastCheckedAt:new Date(),lastError:null}});
    if(advanced.count!==1)throw new Error("IMAP_CURSOR_CHANGED");
    if(!errorCode&&message.source)for(const encoded of message.pdfs??[])await enqueueDiagnosticPdf(companyId,message.source,Buffer.from(encoded,"base64"),new Date(),tx);
    if(errorCode)await tx.diagnosticMailIssue.upsert({where:{mailboxId_uidValidity_uid:{mailboxId:id,uidValidity:message.uidValidity,uid:BigInt(message.uid)}},create:{mailboxId:id,uidValidity:message.uidValidity,uid:BigInt(message.uid),errorCode},update:{errorCode}});
   });
   afterUid=BigInt(message.uid);
   uidValidity=message.uidValidity;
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

export async function retryDiagnosticMailIssue(companyId: string, issueId: string): Promise<boolean> {
  const issue = await prisma.diagnosticMailIssue.findFirst({
    where: { id: issueId, mailbox: { companyId, enabled: true } },
    include: { mailbox: { include: { sources: { where: { enabled: true } } } } },
  });
  if (!issue) return false;

  const mailbox = issue.mailbox;
  const allowed = (process.env.STO_DIAGNOSTIC_IMAP_HOSTS ?? "")
    .split(",").map(host => host.trim().toLowerCase()).filter(Boolean);
  if (mailbox.port !== 993 || (allowed.length && !allowed.includes(mailbox.host))) return false;
  if (mailbox.uidValidity !== issue.uidValidity) return false;

  try {
    const output = await readMail({
      host: mailbox.host,
      port: mailbox.port,
      login: mailbox.login,
      password: decrypt(mailbox.encryptedPassword),
      uidValidity: issue.uidValidity,
      retryUid: issue.uid.toString(),
      sources: mailbox.sources.map(({ parser, subjects, senders }) => ({ parser, subjects, senders })),
    });
    const message = messageSchema.parse(JSON.parse(output.trim()));
    if (message.uidValidity !== issue.uidValidity || BigInt(message.uid) !== issue.uid ||
        message.error || !message.source || !message.pdfs?.length) return false;

    const { source, pdfs } = message;
    return await prisma.$transaction(async tx => {
      await lockReserve(tx, companyId);
      const current = await tx.diagnosticMailbox.updateMany({
        where: { id: mailbox.id, companyId, enabled: true, uidValidity: issue.uidValidity },
        data: { enabled: true },
      });
      if (current.count !== 1) return false;
      const removed = await tx.diagnosticMailIssue.deleteMany({
        where: { id: issue.id, mailbox: { companyId, uidValidity: issue.uidValidity } },
      });
      if (removed.count !== 1) return false;
      for (const encoded of pdfs) {
        await enqueueDiagnosticPdf(companyId, source, Buffer.from(encoded, "base64"), new Date(), tx);
      }
      return true;
    });
  } catch {
    return false;
  }
}
