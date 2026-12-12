"use client";
import {useState,useTransition} from "react";
import {ActionForm,Submit} from "@/components/form";
import {attachDiagnosticReport,searchDiagnosticVehicles} from "./diagnostic-actions";
type Vehicle=Awaited<ReturnType<typeof searchDiagnosticVehicles>>[number];
export function DiagnosticAttach({id}:{id:string}){
 const [open,setOpen]=useState(false);
 const [query,setQuery]=useState("");
 const [vehicles,setVehicles]=useState<Vehicle[]>([]);
 const [selected,setSelected]=useState("");
 const [confirmed,setConfirmed]=useState(false);
 const [message,setMessage]=useState("");
 const [pending,start]=useTransition();
 return <div className="mt-2 space-y-2">
 <button type="button" className="rounded border px-2 py-1" onClick={()=>setOpen(!open)}>{open?"Скрыть":"Привязать к автомобилю"}</button>
 {open&&<div className="space-y-2 rounded border p-2">
 <label className="block">VIN, госномер, марка или модель
 <input className="block w-full rounded border p-2" value={query} onChange={e=>{setQuery(e.target.value);setVehicles([]);setSelected("");setConfirmed(false);setMessage("");}} disabled={pending}/></label>
 <button type="button" className="rounded border px-2 py-1" disabled={pending||query.trim().length<2} onClick={()=>{setSelected("");setConfirmed(false);start(async()=>{try{const result=await searchDiagnosticVehicles(query);setVehicles(result);setMessage(result.length? "Выберите автомобиль из списка":"Автомобили не найдены");}catch{setMessage("Ошибка поиска");}});}}>{pending?"Поиск...":"Найти"}</button>
 <p role="status">{message}</p>
 {vehicles.length>0&&<ActionForm action={attachDiagnosticReport} successMessage="Отчёт привязан">
 <input type="hidden" name="inboxId" value={id}/>
 <select className="w-full rounded border p-2" name="vehicleId" required value={selected} onChange={e=>{setSelected(e.target.value);setConfirmed(false);}}>
 <option value="">Выберите автомобиль</option>
 {vehicles.map(v=><option key={v.id} value={v.id}>{[v.make,v.model,v.plate,v.vin].filter(Boolean).join(" · ")}</option>)}
 </select>
 <label className="flex items-center gap-2"><input type="checkbox" name="confirm" required checked={confirmed} disabled={!selected} onChange={e=>setConfirmed(e.target.checked)}/>Подтверждаю, что отчёт относится к выбранному автомобилю</label>
 {selected&&confirmed&&<Submit>Сохранить привязку</Submit>}
 </ActionForm>}
 </div>}
 </div>;
}
