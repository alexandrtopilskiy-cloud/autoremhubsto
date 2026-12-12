"use client";
import {useEffect,useRef,useState,useTransition} from "react";
import {useRouter} from "next/navigation";
import {queueAlignment} from "../equipment-actions";

type Kind = "ADD"|"UPDATE"|"REMOVE"|"REPORT";
const progress:Record<string,string>={ADD:"Отправляем заявку",UPDATE:"Передаём изменения",REMOVE:"Отзываем заявку",REPORT:"Проверяем наличие отчёта"};
export function EquipmentPanel({id,status,command,editable,enabled,hasReport,lastSeen}:{id:string;status:string|null;command:{kind:string;status:string;errorCode:string|null}|null;editable:boolean;enabled:boolean;hasReport:boolean;lastSeen:string|null}){
 const router=useRouter();
 const previous=useRef({status,hasReport});
 const [notice,setNotice]=useState("");
 useEffect(()=>{
  const old=previous.current;
  previous.current={status,hasReport};
  if(hasReport&&!old.hasReport)setNotice("Отчёт сход-развала получен и сохранён.");
  else if(status==="SENT"&&old.status!=="SENT")setNotice("Заявка успешно передана на стенд.");
 },[status,hasReport]);
 useEffect(()=>{if(!notice)return;const timer=window.setTimeout(()=>setNotice(""),8000);return()=>window.clearTimeout(timer);},[notice]);
 const [pending,start]=useTransition();
 const [refreshing,refresh]=useTransition();
 const [error,setError]=useState("");
 const [requested,setRequested]=useState<Kind|null>(null);
 const [now,setNow]=useState(0);
 const [deadline,setDeadline]=useState(0);
 const active=!!command&&["PENDING","LEASED"].includes(command.status);
 const review=command?.status==="NEEDS_REVIEW"||status==="NEEDS_REVIEW";
 const offline=!!now&&(!lastSeen||now-Date.parse(lastSeen)>90000);
 const waiting=!!requested&&now<deadline;
 const busy=pending||active||waiting||review;
 useEffect(()=>{const tick=()=>setNow(Date.now());tick();const timer=window.setInterval(tick,1000);return()=>window.clearInterval(timer);},[]);
 useEffect(()=>{if(hasReport||!status||status==="WITHDRAWN"&&!active&&!requested)return;const timer=window.setInterval(()=>refresh(()=>router.refresh()),5000);return()=>window.clearInterval(timer);},[router,status,hasReport,active,requested]);
 function act(kind:Kind){
  if(kind==="REMOVE"&&!window.confirm("Отозвать заявку? Заказ-наряд останется без изменений."))return;
  setError("");setRequested(kind);setDeadline(Date.now()+45000);
  start(async()=>{try{const r=await queueAlignment(id,kind);if(r.error){setError(r.error);setRequested(null);}router.refresh();}catch{setError("Не удалось отправить запрос. Проверьте связь.");setRequested(null);}});
 }
 const style="rounded border px-2.5 py-1.5 text-sm disabled:opacity-50";
 const cancelUnsent=status==="PENDING"&&command?.kind==="ADD"&&command.status==="PENDING";
 const reportPending=command?.kind==="REPORT"&&active;
 const message=hasReport?"Отчёт получен":review?"Требуется проверка результата операции":status==="WITHDRAWN"?"Заявка отозвана":status==="SENT"?"Заявка на стенде — ожидается отчёт":status==="PENDING"?"Заявка ожидает отправки":"Заявка не создана";
 return <section className="flex flex-wrap items-center justify-end gap-x-3 gap-y-1 text-sm">
  {notice&&<div role="status" className="fixed bottom-5 right-5 z-50 max-w-sm rounded-lg border border-green-200 bg-white p-4 text-green-800 shadow-lg">{notice}<button className="ml-3" aria-label="Закрыть уведомление" onClick={()=>setNotice("")}>×</button></div>}
  <h3 className="font-medium whitespace-nowrap">Сход-развал · ТехноВектор</h3>
  <p className={hasReport?"font-medium text-green-700":"font-medium"}>{message}</p>
  {status==="SENT"&&!hasReport&&<p className="basis-full text-right text-xs text-slate-600">Мастер выбирает заявку на стенде, выполняет регулировку и нажимает «Завершить работу с клиентом». Отчёт загрузится автоматически.</p>}
  {!enabled&&<p>Оборудование отключено.</p>}
  {enabled&&status&&!hasReport&&offline&&<p className="text-amber-700">Нет свежих данных от агента. Ожидающие команды будут обработаны после восстановления связи.</p>}
  {(pending||active||waiting)&&!hasReport&&<p role="status" className="flex items-center gap-2 text-sm"><span className="inline-block h-4 w-4 animate-spin rounded-full border-2 border-current border-r-transparent"/>{progress[active?command!.kind:requested??""]??"Ожидаем ответ"}… {active&&command?.status==="PENDING"?"В очереди.":"Ожидаем подтверждение."}</p>}
  {requested&&!waiting&&!pending&&active&&<p role="status">Ответ пока не получен. Команда остаётся в очереди; повторять её не нужно.</p>}
  {command?.status==="FAILED"&&command.errorCode==="REPORT_NOT_READY"&&!hasReport&&<p role="status">Отчёт пока не сформирован. Проверка продолжится автоматически.</p>}
  {command?.status==="FAILED"&&!["REPORT_NOT_READY","CANCELLED"].includes(command.errorCode??"")&&<p role="alert" className="text-red-600">Операция не выполнена. Проверьте подключение оборудования.</p>}
  {command?.status==="SUCCEEDED"&&command.kind==="UPDATE"&&<p role="status">Изменения переданы на стенд.</p>}
  {hasReport&&<div className="flex flex-wrap gap-2"><a className={style} href={`/api/equipment/report/${encodeURIComponent(id)}`} target="_blank" rel="noopener noreferrer">Просмотреть / распечатать</a><a className={style} href={`/api/equipment/report/${encodeURIComponent(id)}?download=1`}>Скачать PDF</a></div>}
  <div className="flex flex-wrap gap-2 empty:hidden">
   {editable&&enabled&&(!status||["PENDING","WITHDRAWN"].includes(status))&&<button className={style} disabled={busy} onClick={()=>act("ADD")}>Отправить на стенд</button>}
   {editable&&cancelUnsent&&<button className={style} disabled={pending} onClick={()=>act("REMOVE")}>Отменить отправку</button>}
   {editable&&enabled&&status==="SENT"&&!hasReport&&<>
    <button className={style} disabled={busy&&!reportPending||pending||command?.status==="LEASED"} onClick={()=>act("UPDATE")}>Обновить заявку</button>
    <button className={style} disabled={busy&&!reportPending||pending||command?.status==="LEASED"} onClick={()=>act("REMOVE")}>Отозвать заявку</button>
    <button className={style} disabled={busy} onClick={()=>act("REPORT")}>Проверить наличие отчёта</button>
   </>}
  </div>
  {refreshing&&<p className="text-xs text-slate-500">Обновляем данные…</p>}
  {error&&<p role="alert" className="text-red-600">{error}</p>}
 </section>;
}
