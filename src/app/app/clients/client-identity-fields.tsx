"use client";

import Link from "next/link";
import { createContext, useContext, useState, type ReactNode } from "react";
import type { ClientKind } from "@prisma/client";
import { Field, Input, Select } from "@/components/ui";
import { CLIENT_LEGAL_FORMS, clientIdentityDefaults, type ClientIdentity } from "@/lib/client-identity";

const KindContext = createContext<{ kind: ClientKind; setKind: (kind: ClientKind) => void } | null>(null);
const grid = "grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4";
const wide = "sm:col-span-2 lg:col-span-4";

export function ClientKindProvider({ initialKind, children }: { initialKind: ClientKind; children: ReactNode }) {
  const [kind, setKind] = useState(initialKind);
  return <KindContext.Provider value={{ kind, setKind }}>{children}</KindContext.Provider>;
}

export function ClientBankTab({
  savedKind, href, className, children,
}: { savedKind: ClientKind; href: string; className: string; children: ReactNode }) {
  const kind = useContext(KindContext)?.kind ?? savedKind;
  if (kind === "PERSON") return null;
  if (savedKind === "PERSON") {
    return <span aria-disabled="true" className={`${className} opacity-60`} title="Сначала сохраните тип клиента">{children}</span>;
  }
  return <Link href={href} scroll={false} className={className}>{children}</Link>;
}

type IdentityFields = ClientIdentity & {
  inn?: string | null;
  kpp?: string | null;
  ogrn?: string | null;
  legalAddress?: string | null;
  actualAddress?: string | null;
  comment?: string | null;
};

export function ClientIdentityFields({ c = {}, form }: { c?: IdentityFields; form?: string }) {
  const shared = useContext(KindContext);
  const [ownKind, setOwnKind] = useState<ClientKind>(c.kind ?? "PERSON");
  const kind = shared?.kind ?? ownKind;
  const setKind = shared?.setKind ?? setOwnKind;
  const defaults = clientIdentityDefaults(c);
  const [legalForm, setLegalForm] = useState(
    defaults.legalForm && !CLIENT_LEGAL_FORMS.includes(defaults.legalForm) ? "__custom" : defaults.legalForm,
  );
  const [customForm, setCustomForm] = useState(defaults.legalForm);
  const isPerson = kind === "PERSON";
  const isLegal = kind === "LEGAL";

  return (
    <div className="flex flex-col gap-3">
      <input type="hidden" name="structuredIdentity" form={form} value="1" />
      <div className={grid}>
        <Field label="Тип клиента">
          <Select name="kind" form={form} value={kind} onChange={(event) => setKind(event.target.value as ClientKind)}>
            <option value="PERSON">ФЛ — физлицо</option>
            <option value="ENTREPRENEUR">ИП</option>
            <option value="LEGAL">ЮЛ — организация</option>
          </Select>
        </Field>
      </div>
      <fieldset disabled={!isPerson} className={isPerson ? grid : "hidden"}>
        <Field label="Фамилия"><Input name="personLastName" form={form} defaultValue={defaults.lastName} autoComplete="family-name" /></Field>
        <Field label="Имя"><Input name="personFirstName" form={form} defaultValue={defaults.firstName} autoComplete="given-name" /></Field>
        <Field label="Отчество"><Input name="personMiddleName" form={form} defaultValue={defaults.middleName} autoComplete="additional-name" /></Field>
      </fieldset>
      <fieldset disabled={isPerson} className={isPerson ? "hidden" : grid}>
        {isLegal && <>
          <Field label="Правовая форма">
            <Select aria-label="Правовая форма" value={legalForm} onChange={(event) => setLegalForm(event.target.value)}>
              <option value="">Не указана</option>
              {CLIENT_LEGAL_FORMS.map((form) => <option key={form}>{form}</option>)}
              <option value="__custom">Другая правовая форма</option>
            </Select>
          </Field>
          {legalForm === "__custom" && <Field label="Другая правовая форма">
            <Input form={form} required value={customForm} onChange={(event) => setCustomForm(event.target.value)} />
          </Field>}
          <input type="hidden" name="legalForm" form={form} value={legalForm === "__custom" ? customForm : legalForm} />
        </>}
        <Field label={kind === "ENTREPRENEUR" ? "Наименование ИП" : "Наименование"} className="sm:col-span-2">
          <Input name="registeredName" form={form} defaultValue={defaults.registeredName} required />
        </Field>
        <Field label="ИНН"><Input name="inn" form={form} defaultValue={c.inn ?? ""} inputMode="numeric" /></Field>
        <Field label={kind === "ENTREPRENEUR" ? "ОГРИП" : "ОГРН"}>
          <Input name="ogrn" form={form} defaultValue={c.ogrn ?? ""} inputMode="numeric" />
        </Field>
        <Field label="КПП"><Input name="kpp" form={form} defaultValue={c.kpp ?? ""} inputMode="numeric" /></Field>
        <Field label="Юридический адрес" className={wide}>
          <Input name="legalAddress" form={form} defaultValue={c.legalAddress ?? ""} />
        </Field>
        <Field label="Фактический адрес" className={wide}>
          <Input name="actualAddress" form={form} defaultValue={c.actualAddress ?? ""} />
        </Field>
      </fieldset>
      <Field label="Примечание">
        <textarea name="comment" form={form} defaultValue={c.comment ?? ""} rows={2}
          className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-sm outline-none focus:border-blue-500" />
      </Field>
    </div>
  );
}
