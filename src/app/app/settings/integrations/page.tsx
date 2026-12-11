import { Card, Field, Input, PageTitle } from "@/components/ui";
import { ActionForm, Submit } from "@/components/form";
import { Allowed } from "@/components/manager-only";
import { requireSession } from "@/lib/auth";
import { notFound } from "next/navigation";
import { prisma } from "@/lib/db";
import { can } from "@/lib/permissions";
import { IntegrationProvider } from "@prisma/client";
import { saveRosskoSettingsAction, saveEuroavtoSettingsAction, saveAutoeuroSettingsAction } from "./actions";
import { CheckConnectionButton } from "./check-button";
import { CheckEuroavtoButton } from "./check-euroavto-button";
import { CheckAutoeuroButton } from "./check-autoeuro-button";
import { EquipmentCard } from "./equipment-card";
import { isLocalRuntime } from "@/lib/local-runtime";

export default async function IntegrationsPage() {
  const s = await requireSession();
  if (!can(s.perms, "settings")) notFound();
  const editable = !s.cloudReadOnly && can(s.perms, "settings", "EDIT");
  
  // Получаем настройки Rossko
  const rossko = await prisma.integration.findUnique({
    where: { companyId_provider: { companyId: s.companyId, provider: IntegrationProvider.ROSSKO } },
    select: { id: true },
  });

  // Получаем настройки ЕвроАвто
  const euroavto = await prisma.integration.findUnique({
    where: { companyId_provider: { companyId: s.companyId, provider: IntegrationProvider.EUROAVTO } },
    select: { id: true },
  });

  const autoeuro = await prisma.integration.findUnique({
    where: { companyId_provider: { companyId: s.companyId, provider: IntegrationProvider.AUTOEVRO } },
    select: { id: true },
  });

  const local = isLocalRuntime();
  const equipment = local ? null : await prisma.equipmentDevice.findFirst({ where: { companyId: s.companyId, kind: "TECHNOVECTOR" }, orderBy: { createdAt: "asc" }, select: { id: true, name: true, enabled: true, agentLastSeenAt: true, agentTokenHash: true, standCheckedAt: true, standHealth: true } });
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

          {/* Карточка ЕвроАвто */}
          <Card title="ЕвроАвто">
            <p className="mb-4 text-sm text-slate-600">
              Интеграция позволяет получать заказы из системы WHLS (ЕвроАвто).
            </p>
            
            {editable && <ActionForm action={saveEuroavtoSettingsAction} reset successMessage="Настройки ЕвроАвто сохранены"
              className="flex flex-col gap-3">
              {euroavto && <p className="text-sm text-slate-600">Введите логин и пароль, чтобы обновить данные.</p>}
              <Field label="Логин">
                <Input name="login" autoComplete="username" required={!euroavto} />
              </Field>
              <Field label="Пароль">
                <Input name="password" type="password" autoComplete="new-password" required={!euroavto} />
              </Field>
              <div><Submit>Сохранить настройки</Submit></div>
            </ActionForm>}
            
            <div className="mt-3 flex flex-wrap items-center gap-3">
              {euroavto && <CheckEuroavtoButton />}
              {euroavto && <span className="text-sm text-slate-600">Настройки сохранены</span>}
            </div>
            <div className="mt-3 flex flex-wrap items-center gap-3">
              {euroavto && <span className="text-sm text-slate-600">Настройки сохранены</span>}
            </div>
          </Card>
          
          {/* Карточка АвтоЕвро */}
          <Card title="АвтоЕвро">
            <p className="mb-4 text-sm text-slate-600">
              Интеграция позволяет получать заказы из системы АвтоЕвро (API v2).
            </p>
            
            {editable && <ActionForm action={saveAutoeuroSettingsAction} reset successMessage="API-ключ сохранен"
              className="flex flex-col gap-3">
              {autoeuro && <p className="text-sm text-slate-600">Введите новый ключ, чтобы обновить данные.</p>}
              <Field label="API-ключ">
                <Input name="apiKey" type="password" autoComplete="off" required={!autoeuro} />
              </Field>
              <div><Submit>Сохранить настройки</Submit></div>
            </ActionForm>}
            
            <div className="mt-3 flex flex-wrap items-center gap-3">
              {autoeuro && <CheckAutoeuroButton />}
              {autoeuro && <span className="text-sm text-slate-600">Настройки сохранены</span>}
            </div>
          </Card>
          
          <Card title="ТехноВектор (Стенд развала-схождения)">
            {local ? <p>Настройка оборудования доступна в облачном кабинете.</p> : <EquipmentCard editable={!s.cloudReadOnly && can(s.perms, "settings", "FULL")} device={equipment ? { id: equipment.id, name: equipment.name, enabled: equipment.enabled, lastSeen: equipment.agentLastSeenAt?.toISOString() ?? null, hasToken: Boolean(equipment.agentTokenHash), standCheckedAt: equipment.standCheckedAt?.toISOString() ?? null, standHealth: equipment.standHealth } : null} />}
          </Card>

        </div>
      </Allowed>
    </div>
  );
}
