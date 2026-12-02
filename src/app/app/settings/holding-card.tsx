import Link from "next/link";
import { ActionForm, Submit } from "@/components/form";
import { Card, Field, Input, Select } from "@/components/ui";
import { holdingOverview } from "@/lib/services/holding";
import { createHoldingAction, createHoldingBranchAction } from "../holding/actions";

export async function HoldingCard({ companyId, userId, readOnly }: { companyId: string; userId: string; readOnly: boolean }) {
  const holding = await holdingOverview(companyId, userId);
  if (!holding) return <Card title="Холдинг">
    {!readOnly && <ActionForm action={createHoldingAction} className="flex flex-wrap items-end gap-3">
      <Field label="Название холдинга"><Input name="name" required maxLength={160} /></Field>
      <Field label="Префикс текущей СТО"><Input name="prefix" placeholder="AAA" maxLength={8} required /></Field>
      <Submit>Создать холдинг</Submit>
    </ActionForm>}
  </Card>;

  const organizations = new Map(holding.branches.filter((branch) => !branch.platformBlockedAt)
    .flatMap((branch) => branch.organizations.map((org) => [org.holdingEntityKey ?? org.id, org] as const)));

  return <Card title={holding.name} actions={<Link href="/app/holding" className="text-sm text-blue-700 hover:underline">Открыть холдинг</Link>}>
    <ul className="mb-4 space-y-1 text-sm">
      {holding.branches.map(({ id, name, branchPrefix }) => <li key={id}><b>{branchPrefix}</b> · {name}</li>)}
    </ul>
    {!readOnly && <ActionForm action={createHoldingBranchAction} reset successMessage="СТО добавлена"
      className="flex flex-wrap items-end gap-3">
      <Field label="Название новой СТО"><Input name="name" maxLength={160} required /></Field>
      <Field label="Город"><Input name="city" maxLength={120} /></Field>
      <Field label="Префикс СТО"><Input name="prefix" placeholder="BBB" maxLength={8} required /></Field>
      <Field label="Юрлицо филиала">
        <Select name="organizationId" defaultValue="">
          <option value="">Создать отдельное юрлицо</option>
          {[...organizations.values()].map(({ id, name, inn }) =>
            <option key={id} value={id}>{name}{inn ? ` · ИНН ${inn}` : ""}</option>)}
        </Select>
      </Field>
      <Field label="Название нового юрлица"><Input name="organizationName" /></Field>
      <Field label="ИНН нового юрлица"><Input name="inn" inputMode="numeric" maxLength={12} /></Field>
      <Submit>Создать СТО</Submit>
    </ActionForm>}
  </Card>;
}
