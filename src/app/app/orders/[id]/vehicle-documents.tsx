"use client";
import { useState } from "react";
import { ActionForm, Submit } from "@/components/form";
import { confirmAlignmentAdjustment } from "../actions";
type Report={id:string;date:string;source:string;parseStatus:string;actualDate:boolean;adjustmentConfirmed:boolean;canConfirm:boolean;rawData?:unknown};
const label=(source:string)=>source==="TECHNOVECTOR"?"Отчёт сход-развала · ТехноВектор":source==="LAUNCH"?"Компьютерная диагностика · LAUNCH":"Диагностический отчёт";
function formatAngle(value: unknown): string {
  if (typeof value !== "number" || !Number.isSafeInteger(value)) return "—";
  const absolute = Math.abs(value);
  return `${value < 0 ? "-" : "+"}${Math.floor(absolute / 60)}°${String(absolute % 60).padStart(2, "0")}'`;
}

function AlignmentMeasurements({ data }: { data: unknown }) {
  if (!data || typeof data !== "object" || !("measurements" in data) || !Array.isArray(data.measurements)) return null;
  const rows = data.measurements.filter((row): row is Record<string, unknown> =>
    Boolean(row && typeof row === "object" && typeof row.name === "string"));
  if (!rows.length) return null;
  return (
    <details className="w-full rounded border p-3">
      <summary className="cursor-pointer font-medium">Измерения сход-развала</summary>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead><tr><th>Параметр</th><th>Мин.</th><th>Макс.</th><th>До</th><th>После</th></tr></thead>
          <tbody>
            {rows.map((row, index) => (
              <tr key={index} className="border-t">
                <td>{row.axle === "FRONT" ? "Передний" : "Задний"} · {String(row.name)}</td>
                <td>{formatAngle(row.min)}</td><td>{formatAngle(row.max)}</td>
                <td className={row.initialEvaluation === "OUT_OF_RANGE" ? "text-red-700" : ""}>{formatAngle(row.initial)}{row.initialEvaluation === "OUT_OF_RANGE" ? " (вне нормы)" : ""}</td>
                <td className={row.finalEvaluation === "OUT_OF_RANGE" ? "text-red-700" : ""}>{formatAngle(row.final)}{row.finalEvaluation === "OUT_OF_RANGE" ? " (вне нормы)" : ""}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="text-xs text-gray-600">Данные извлечены из PDF. Пропущенные измерения обозначены прочерком.</p>
    </details>
  );
}

function DiagnosticCodes({ data }: { data: unknown }) {
  if (!data || typeof data !== "object" || !("rows" in data) || !Array.isArray(data.rows)) return null;
  const rows = data.rows.filter((row): row is { code: string; text: string } =>
    Boolean(row && typeof row === "object" && typeof row.code === "string" && typeof row.text === "string"));
  if (!rows.length) return null;
  return (
    <details className="w-full rounded border p-3">
      <summary className="cursor-pointer font-medium">Коды диагностики ({rows.length})</summary>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead><tr><th className="text-left">Код</th><th className="text-left">Строка отчёта</th></tr></thead>
          <tbody>
            {rows.map((row, index) => (
              <tr key={index} className="border-t">
                <td className="whitespace-nowrap pr-3 font-mono">{row.code}</td>
                <td>{row.text || "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="text-xs text-gray-600">Частичное извлечение из PDF. Повторяющиеся коды сохранены. Полные сведения — в оригинале отчёта.</p>
    </details>
  );
}

export function VehicleDocuments({reports,hasVehicle,orderId}:{reports:Report[];hasVehicle:boolean;orderId:string}){
 const [query,setQuery]=useState("");
 const [source,setSource]=useState("");
 const [from,setFrom]=useState("");
 const [to,setTo]=useState("");
 const filtered=reports.filter(r=>{const date=new Date(r.date);const day=date.toLocaleDateString("sv-SE");return (!source||r.source===source)&&(!from||day>=from)&&(!to||day<=to)&&(label(r.source)+" "+date.toLocaleDateString("ru-RU")).toLowerCase().includes(query.toLowerCase().trim());});
 return <section className="rounded border bg-white p-4 space-y-3">
 <h2 className="font-semibold">Документы по автомобилю</h2>
 {!hasVehicle?<p>Выберите автомобиль в заказ-наряде.</p>:<>
 <div className="flex flex-wrap gap-3"><input aria-label="Поиск документов" placeholder="Поиск по названию или дате" className="rounded border p-2" value={query} onChange={e=>setQuery(e.target.value)}/><select aria-label="Тип отчёта" value={source} onChange={e=>setSource(e.target.value)}><option value="">Все типы</option>{Array.from(new Set(reports.map(r=>r.source))).map(s=><option key={s} value={s}>{label(s)}</option>)}</select><label>С <input type="date" value={from} onChange={e=>setFrom(e.target.value)}/></label><label>По <input type="date" value={to} onChange={e=>setTo(e.target.value)}/></label></div>
 {!filtered.length&&<p>Документы не найдены.</p>}
 {filtered.map(r=><div key={r.id} className="flex flex-wrap items-center gap-3 border-t py-3"><div className="flex-1"><p className="font-medium">{label(r.source)}</p><p className="text-sm">{new Date(r.date).toLocaleString("ru-RU")} · {r.actualDate?"Дата диагностики":"Дата получения"}</p></div><a className="rounded border px-3 py-2" target="_blank" rel="noopener noreferrer" href={`/api/vehicle-documents/${encodeURIComponent(r.id)}`}>Просмотреть / распечатать</a><a className="rounded border px-3 py-2" href={`/api/vehicle-documents/${encodeURIComponent(r.id)}?download=1`}>Скачать PDF</a>{r.source === "TECHNOVECTOR" && (r.adjustmentConfirmed ? <div className="space-y-2"><span className="text-sm font-medium">Регулировка подтверждена</span>{r.canConfirm && <ActionForm action={confirmAlignmentAdjustment.bind(null, orderId)}><input type="hidden" name="documentId" value={r.id}/><input type="hidden" name="operation" value="revoke"/><label className="flex items-center gap-2 text-sm"><input type="checkbox" name="confirmed" required/>Подтверждение было ошибочным</label><Submit>Отменить подтверждение</Submit></ActionForm>}</div> : r.canConfirm ? <ActionForm action={confirmAlignmentAdjustment.bind(null, orderId)}><input type="hidden" name="documentId" value={r.id}/><label className="flex items-center gap-2 text-sm"><input type="checkbox" name="confirmed" required/>Регулировка действительно выполнена</label><Submit>Подтвердить регулировку</Submit></ActionForm> : <span className="text-sm">Регулировка не подтверждена</span>)}{r.source === "TECHNOVECTOR" && <AlignmentMeasurements data={r.rawData}/>} {r.source === "LAUNCH" && <DiagnosticCodes data={r.rawData}/>}</div>)}
 </>}
 </section>;
}
