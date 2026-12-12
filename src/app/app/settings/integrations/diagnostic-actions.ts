"use server";
import {requireSession} from "@/lib/auth";
import {can} from "@/lib/permissions";
import {prisma} from "@/lib/db";
import {encrypt} from "@/lib/crypto";
import {isLocalRuntime} from "@/lib/local-runtime";
import {revalidatePath} from "next/cache";
import { checkDiagnosticMailbox, retryDiagnosticMailIssue } from "@/lib/services/diagnostic-mail";
import {runDiagnosticCycle} from "@/lib/services/diagnostic-cycle";
import {extractPdfText} from "@/lib/services/pdf-text";
import {parseLaunchText} from "@/lib/services/diagnostic-text";
import {createHash} from "node:crypto";
import type {FormState} from "@/lib/actions";

export async function saveDiagnosticMailbox(_:FormState,form:FormData):Promise<FormState>{
 const s=await requireSession();
 if(isLocalRuntime()||s.cloudReadOnly||!can(s.perms,"settings","FULL"))return {error:"Недостаточно прав"};
 const host=String(form.get("host")??"").trim().toLowerCase();
 const login=String(form.get("login")??"").trim();
 const password=String(form.get("password")??"");
 const subjects=String(form.get("subjects")??"").split("\n").map(x=>x.trim()).filter(Boolean);
 const senders=String(form.get("senders")??"").split("\n").map(x=>x.trim().toLowerCase()).filter(Boolean);
 const intervalSeconds=Number(form.get("interval")??60);
 const allowedHosts=(process.env.STO_DIAGNOSTIC_IMAP_HOSTS??"").split(",").map(x=>x.trim().toLowerCase());
 if(!/^[a-z0-9.-]{1,253}$/.test(host)||!host.includes(".")||(allowedHosts.some(Boolean)&&!allowedHosts.includes(host)))return {error:"Укажите допустимое имя IMAP-сервера"};
 if(!login||login.length>254||password.length>1024||!subjects.length||!senders.length||subjects.length>20||senders.length>20||!Number.isInteger(intervalSeconds)||intervalSeconds<60||intervalSeconds>3600)return {error:"Проверьте настройки"};
 try{
  await prisma.$transaction(async tx=>{
   const current=await tx.diagnosticMailbox.findFirst({where:{companyId:s.companyId},orderBy:{id:"asc"}});
   if(!password&&(!current||current.host!==host||current.login!==login))throw new Error("PASSWORD_REQUIRED");
   const changed=current&&(current.host!==host||current.login!==login);
   const data={host,login,intervalSeconds,enabled:form.get("enabled")==="on",...(password?{encryptedPassword:encrypt(password)}:{}),...(changed?{afterUid:BigInt(0),uidValidity:null,lastCheckedAt:null,lastError:null}:{})};
   const mailbox=current?await tx.diagnosticMailbox.update({where:{id:current.id},data}):await tx.diagnosticMailbox.create({data:{...data,companyId:s.companyId,encryptedPassword:encrypt(password)}});
   const source=await tx.diagnosticMailSource.findFirst({where:{mailboxId:mailbox.id,parser:"LAUNCH"}});
   if(source)await tx.diagnosticMailSource.update({where:{id:source.id},data:{subjects,senders}});
   else await tx.diagnosticMailSource.create({data:{mailboxId:mailbox.id,name:"LAUNCH",parser:"LAUNCH",subjects,senders}});
  },{isolationLevel:"Serializable"});
 }catch{return {error:"Не удалось сохранить настройки. Проверьте пароль и доступность почтового ящика."};}
 revalidatePath("/app/settings/integrations");
 return {ok:1};
}

export async function checkDiagnosticConnection(_:FormState,_form:FormData):Promise<FormState>{
 const s=await requireSession();
 if(isLocalRuntime()||s.cloudReadOnly||!can(s.perms,"settings","FULL"))return {error:"Недостаточно прав"};
 return await checkDiagnosticMailbox(s.companyId)?{ok:1}:{error:"Не удалось подключиться к IMAP. Проверьте сервер, логин и пароль приложения."};
}

export async function receiveDiagnosticReports(_:FormState,_form:FormData):Promise<FormState>{
 const s=await requireSession();
 if(isLocalRuntime()||s.cloudReadOnly||!can(s.perms,"settings","FULL"))return {error:"Недостаточно прав"};
 const mailbox=await prisma.diagnosticMailbox.findFirst({where:{companyId:s.companyId,enabled:true},select:{id:true}});
 if(!mailbox)return {error:"Сначала включите получение отчётов"};
 try{
  if(!await runDiagnosticCycle(s.companyId))return {error:"Уже выполняется обработка почты. Повторите немного позже."};
  const result=await prisma.diagnosticMailbox.findFirst({where:{id:mailbox.id,companyId:s.companyId},select:{lastError:true}});
  revalidatePath("/app/settings/integrations");
  return result&&!result.lastError?{ok:1}:{error:"Не удалось получить почту. Проверьте настройки."};
 }catch{return {error:"Ошибка обработки почты"};}
}

export async function attachDiagnosticReport(_:FormState,form:FormData):Promise<FormState>{
 const s=await requireSession();
 if(isLocalRuntime()||s.cloudReadOnly||!can(s.perms,"settings","FULL")||!can(s.perms,"orders","EDIT"))return {error:"Недостаточно прав"};
 const id=String(form.get("inboxId")??"");
 const vehicleId=String(form.get("vehicleId")??"");
 if(!id||!vehicleId||form.get("confirm")!=="on")return {error:"Выберите автомобиль и подтвердите привязку"};
 try{
  await prisma.$transaction(async tx=>{
   const entry=await tx.diagnosticInbox.findFirst({where:{id,companyId:s.companyId,status:{in:["NEEDS_REVIEW","FAILED"]}}});
   const vehicle=await tx.vehicle.findFirst({where:{id:vehicleId,companyId:s.companyId},select:{id:true}});
   if(!entry||!vehicle)throw new Error("NOT_FOUND");
   const document=await tx.vehicleDocument.upsert({where:{companyId_vehicleId_sha256:{companyId:s.companyId,vehicleId,sha256:entry.sha256}},create:{companyId:s.companyId,vehicleId,source:entry.source,pdf:entry.pdf,sha256:entry.sha256,receivedAt:entry.receivedAt,parseStatus:"PENDING"},update:{},select:{id:true}});
   const updated=await tx.diagnosticInbox.updateMany({where:{id,companyId:s.companyId,status:{in:["NEEDS_REVIEW","FAILED"]}},data:{status:"STORED",documentId:document.id,errorCode:null}});
   if(updated.count!==1)throw new Error("CONFLICT");
  },{isolationLevel:"Serializable"});
  revalidatePath("/app/settings/integrations");
  return {ok:1};
 }catch{return {error:"Не удалось привязать отчёт. Обновите журнал и повторите попытку."};}
}

export async function searchDiagnosticVehicles(query:string){
 const s=await requireSession();
 if(isLocalRuntime()||s.cloudReadOnly||!can(s.perms,"settings","FULL")||!can(s.perms,"orders","EDIT"))return [];
 const q=query.trim().slice(0,100);
 if(q.length<2)return [];
 return prisma.vehicle.findMany({where:{companyId:s.companyId,OR:[{vin:{contains:q,mode:"insensitive"}},{plate:{contains:q,mode:"insensitive"}},{make:{contains:q,mode:"insensitive"}},{model:{contains:q,mode:"insensitive"}}]},select:{id:true,vin:true,plate:true,make:true,model:true},orderBy:{id:"asc"},take:30});
}

export async function retryDiagnosticReport(_:FormState,form:FormData):Promise<FormState>{
 const s=await requireSession();
 if(isLocalRuntime()||s.cloudReadOnly||!can(s.perms,"settings","FULL")||!can(s.perms,"orders","EDIT"))return {error:"Недостаточно прав"};
 const id=String(form.get("inboxId")??"");
 try{
  const updated=await prisma.diagnosticInbox.updateMany({where:{id,companyId:s.companyId,status:{in:["FAILED","NEEDS_REVIEW"]}},data:{status:"PENDING",errorCode:null}});
  if(updated.count!==1)return {error:"Отчёт уже обработан или недоступен"};
  revalidatePath("/app/settings/integrations");
  return {ok:1};
 }catch{return {error:"Не удалось поставить отчёт в очередь"};}
}

export async function reparseDiagnosticReport(_:FormState,form:FormData):Promise<FormState>{
 const s=await requireSession();
 if(isLocalRuntime()||s.cloudReadOnly||!can(s.perms,"settings","FULL")||!can(s.perms,"orders","EDIT"))return {error:"Недостаточно прав"};
 const id=String(form.get("inboxId")??"");
 try{
  const entry=await prisma.diagnosticInbox.findFirst({where:{id,companyId:s.companyId,status:"STORED",source:"LAUNCH"},select:{documentId:true}});
  if(!entry?.documentId)return {error:"Документ недоступен"};
  const document=await prisma.vehicleDocument.findFirst({where:{id:entry.documentId,companyId:s.companyId,source:"LAUNCH"},select:{id:true,pdf:true,sha256:true}});
  if(!document||createHash("sha256").update(document.pdf).digest("hex")!==document.sha256)return {error:"Не удалось проверить целостность PDF"};
  const rawText=await extractPdfText(document.pdf);
  const rawData=parseLaunchText(rawText);
  const company=await prisma.company.findUniqueOrThrow({where:{id:s.companyId},select:{utcOffset:true}});
  const performedAt=rawData.localDateTime?new Date(Date.parse(rawData.localDateTime+"Z")-company.utcOffset*60000):null;
  const updated=await prisma.vehicleDocument.updateMany({where:{id:document.id,companyId:s.companyId,sha256:document.sha256},data:{rawText,rawData,performedAt,parseStatus:"PARTIAL",parserVersion:"launch-text-1"}});
  if(updated.count!==1)return {error:"Документ изменился. Повторите попытку"};
  revalidatePath("/app/settings/integrations");
  return {ok:1};
 }catch{return {error:"Не удалось повторно разобрать PDF. Исходный документ сохранён."};}
}

export async function retryDiagnosticMailAction(_: FormState, form: FormData): Promise<FormState> {
  const session = await requireSession();
  if (isLocalRuntime() || session.cloudReadOnly || !can(session.perms, "settings", "FULL")) {
    return { error: "Недостаточно прав" };
  }

  const issueId = String(form.get("issueId") ?? "").trim();
  if (!issueId || issueId.length > 128) {
    return { error: "Некорректный идентификатор письма" };
  }

  try {
    const received = await retryDiagnosticMailIssue(session.companyId, issueId);
    if (!received) {
      return { error: "Не удалось получить PDF повторно. Проверьте исходное письмо и настройки почты." };
    }

    revalidatePath("/app/settings/integrations");
    return { ok: 1 };
  } catch {
    return { error: "Не удалось повторно обработать письмо" };
  }
}

export async function saveAlignmentReminderWork(_: FormState, form: FormData): Promise<FormState> {
  const session = await requireSession();
  if (isLocalRuntime() || session.cloudReadOnly || !can(session.perms, "settings", "FULL")) {
    return { error: "Недостаточно прав" };
  }
  const workId = String(form.get("workId") ?? "").trim();
  try {
    await prisma.$transaction(async (tx) => {
      if (workId) {
        const work = await tx.work.findFirst({
          where: { id: workId, companyId: session.companyId },
          select: { id: true },
        });
        if (!work) throw new Error("WORK_NOT_FOUND");
      }
      await tx.company.update({
        where: { id: session.companyId },
        data: { alignmentReminderWorkId: workId || null },
      });
    }, { isolationLevel: "Serializable" });
  } catch {
    return { error: "Не удалось сохранить работу. Проверьте справочник и повторите попытку." };
  }
  revalidatePath("/app/settings/integrations");
  revalidatePath("/app/orders/[id]", "page");
  return { ok: Date.now() };
}
