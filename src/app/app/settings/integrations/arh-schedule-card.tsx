"use client";

import { useEffect, useState } from "react";
import { Card } from "@/components/ui";
import { remoteGroupKey, resolveArhWorkGroup, suggestGroupMappings, type RemoteWorkGroup } from "@/lib/services/arh-schedule-mapping";
import { loadScheduleConfig, loadWorkCatalog, loadGroupCatalog, saveCapabilities, saveMapping, saveGroupMappings } from "./arh-schedule-actions";

type Config = Extract<Awaited<ReturnType<typeof loadScheduleConfig>>, {ok:true}>["data"];
type Page = Extract<Awaited<ReturnType<typeof loadWorkCatalog>>, {ok:true}>["data"];
type Catalog = Extract<Awaited<ReturnType<typeof loadGroupCatalog>>, {ok:true}>["data"];
type GroupRow = ReturnType<typeof suggestGroupMappings>[number];

export function ArhScheduleCard() {
  const [config, setConfig] = useState<Config | null>(null);
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [post, setPost] = useState("");
  const [groups, setGroups] = useState<string[]>([]);
  const [exceptionGroup, setExceptionGroup] = useState("");
  const [page, setPage] = useState<Page | null>(null);
  const [work, setWork] = useState("");
  const [group, setGroup] = useState("");
  const [busy, setBusy] = useState(true);
  const [message, setMessage] = useState("");
  const button = "silver-control rounded-lg px-3 py-2 text-sm";
  const select = "block w-full rounded border p-2 text-sm";

  useEffect(() => {
    let cancelled = false;
    void Promise.allSettled([loadScheduleConfig(), loadGroupCatalog()]).then(([local, remote]) => {
      if (cancelled) return;
      const errors: string[] = [];
      if (local.status === "fulfilled" && local.value.ok) setConfig(local.value.data);
      else errors.push(local.status === "fulfilled" && !local.value.ok ? local.value.error : "Не удалось получить настройки СТО");
      if (remote.status === "fulfilled" && remote.value.ok) setCatalog(remote.value.data);
      else errors.push(remote.status === "fulfilled" && !remote.value.ok ? remote.value.error : "Не удалось получить группы ARH");
      setMessage(errors.join(". "));
      setBusy(false);
    });
    return () => { cancelled = true; };
  }, []);

  async function run(fn: () => Promise<void>) {
    setBusy(true); setMessage("");
    try { await fn(); } catch { setMessage("Не удалось выполнить операцию"); }
    finally { setBusy(false); }
  }
  async function refreshConfig() {
    const r = await loadScheduleConfig();
    if (!r.ok) { setMessage(r.error); return false; }
    setConfig(r.data);
    setGroups(r.data.workplaces.find(p => p.id === post)?.capabilities.map(c => c.workGroupId) ?? []);
    setGroup(r.data.mappings.find(m => m.remoteWorkTypeId === work)?.workGroupId ?? "");
    return true;
  }
  async function refreshAll() {
    const [local, remote] = await Promise.all([loadScheduleConfig(), loadGroupCatalog()]);
    const errors: string[] = [];
    if (local.ok) {
      setConfig(local.data);
      setGroups(local.data.workplaces.find(p => p.id === post)?.capabilities.map(c => c.workGroupId) ?? []);
      setEdits({});
    } else errors.push(local.error);
    if (remote.ok) {
      setCatalog(remote.data);
      setExceptionGroup(""); setPage(null); setWork(""); setGroup("");
    } else errors.push(remote.error);
    setMessage(errors.join(". "));
  }
  async function loadWorks(remote: RemoteWorkGroup, after?: string) {
    const r = await loadWorkCatalog(after, { groupCode: remote.groupCode, groupName: remote.groupName });
    if (!r.ok) { setMessage(r.error); return; }
    setPage(r.data); setWork(""); setGroup("");
  }

  const rows = config && catalog ? suggestGroupMappings(catalog.items, config.groups, config.groupMappings) : [];
  const selected = (row: GroupRow) => edits[remoteGroupKey(row)] ?? row.savedWorkGroupId ?? row.suggestedWorkGroupId ?? "";
  const changes = rows.flatMap(row => {
    const next = selected(row) || null;
    return next === row.savedWorkGroupId ? [] : [{
      groupCode: row.groupCode, groupName: row.groupName, previousWorkGroupId: row.savedWorkGroupId, workGroupId: next,
    }];
  });
  const pending = rows.filter(row => !row.savedWorkGroupId && !row.suggestedWorkGroupId);
  const mapped = rows.filter(row => row.savedWorkGroupId || row.suggestedWorkGroupId);
  const selectedRemote = catalog?.items.find(item => remoteGroupKey(item) === exceptionGroup);
  const selectedWork = page?.items.find(item => item.id === work);
  const effective = config && selectedWork ? resolveArhWorkGroup(selectedWork, config.mappings, config.groupMappings) : null;

  function groupRows(items: GroupRow[]) {
    return <div className="space-y-2">{items.map(row => {
      const key = remoteGroupKey(row);
      const value = selected(row);
      const status = !value ? "Нет соответствия"
        : row.savedWorkGroupId === value ? "Сохранено"
        : row.suggestedWorkGroupId === value ? "Подобрано автоматически"
        : "Не сохранено";
      return <div key={key} className="rounded border border-slate-200 p-2 space-y-1">
        <label className="block text-sm">
          {row.groupName} <span className="text-slate-500">· {row.groupCode}</span>
          <select className={select} value={value} onChange={event => {
            const next = event.target.value;
            setEdits(old => ({ ...old, [key]: next }));
          }}>
            <option value="">Нет соответствия</option>
            {config?.groups.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
          </select>
        </label>
        <p className={value ? "text-xs text-slate-600" : "text-xs text-amber-800"}>{status}</p>
      </div>;
    })}</div>;
  }

  return <Card title="AutoRemHub — настройка расписания">
    {!config && busy && <p role="status" className="text-sm">Загрузка настроек и групп ARH…</p>}
    {(!config || !catalog) && !busy && <button className={button} onClick={() => run(refreshAll)}>Повторить загрузку</button>}
    {config && <fieldset disabled={busy} className="space-y-3">
      <label className="block text-sm">Рабочий пост
        <select className={select} value={post} onChange={event => {
          const value = event.target.value; setPost(value);
          setGroups(config.workplaces.find(item => item.id === value)?.capabilities.map(item => item.workGroupId) ?? []);
        }}>
          <option value="">Выберите пост</option>
          {config.workplaces.map(item => <option key={item.id} value={item.id}>{item.name}{item.active ? "" : " (неактивен)"}</option>)}
        </select>
      </label>
      {post && <div className="space-y-2">
        {!config.groups.length && <p className="text-sm">Создайте группы работ в справочнике СТО.</p>}
        {config.groups.map(item => <label key={item.id} className="flex gap-2 text-sm">
          <input type="checkbox" checked={groups.includes(item.id)} onChange={event => {
            const checked = event.target.checked;
            setGroups(old => checked ? [...old, item.id] : old.filter(id => id !== item.id));
          }}/>{item.name}
        </label>)}
        <button className={button} onClick={() => run(async () => {
          const r = await saveCapabilities({ workplaceId: post, workGroupIds: groups });
          if (!r.ok) { setMessage(r.error); return; }
          if (await refreshConfig()) setMessage("Специализация сохранена");
        })}>Сохранить специализацию</button>
      </div>}
      <hr/>
      <h3 className="font-medium text-sm">Соответствия групп ARH и СТО</h3>
      {!catalog && <p className="text-sm text-slate-600">Сохранённые настройки не меняются, если справочник ARH недоступен.</p>}
      {catalog && <>
        <p className="text-sm">Сохранено: {rows.filter(row => row.savedWorkGroupId).length} из {rows.length}. Совпадающие названия подобраны автоматически.</p>
        {!!pending.length && <section className="space-y-2">
          <h4 className="text-sm font-medium">Требуют настройки ({pending.length})</h4>
          {groupRows(pending)}
        </section>}
        {!!mapped.length && <details>
          <summary className="cursor-pointer text-sm text-blue-700">Подобранные и сохранённые группы ({mapped.length})</summary>
          <div className="mt-2">{groupRows(mapped)}</div>
        </details>}
        {!rows.length && <p className="text-sm">В справочнике ARH нет активных групп работ.</p>}
        <div className="flex flex-wrap gap-2">
          {changes.length > 0 && <button className={button} onClick={() => run(async () => {
            const r = await saveGroupMappings({ connectionId: catalog.connectionId, changes });
            if (!r.ok) { setMessage(r.error); return; }
            if (await refreshConfig()) { setEdits({}); setMessage("Соответствия групп сохранены"); }
          })}>Сохранить соответствия ({changes.length})</button>}
          <button className={button} onClick={() => run(refreshAll)}>Обновить справочник и настройки</button>
        </div>
        <details className="space-y-2">
          <summary className="cursor-pointer text-sm text-blue-700">Индивидуальные соответствия работ ({config.mappings.length})</summary>
          <p className="text-sm">Исключение имеет приоритет над группой. Без исключения работа наследует соответствие группы ARH.</p>
          <label className="block text-sm">Группа ARH
            <select className={select} value={exceptionGroup} onChange={event => {
              const value = event.target.value;
              setExceptionGroup(value); setPage(null); setWork(""); setGroup("");
              const remote = catalog.items.find(item => remoteGroupKey(item) === value);
              if (remote) void run(() => loadWorks(remote));
            }}>
              <option value="">Выберите группу</option>
              {catalog.items.map(item => <option key={remoteGroupKey(item)} value={remoteGroupKey(item)}>{item.groupName} · {item.groupCode}</option>)}
            </select>
          </label>
          {selectedRemote && !page && <button className={button} onClick={() => run(() => loadWorks(selectedRemote))}>Повторить получение работ</button>}
          {page && <>
            <label className="block text-sm">Вид работы ARH
              <select className={select} value={work} onChange={event => {
                const value = event.target.value; setWork(value);
                setGroup(config.mappings.find(mapping => mapping.remoteWorkTypeId === value)?.workGroupId ?? "");
              }}>
                <option value="">Выберите работу</option>
                {page.items.map(item => <option key={item.id} value={item.id}>{item.code} · {item.name}</option>)}
              </select>
            </label>
            {page.nextCursor && selectedRemote && <button className={button} onClick={() => run(() => loadWorks(selectedRemote, page.nextCursor!))}>Следующая страница</button>}
            {work && <>
              <p className="text-sm">Действующее соответствие: {config.groups.find(item => item.id === effective)?.name ?? "Не настроено"}</p>
              <label className="block text-sm">Исключение для работы
                <select className={select} value={group} onChange={event => setGroup(event.target.value)}>
                  <option value="">Наследовать группу ARH</option>
                  {config.groups.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
                </select>
              </label>
              <button className={button} onClick={() => run(async () => {
                const r = await saveMapping({ remoteWorkTypeId: work, workGroupId: group || null });
                if (!r.ok) { setMessage(r.error); return; }
                if (await refreshConfig()) setMessage("Индивидуальное соответствие сохранено");
              })}>Сохранить исключение</button>
            </>}
          </>}
        </details>
      </>}
    </fieldset>}
    {message && <p role="status" className="mt-2 text-sm">{message}</p>}
  </Card>;
}
