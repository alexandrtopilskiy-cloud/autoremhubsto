"use client";

import { useState } from "react";
import { Card } from "@/components/ui";
import { loadScheduleConfig, loadWorkCatalog, saveCapabilities, saveMapping } from "./arh-schedule-actions";

type Config = Extract<Awaited<ReturnType<typeof loadScheduleConfig>>, {ok:true}>["data"];
type Page = Extract<Awaited<ReturnType<typeof loadWorkCatalog>>, {ok:true}>["data"];

export function ArhScheduleCard() {
  const [config, setConfig] = useState<Config | null>(null);
  const [page, setPage] = useState<Page | null>(null);
  const [post, setPost] = useState("");
  const [groups, setGroups] = useState<string[]>([]);
  const [work, setWork] = useState("");
  const [group, setGroup] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const button = "silver-control rounded-lg px-3 py-2 text-sm";
  async function run(fn: () => Promise<void>) {
    setBusy(true); setMessage("");
    try { await fn(); } catch { setMessage("Не удалось выполнить операцию"); }
    finally { setBusy(false); }
  }
  async function refresh() {
    const r = await loadScheduleConfig();
    if (!r.ok) { setMessage(r.error); return false; }
    setConfig(r.data);
    setGroups(r.data.workplaces.find(p => p.id === post)?.capabilities.map(c => c.workGroupId) ?? []);
    setGroup(r.data.mappings.find(m => m.remoteWorkTypeId === work)?.workGroupId ?? "");
    return true;
  }
  async function catalog(after?: string) {
    const r = await loadWorkCatalog(after);
    if (!r.ok) { setMessage(r.error); return; }
    setPage(r.data); setWork(""); setGroup("");
  }
  return <Card title="AutoRemHub — настройка расписания">
    <p className="mb-3 text-sm">Укажите специализации постов и соответствия работ ARH. Настройка пока не включает бронирование.</p>
    <button className={button} disabled={busy} onClick={() => run(async () => { await refresh(); })}>Загрузить настройки</button>
    {config && <fieldset disabled={busy} className="mt-3 space-y-3">
      <label className="block text-sm">Рабочий пост
        <select className="block w-full rounded border p-2" value={post} onChange={e => {
          const value = e.target.value; setPost(value);
          setGroups(config.workplaces.find(p => p.id === value)?.capabilities.map(c => c.workGroupId) ?? []);
        }}>
          <option value="">Выберите пост</option>
          {config.workplaces.map(p => <option key={p.id} value={p.id}>{p.name}{p.active ? "" : " (неактивен)"}</option>)}
        </select>
      </label>
      {post && <div className="space-y-2">
        {!config.groups.length && <p className="text-sm">Создайте группы работ в справочнике СТО.</p>}
        {config.groups.map(g => <label key={g.id} className="flex gap-2 text-sm">
          <input type="checkbox" checked={groups.includes(g.id)} onChange={e => setGroups(old => e.target.checked ? [...old,g.id] : old.filter(id => id !== g.id))}/>{g.name}
        </label>)}
        <button className={button} onClick={() => run(async () => {
          const r = await saveCapabilities({workplaceId:post, workGroupIds:groups});
          if (!r.ok) { setMessage(r.error); return; }
          if (await refresh()) setMessage("Специализация сохранена");
        })}>Сохранить специализацию</button>
      </div>}
      <hr/>
      <p className="text-sm">Сопоставление справочников</p>
      <button className={button} onClick={() => run(() => catalog())}>Загрузить справочник ARH</button>
      {page && <>
        <label className="block text-sm">Вид работы ARH
          <select className="block w-full rounded border p-2" value={work} onChange={e => {
            const value=e.target.value; setWork(value);
            setGroup(config.mappings.find(m=>m.remoteWorkTypeId===value)?.workGroupId ?? "");
          }}>
            <option value="">Выберите работу</option>
            {page.items.map(w => <option key={w.id} value={w.id}>{w.groupName} · {w.code} · {w.name}</option>)}
          </select>
        </label>
        {page.nextCursor && <button className={button} onClick={() => run(() => catalog(page.nextCursor!))}>Следующая страница</button>}
        {work && <>
          <label className="block text-sm">Группа работ СТО
            <select className="block w-full rounded border p-2" value={group} onChange={e=>setGroup(e.target.value)}>
              <option value="">Нет соответствия</option>
              {config.groups.map(g=><option key={g.id} value={g.id}>{g.name}</option>)}
            </select>
          </label>
          <button className={button} onClick={() => run(async () => {
            const r=await saveMapping({remoteWorkTypeId:work,workGroupId:group || null});
            if (!r.ok) {setMessage(r.error);return;}
            if(await refresh()) setMessage("Соответствие сохранено");
          })}>Сохранить соответствие</button>
        </>}
      </>}
      <p className="text-sm">Настроено соответствий: {config.mappings.length}</p>
    </fieldset>}
    {message && <p role="status" className="mt-2 text-sm">{message}</p>}
  </Card>;
}
