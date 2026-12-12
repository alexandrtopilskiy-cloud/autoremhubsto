"use client";

import { useFormStatus } from "react-dom";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef, useState, type ReactNode } from "react";
import type { FormState } from "@/lib/actions";
import { CLOSE_TAB_EVENT } from "./app-shell/tab-title";
import { DOC_SAVED_EVENT } from "./form";
import { useDocumentMessages } from "./document-messages";
import { IconButton } from "./icon-button";

const FORMS = "form[data-doc-form]";

/** Отправляет форму документа и ждёт ответа сервера; false — форма не прошла проверку или сервер вернул ошибку. */
function submit(form: HTMLFormElement): Promise<boolean> {
  if (!form.reportValidity()) return Promise.resolve(false);
  return new Promise((resolve) => {
    const done = (e: Event) => {
      const d = (e as CustomEvent<{ form: HTMLFormElement; ok: boolean }>).detail;
      if (d.form !== form) return;
      window.removeEventListener(DOC_SAVED_EVENT, done);
      resolve(d.ok);
    };
    window.addEventListener(DOC_SAVED_EVENT, done);
    form.requestSubmit();
  });
}

/**
 * Панель кнопок документа: Сохранить, Сохранить и выйти, Провести, Выйти — иконками с подсказкой.
 * Сохраняются все формы страницы, помеченные ActionForm doc. «Выйти» при несохранённых изменениях спрашивает подтверждение.
 */
export function DocToolbar({
  exitHref,
  editable,
  create = false,
  post,
  postAndClose = false,
  beforePost,
  postLabel = "Провести",
  unpost,
  children,
  trash,
}: {
  /** куда вернуться после выхода (список документов) */
  exitHref: string;
  /** документ можно менять: показываются кнопки сохранения */
  editable: boolean;
  /** В новом документе панель находится внутри формы создания. */
  create?: boolean;
  postAndClose?: boolean;
  post?: () => Promise<FormState>;
  beforePost?: () => Promise<string | null>;
  postLabel?: string;
  unpost?: () => Promise<FormState>;
  /** свои действия документа (словами) */
  children?: ReactNode;
  /** кнопка удаления, ставится отдельно в конце */
  trash?: ReactNode;
}) {
  const router = useRouter();
  const pathname = usePathname();
  // не useTransition: ответ формы (useActionState) не дошёл бы до экрана, пока идёт наш переход, и ожидание бы зависло
  const [busy, setBusy] = useState(false);
  const { pending } = useFormStatus();
  const blocked = busy || (create && pending);
  const [error, setLocalError] = useState<string>();
  const documentMessages = useDocumentMessages();
  function setError(text?: string) {
    if (documentMessages) documentMessages.setMessage(text ? { text, error: true } : undefined);
    else setLocalError(text);
  }
  const [asking, setAsking] = useState(false);
  const dirty = useRef(false);
  const stay = useRef<HTMLButtonElement>(null);

  // любое изменение поля в формах документа — есть несохранённые изменения
  useEffect(() => {
    const mark = (e: Event) => {
      const target = e.target as HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement | null;
      if (target?.form?.matches(FORMS)) dirty.current = true;
    };
    document.addEventListener("input", mark);
    document.addEventListener("change", mark);
    return () => {
      document.removeEventListener("input", mark);
      document.removeEventListener("change", mark);
    };
  }, []);

  useEffect(() => {
    if (!asking) return;
    stay.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setAsking(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [asking]);

  const save = async () => {
    setError(undefined);
    for (const form of Array.from(document.querySelectorAll<HTMLFormElement>(FORMS))) {
      if (!(await submit(form))) return false;
    }
    dirty.current = false;
    return true;
  };

  const leave = () => {
    window.dispatchEvent(new CustomEvent(CLOSE_TAB_EVENT, { detail: { path: pathname } }));
    router.push(exitHref);
  };

  const start = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await fn();
    } finally {
      setBusy(false);
    }
  };

  const call = (fn: () => Promise<FormState>) =>
    start(async () => {
      const res = await fn();
      if (res?.error) setError(res.error);
      else router.refresh();
    });

  const conduct = (close: boolean) => start(async () => {
    if (!post || !(await save())) return;
    if (beforePost) {
      const warning = await beforePost();
      if (warning && !window.confirm(warning)) return;
    }
    const res = await post();
    if (res?.error) setError(res.error);
    else if (close) leave();
    else router.refresh();
  });

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {editable && (
        <>
          <IconButton icon="save" label="Сохранить" disabled={blocked}
            type={create ? "submit" : "button"} onClick={create ? undefined : () => start(save)} />
          <IconButton icon="saveExit" label="Сохранить и выйти" disabled={blocked}
            type={create ? "submit" : "button"} name={create ? "afterSave" : undefined} value={create ? "close" : undefined}
            onClick={create ? undefined : () => start(async () => void ((await save()) && leave()))} />
        </>
      )}
      {editable && post && (
        <>
          <IconButton icon="post" tone="post" label={postLabel} disabled={blocked} onClick={() => conduct(false)} />
          {postAndClose && <IconButton icon="postExit" tone="post" label="Провести и закрыть" disabled={blocked} onClick={() => conduct(true)} />}
        </>
      )}
      {!editable && unpost && <IconButton icon="unpost" label="Отменить проведение" disabled={blocked} onClick={() => call(unpost)} />}
      <IconButton icon="exit" label={editable ? "Выйти без сохранения" : "Выйти"} disabled={blocked} onClick={() => (editable && dirty.current ? setAsking(true) : leave())} />
      {children}
      {trash && (
        <>
          <span className="mx-1 h-6 w-px bg-slate-300" aria-hidden />
          {trash}
        </>
      )}
      {error && <span className="w-full text-right text-sm text-red-600">{error}</span>}

      {asking && (
        <div className="fixed inset-0 z-50 grid place-items-center bg-slate-900/40 p-4" onClick={(e) => e.target === e.currentTarget && setAsking(false)}>
          <div role="dialog" aria-modal="true" aria-labelledby="leave-title" className="flex w-full max-w-lg flex-col gap-3 rounded-lg bg-white p-5 shadow-xl">
            <h2 id="leave-title" className="text-lg font-semibold">
              Выйти без сохранения?
            </h2>
            <p className="text-sm text-slate-600">В документе есть несохранённые изменения. Если выйти сейчас, они пропадут.</p>
            <div className="flex justify-center gap-2 whitespace-nowrap">
              <button ref={stay} type="button" onClick={() => setAsking(false)} className="rounded-md border border-slate-300 bg-white px-3 py-2 text-sm hover:bg-slate-50">
                Остаться
              </button>
              <button
                type={create ? "submit" : "button"}
                name={create ? "afterSave" : undefined}
                value={create ? "close" : undefined}
                onClick={(event) => {
                  if (create) {
                    event.preventDefault();
                    event.currentTarget.form?.requestSubmit(event.currentTarget);
                  } else {
                    start(async () => void ((await save()) && leave()));
                  }
                  setAsking(false);
                }}
                className="rounded-md bg-blue-600 px-3 py-2 text-sm font-medium text-white hover:bg-blue-700"
              >
                Сохранить и выйти
              </button>
              <button type="button" onClick={leave} className="rounded-md bg-red-600 px-3 py-2 text-sm font-medium text-white hover:bg-red-700">
                Выйти без сохранения
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
