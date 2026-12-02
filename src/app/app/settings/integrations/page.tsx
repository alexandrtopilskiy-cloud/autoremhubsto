import { Card, Field, Input, PageTitle } from "@/components/ui";
import { ActionForm, Submit } from "@/components/form";
import { Allowed } from "@/components/manager-only";
import { requireSession } from "@/lib/auth";
import { notFound } from "next/navigation";
import { prisma } from "@/lib/db";
import { can } from "@/lib/permissions";
import { IntegrationProvider } from "@prisma/client";
import { saveRosskoSettingsAction } from "./actions";
import { CheckConnectionButton } from "./check-button";

export default async function IntegrationsPage() {
  const s = await requireSession();
  if (!can(s.perms, "settings")) notFound();
  const editable = !s.cloudReadOnly && can(s.perms, "settings", "EDIT");
  const rossko = await prisma.integration.findUnique({
    where: { companyId_provider: { companyId: s.companyId, provider: IntegrationProvider.ROSSKO } },
    select: { id: true },
  });

  return (
    <div className="flex flex-col gap-4">
      <PageTitle>Интеграции</PageTitle>
      
      <Allowed perms={s.perms} section="settings">
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          
          {/* Карточка Rossko */}
          <Card title="Rossko">
            <p className="mb-4 text-sm text-slate-600">
              Интеграция позволяет получать заказы, оформленные на сайте Rossko, и создавать на их основе приходные накладные.
            </p>
            
            {editable && <ActionForm action={saveRosskoSettingsAction} reset successMessage="Ключи сохранены"
              className="flex flex-col gap-3">
              {rossko && <p className="text-sm text-slate-600">Заполните поле ключа, который хотите заменить.</p>}
              <Field label="Ключ доступа 1 (KEY1)">
                <Input name="key1" type="password" autoComplete="new-password" required={!rossko} />
              </Field>
              <Field label="Ключ доступа 2 (KEY2)">
                <Input name="key2" type="password" autoComplete="new-password" required={!rossko} />
              </Field>
              <div><Submit>Сохранить настройки</Submit></div>
            </ActionForm>}
            <div className="mt-3 flex flex-wrap items-center gap-3">
              <CheckConnectionButton />
              {rossko && <span className="text-sm text-slate-600">Ключи настроены</span>}
            </div>
          </Card>

          {/* Заглушки для других провайдеров */}
          <Card title="ЕвроАвто">
            <p className="text-sm text-slate-500">Интеграция находится в разработке.</p>
          </Card>
          
          <Card title="АвтоЕвро">
            <p className="text-sm text-slate-500">Интеграция находится в разработке.</p>
          </Card>
          
          <Card title="ТехноВектор (Стенд развала-схождения)">
            <p className="text-sm text-slate-500">Интеграция находится в разработке.</p>
          </Card>

        </div>
      </Allowed>
    </div>
  );
}
