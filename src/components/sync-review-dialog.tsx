"use client";

import { useEffect, useRef, useState } from "react";
import type { Side, SyncReview } from "@/lib/services/sync-review";
import { resolveSyncReview } from "@/app/app/sync-review-action";

export function SyncReviewDialog({ review }: { review: SyncReview }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [picked, setPicked] = useState<Record<number, Side>>({});
  const [error, setError] = useState("");
  const [sending, setSending] = useState(false);
  const [saved, setSaved] = useState(false);
  const ready = review.issues.every((_, index) => !!picked[index]);
  const waiting = saved || !!review.choices;
  useEffect(() => {
    const node = dialog.current;
    if (node && !waiting) node.showModal();
    return () => node?.close();
  }, [waiting]);

  async function submit() {
    if (!ready || sending || waiting) return;
    setSending(true);
    setError("");
    try {
      const result = await resolveSyncReview({ revision: review.revision, choices: review.issues.map((_, i) => picked[i]) });
      if (result.error) setError(result.error);
      else setSaved(true);
    } catch {
      setError("Нет подтверждения от сервера. Проверьте соединение и повторите попытку.");
    } finally { setSending(false); }
  }

  return (
    <div className="mb-3 rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-950">
      {waiting ? <p role="status">Решение принято. Оставьте программу на резервном ПК открытой до завершения сверки.</p> :
        <button type="button" className="font-semibold underline" onClick={() => dialog.current?.showModal()}>
          Разрешить конфликты синхронизации ({review.issues.length})
        </button>}
      <dialog ref={dialog} aria-labelledby="sync-title"
        className="m-auto max-h-[88vh] w-[min(94vw,48rem)] rounded-2xl bg-white text-slate-900 shadow-xl backdrop:bg-slate-900/45">
        <div className="sticky top-0 border-b bg-white px-6 py-4">
          <h2 id="sync-title" className="text-xl font-semibold">Сверка с резервным ПК</h2>
          <p className="mt-1 text-slate-600">Данные без конфликтов объединятся автоматически. Редактирование откроется после сверки с ПК.</p>
          {review.issues.some(issue => issue.localOnly) &&
            <p className="mt-2 text-amber-800">Если вариант «Сайт» недоступен, текущая версия программы позволяет сохранить прежний номер только за ПК. Для выбора любой стороны обновите программу, сохранив папку базы.</p>}
        </div>
        <div className="space-y-5 px-6 py-4">
          {review.issues.map((issue, i) => (
            <fieldset key={i} className="min-w-0">
              <legend className="font-semibold">{i+1}. {issue.title}</legend>
              <p className="mb-2 mt-1 text-slate-600">{issue.next
                ? `Сохраним обе записи. Выберите, где оставить прежний номер. Другой записи присвоим «${issue.next}».`
                : "Одна запись изменена с двух сторон. Выберите, какую версию строки сохранить."}</p>
              <div className="grid gap-3 sm:grid-cols-2">
                {(["cloud", "local"] as const).map(side => {
                  const unavailable = side === "cloud" && issue.localOnly;
                  const selected = picked[i] === side;
                  return (
                    <label key={side} className={`min-w-0 rounded-lg border p-3 ${selected ? "border-blue-600 bg-blue-50" : "border-slate-300"} ${unavailable ? "bg-slate-50" : "cursor-pointer"}`}>
                      <span className="flex items-center gap-2 font-semibold">
                        <input type="radio" name={`conflict-${i}`} checked={selected} disabled={sending || unavailable}
                          onChange={() => setPicked(old => ({ ...old, [i]: side }))} />
                        {side === "cloud" ? "Сайт" : "Резервный ПК"}
                      </span>
                      <span className="mt-1 block break-words text-slate-700">{issue[side]}</span>
                      {issue.next && picked[i] && <strong className="mt-2 block text-blue-800">{selected ? issue.title : issue.next}</strong>}
                    </label>
                  );
                })}
              </div>
            </fieldset>
          ))}
        </div>
        <div className="sticky bottom-0 border-t bg-white px-6 py-4">
          {error && <p className="mb-2 text-red-700" role="alert">{error}</p>}
          <div className="flex flex-wrap justify-end gap-3">
            <button type="button" onClick={() => dialog.current?.close()} className="rounded-lg border px-4 py-2">Решить позже</button>
            <button type="button" disabled={!ready || sending} onClick={() => void submit()}
              className="rounded-lg bg-blue-700 px-4 py-2 font-semibold text-white disabled:opacity-50">
              {sending ? "Сохраняем…" : "Подтвердить и продолжить сверку"}
            </button>
          </div>
        </div>
      </dialog>
    </div>
  );
}
