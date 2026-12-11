"use client";
import {useState} from "react";
type Report={id:string;date:string;orderId:string};
export function VehicleDocuments({reports,hasVehicle}:{reports:Report[];hasVehicle:boolean}){
 const [query,setQuery]=useState("");
 const [from,setFrom]=useState("");
 const [to,setTo]=useState("");
 const filtered=reports.filter(r=>{const date=new Date(r.date);const day=date.toLocaleDateString("sv-SE");return (!from||day>=from)&&(!to||day<=to)&&("ТехноВектор Сход-развал "+date.toLocaleDateString("ru-RU")).toLowerCase().includes(query.toLowerCase().trim());});
 return <section className="rounded border bg-white p-4 space-y-3">
 <h2 className="font-semibold">Документы по автомобилю</h2>
 {!hasVehicle?<p>Выберите автомобиль в заказ-наряде.</p>:<>
 <div className="flex flex-wrap gap-3"><input aria-label="Поиск документов" placeholder="Поиск по названию или дате" className="rounded border p-2" value={query} onChange={e=>setQuery(e.target.value)}/><label>С <input type="date" value={from} onChange={e=>setFrom(e.target.value)}/></label><label>По <input type="date" value={to} onChange={e=>setTo(e.target.value)}/></label></div>
 {!filtered.length&&<p>Документы не найдены.</p>}
 {filtered.map(r=><div key={r.id} className="flex flex-wrap items-center gap-3 border-t py-3"><div className="flex-1"><p className="font-medium">Отчёт сход-развала · ТехноВектор</p><p className="text-sm">{new Date(r.date).toLocaleString("ru-RU")}</p></div><a className="rounded border px-3 py-2" target="_blank" rel="noopener noreferrer" href={`/api/equipment/report/${encodeURIComponent(r.orderId)}`}>Просмотреть / распечатать</a><a className="rounded border px-3 py-2" href={`/api/equipment/report/${encodeURIComponent(r.orderId)}?download=1`}>Скачать PDF</a></div>)}
 </>}
 </section>;
}
