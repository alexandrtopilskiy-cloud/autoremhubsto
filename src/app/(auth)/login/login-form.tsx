"use client";

import { useActionState, useEffect, useRef, useState } from "react";
import { ActionForm, Submit } from "@/components/form";
import { Field, Input, Select } from "@/components/ui";
import { loginAction, selectWorkshopAction } from "../actions";

type LoginState = Awaited<ReturnType<typeof loginAction>>;
type Workshops = NonNullable<NonNullable<LoginState>["workshops"]>;

export function LoginForm() {
  const [state, login] = useActionState(loginAction, undefined);
  const [showPassword, setShowPassword] = useState(false);
  const [dismissed, setDismissed] = useState<LoginState>();

  return <>
    <form action={login} onSubmit={() => setShowPassword(false)} className="flex flex-col gap-3">
      <Field label="Email">
        <Input name="email" type="email" autoComplete="username" required />
      </Field>
      <div>
        <Field label="Пароль">
          <Input name="password" type={showPassword ? "text" : "password"} autoComplete="current-password" required />
        </Field>
        <button type="button" className="mt-1 text-sm text-blue-700 hover:underline"
          onClick={() => setShowPassword((shown) => !shown)}>
          {showPassword ? "Скрыть пароль" : "Показать пароль"}
        </button>
      </div>
      {state?.error && <p role="alert" className="text-sm text-red-700">{state.error}</p>}
      <Submit>Войти</Submit>
    </form>
    {state?.workshops && state !== dismissed &&
      <WorkshopDialog workshops={state.workshops} onCancel={() => setDismissed(state)} />}
  </>;
}

function WorkshopDialog({ workshops, onCancel }: { workshops: Workshops; onCancel: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);

  return <dialog ref={dialog} aria-labelledby="workshop-title" onCancel={onCancel}
    className="m-auto w-[calc(100%-2rem)] max-w-sm rounded-lg border border-slate-200 bg-white p-5 shadow-xl backdrop:bg-slate-900/45">
    <h2 id="workshop-title" className="mb-3 text-lg font-semibold">Выберите СТО</h2>
    <ActionForm action={selectWorkshopAction} className="flex flex-col gap-3">
      <Field label="СТО">
        <Select name="companyId" defaultValue="" required>
          <option value="" disabled>Выберите кабинет</option>
          {workshops.map(({ id, name, city }) =>
            <option key={id} value={id}>{city ? `${name} · ${city}` : name}</option>
          )}
        </Select>
      </Field>
      <div className="flex items-center justify-end gap-3">
        <button type="button" onClick={onCancel} className="px-2 py-1 text-sm text-slate-700 hover:underline">Назад</button>
        <Submit>Открыть кабинет</Submit>
      </div>
    </ActionForm>
  </dialog>;
}
