"use client";
import {useState,useTransition} from "react";
import {useRouter} from "next/navigation";
import {queueAlignment} from "../equipment-actions";

export function EquipmentPanel({id,status,command,editable,enabled,hasReport}:{id:string;status:string|null;command:{kind:string;status:string;errorCode:string|null}|null;editable:boolean;enabled:boolean;hasReport:boolean}){
 const router=useRouter();
 const [pending,start]=useTransition();
 const [error,setError]=useState("");
 const busy=command && ["PENDING","LEASED","NEEDS_REVIEW"].includes(command.status);
 const labels:Record<string,string>={PENDING:"Ожидает отправки",SENT:"На стенде",WITHDRAWN:"Отозвана",COMPLETED:"Отчёт получен",NEEDS_REVIEW:"Требуется проверка"};
 function act(kind:"ADD"|"UPDATE"|"REMOVE"|"REPORT"){
  if(kind==="REMOVE"&&!window.confirm("Отозвать заявку со стенда?"))return;
  start(async()=>{try{const r=await queueAlignment(id,kind);setError(r.error??"");router.refresh();}catch{setError("Ошибка подключения");}});
 }
 const style="rounded border px-3 py-2 text-sm disabled:opacity-50";
 return <section className="rounded border p-3 space-y-2">
  <h3 className="font-medium">Сход-развал · ТехноВектор</h3>
  <p>Заявка: {status ? labels[status]??status : "Не создана"}</p>
  {command && <p className="text-sm">Последняя команда: {command.kind} / {command.status} {command.errorCode??""}</p>}
  {!enabled && <p>Оборудование отключено.</p>}
  {hasReport && <div className="space-y-2"><p>Отчёт сохранён в базе данных.</p><div className="flex flex-wrap gap-2"><a className={style} href={`/api/equipment/report/${encodeURIComponent(id)}`} target="_blank" rel="noopener noreferrer">Открыть отчёт / печать</a><a className={style} href={`/api/equipment/report/${encodeURIComponent(id)}?download=1`}>Скачать PDF</a></div></div>}
  <div className="flex flex-wrap gap-2">
   {editable&&enabled&&(!status||["PENDING","WITHDRAWN"].includes(status))&&<button className={style} disabled={pending||!!busy} onClick={()=>act("ADD")}>Отправить на стенд</button>}
   {editable&&enabled&&status==="SENT"&&<>
    <button className={style} disabled={pending||!!busy} onClick={()=>act("UPDATE")}>Обновить заявку</button>
    <button className={style} disabled={pending||!!busy} onClick={()=>act("REMOVE")}>Отозвать</button>
    <button className={style} disabled={pending||!!busy} onClick={()=>act("REPORT")}>Получить отчёт</button>
   </>}
   <button className={style} onClick={()=>router.refresh()}>Обновить статус</button>
  </div>
  {error&&<p role="alert" className="text-red-600">{error}</p>}
 </section>;
}
