"use client";

import { useActionState, useEffect, useRef, type ReactNode } from "react";
import { useFormStatus } from "react-dom";
import { useDocumentMessages } from "./document-messages";
import type { FormState } from "@/lib/actions";

/** Форма документа сообщила результат сохранения. */
export const DOC_SAVED_EVENT = "ar:doc-saved";

type Action = (state: FormState, fd: FormData) => Promise<FormState>;

export function ActionForm({
  id,
  action,
  children,
  className,
  reset = false,
  successMessage,
  doc = false,
  inlineMessage = false,
}: {
  id?: string;
  action: Action;
  children: ReactNode;
  className?: string;
  reset?: boolean;
  successMessage?: string;
  /** форма полей документа: её сохраняют кнопки панели документа (DocToolbar) */
  doc?: boolean;
  inlineMessage?: boolean;
}) {
  const [state, formAction] = useActionState(action, undefined);
  const ref = useRef<HTMLFormElement>(null);
  const setMessage = useDocumentMessages()?.setMessage;
  const inHeader = !!setMessage && !inlineMessage;
  useEffect(() => {
    if (state && inHeader) setMessage(state.error ? { text: state.error, error: true }
      : successMessage ? { text: successMessage, error: false } : undefined);
    if (reset && state?.ok) ref.current?.reset();
    if (doc && state && ref.current) window.dispatchEvent(new CustomEvent(DOC_SAVED_EVENT, { detail: { form: ref.current, ok: !state.error } }));
  }, [state, reset, doc, inHeader, setMessage, successMessage]);
  return (
    <form id={id} ref={ref} action={formAction} className={className} {...(doc ? { "data-doc-form": "" } : {})}
      onInvalid={inHeader ? (event) => {
        if (event.defaultPrevented) return;
        const field = event.target as HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;
        if (!field.validationMessage) return;
        event.preventDefault();
        setMessage({ text: field.validationMessage, error: true });
      } : undefined}>
      {children}
      {!inHeader && state?.ok && successMessage && <p role="status" className="text-sm text-green-700">{successMessage}</p>}
      {!inHeader && state?.error && <p className="w-full text-sm text-red-600">{state.error}</p>}
    </form>
  );
}

export function Submit({ children, variant = "primary" }: { children: ReactNode; variant?: "primary" | "ghost" | "danger" }) {
  const { pending } = useFormStatus();
  const styles = {
    primary: "silver-primary",
    ghost: "silver-control border border-slate-300 hover:bg-slate-50",
    danger: "border border-red-300 bg-white text-red-700 hover:bg-red-50",
  }[variant];
  return (
    <button type="submit" disabled={pending} className={`rounded-lg px-3 py-2 text-sm font-medium disabled:opacity-50 ${styles}`}>
      {pending ? "…" : children}
    </button>
  );
}
