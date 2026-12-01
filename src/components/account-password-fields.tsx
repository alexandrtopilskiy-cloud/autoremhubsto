import { Field, Input } from "@/components/ui";

export function AccountPasswordFields({ own }: { own: boolean }) {
  return <>
    {own && <Field label="Текущий пароль"><Input name="currentPassword" type="password" autoComplete="current-password" required /></Field>}
    <Field label="Новый пароль"><Input name="password" type="password" autoComplete="new-password" minLength={8} required /></Field>
    <Field label="Подтверждение пароля"><Input name="confirmPassword" type="password" autoComplete="new-password" minLength={8} required /></Field>
  </>;
}
