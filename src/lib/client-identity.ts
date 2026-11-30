import type { ClientKind } from "@prisma/client";

export const CLIENT_LEGAL_FORMS = [
  "АО", "ООО", "ПАО", "НАО", "ОАО", "ЗАО", "ГУП", "ФГУП", "МУП", "ГБУ", "МБУ",
  "ГКУ", "МКУ", "АНО", "НКО", "ТСЖ", "ТСН", "ПК", "СПК", "Фонд", "Ассоциация",
];

export type ClientIdentity = {
  kind?: ClientKind;
  name?: string;
  personLastName?: string | null;
  personFirstName?: string | null;
  personMiddleName?: string | null;
  registeredName?: string | null;
  legalForm?: string | null;
};

export function clientIdentityDefaults(client: ClientIdentity) {
  const name = client.name?.trim() ?? "";
  const [lastName = "", firstName = "", ...middle] = (client.kind === "PERSON" ? name : "").split(/\s+/);
  const legacyForm = client.kind === "LEGAL"
    ? CLIENT_LEGAL_FORMS.find((form) => name.toLocaleUpperCase("ru") === form.toLocaleUpperCase("ru") ||
      name.toLocaleUpperCase("ru").startsWith(`${form.toLocaleUpperCase("ru")} `))
    : undefined;
  const structuredPerson = [client.personLastName, client.personFirstName, client.personMiddleName].some(Boolean);
  return {
    lastName: structuredPerson ? client.personLastName ?? "" : lastName,
    firstName: structuredPerson ? client.personFirstName ?? "" : firstName,
    middleName: structuredPerson ? client.personMiddleName ?? "" : middle.join(" "),
    registeredName: client.registeredName ?? (client.kind === "PERSON" ? "" : name.slice(legacyForm?.length ?? 0).trim()),
    legalForm: client.legalForm ?? legacyForm ?? "",
  };
}
