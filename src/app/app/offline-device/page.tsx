import { notFound } from "next/navigation";
import { Card, PageTitle } from "@/components/ui";
import { requireSession } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { publishedInstallerVersion } from "@/lib/windows-installer";
import { ActionForm, Submit } from "@/components/form";
import { isLocalRuntime } from "@/lib/local-runtime";
import { ARH_REPLICA_UNSUPPORTED, hasArhReservationHistory } from "@/lib/services/arh-offline-fence";
import { shutdownDesktopAction } from "../settings/offline/actions";
import { PairForm } from "./pair-form";

export default async function OfflineDevicePage() {
  const s = await requireSession();
  if (!s.isOfflineMaster || isLocalRuntime()) notFound();

  const reserve = await prisma.offlineReserve.findFirst({
    where: { companyId: s.companyId, master: { userId: s.userId } },
    select: {
      phase: true,
      workstation: { select: { name: true, pairedAt: true, pairingExpiresAt: true, publicKey: true } },
    },
  });
  if (!reserve) notFound();

  const sync = await prisma.offlineDesktopSync.findUnique({ where: { companyId: s.companyId }, select: { deviceId: true, publicKey: true, leaseUntil: true, shutdownId: true, detachRequestedAt: true } });
  const arhBlocked = await hasArhReservationHistory(prisma, s.companyId);
  const active = !!sync?.leaseUntil;
  const disabled = !!sync?.shutdownId && !active;
  const pendingShutdown = !!sync?.shutdownId && active;
  const version = await publishedInstallerVersion();
  const { workstation } = reserve;
  const deviceId = workstation?.pairedAt && workstation.publicKey && sync?.publicKey === workstation.publicKey ? sync.deviceId : null;
  const pendingCode = !!workstation?.pairingExpiresAt && workstation.pairingExpiresAt > new Date();
  return (
    <div className="flex flex-col gap-4">
      <PageTitle>Резервный ПК</PageTitle>
      <Card title="Программа для Windows">
        <a href="/downloads/windows-cabinet" className="text-sm text-blue-600 underline">
          Скачать установщик AutoRemHub СТО для Windows x64{version && ` v.${version}`}
        </a>
      </Card>
      <Card title="Состояние автоматического резерва">
        <div className="space-y-2 text-sm" role="status">
          {pendingShutdown || sync?.detachRequestedAt ? (
            <p className="font-semibold text-amber-900">Ожидается завершение отключения или отвязки. Оставьте ПК включённым и подключённым к интернету.</p>
          ) : arhBlocked ? (
            <p className="font-semibold text-amber-900">{ARH_REPLICA_UNSUPPORTED}</p>
          ) : disabled ? (
            <p className="font-semibold text-amber-900">Автоматический резерв отключён. Для повторной активации получите новый код и подтвердите «Настроить резерв заново» в программе Windows. Код можно получить до или после подготовки ПК.</p>
          ) : arhBlocked ? (
          <p className="text-sm">Привязка будет доступна после обновления синхронизации.</p>
        ) : s.cloudReadOnly ? (
            <p className="font-semibold text-amber-900">{reserve.phase === "SYNCING" ? "Идёт сверка баз." : "На сайте доступен только просмотр."} Оставьте программу открытой до завершения синхронизации.</p>
          ) : active ? (
            <p className="font-semibold text-emerald-800">Сервер получает запросы от резервного ПК. Запись открыта на сайте.</p>
          ) : (
            <p className="font-semibold text-amber-900">Автоматический резерв ещё не активирован. При отключении ПК сайт продолжит принимать изменения.</p>
          )}
          {!arhBlocked && <p>Перед отключением интернета проверьте в программе «Режим работы» → «Состояние синхронизации». Дождитесь «Онлайн · Базы синхронизированы».</p>}
          {active && !arhBlocked && <p>Держите программу открытой. Через 45 секунд после последнего запроса синхронизации запись на сайте приостанавливается. На ПК дождитесь «Офлайн · Запись на этом ПК».</p>}
        </div>
      </Card>
      {deviceId && (active || disabled) && !sync?.detachRequestedAt ? (
        <Card title="Управление резервом">
          <p className="mb-3 text-sm">Полная отвязка удалит локальную копию после синхронизации. Оставьте ПК подключённым к интернету.</p>
          {active && !pendingShutdown && <ActionForm action={shutdownDesktopAction}><input type="hidden" name="deviceId" value={deviceId} /><input type="hidden" name="operation" value="disable" /><Submit>Отключить автоматический резерв</Submit></ActionForm>}
          <ActionForm action={shutdownDesktopAction}><input type="hidden" name="deviceId" value={deviceId} /><input type="hidden" name="operation" value="detach" /><Submit variant="danger">Запросить полную отвязку ПК</Submit></ActionForm>
        </Card>
      ) : null}
      <Card title={workstation?.pairedAt ? "ПК привязан" : "Привязка рабочего компьютера"}>
        {workstation?.pairedAt ? (
          <>
            <p className="text-sm">К этой СТО привязан ПК «{workstation.name}».</p>
            {active && <p className="mt-2 text-sm">Коды повторно не нужны. Для входа без интернета используйте email владельца и локальный пароль.</p>}
            {!arhBlocked && disabled && !sync?.detachRequestedAt && !s.cloudReadOnly && <div className="mt-4"><PairForm key="reactivate" /></div>}
            {!arhBlocked && s.role === "OWNER" && !s.cloudReadOnly && !active && !sync?.shutdownId && (
              <div className="mt-4 space-y-2 text-sm">
                <p>Шаг 2. Нажмите Ctrl+Shift+L в программе Windows. Если открылся локальный вход с полем email, база уже загружена. Проверьте состояние синхронизации.</p>
                <p>Если базы ещё нет, вставьте код загрузки в поле «Код загрузки снимка», задайте локальный пароль и нажмите «Загрузить снимок».</p>
                <PairForm key="replica" replica />
              </div>
            )}
          </>
        ) : s.cloudReadOnly ? (
          <p className="text-sm">Привязка доступна в обычном режиме работы СТО.</p>
        ) : (
          <>
            <ol className="mb-4 list-decimal space-y-2 pl-5 text-sm">
              <li>Оставьте эту страницу в браузере. В программе Windows откройте «Режим работы» → «Настроить офлайн-кабинет» (Ctrl+Shift+L).</li>
              <li>Шаг 1. Получите код ниже, вставьте его в поле «Код привязки с сайта» в программе и нажмите «Привязать ПК».</li>
              <li>После подтверждения нажмите «Проверить статус» в кабинете.</li>
            </ol>
            <PairForm key="pair" pendingCode={pendingCode} />
          </>
        )}
        {s.role !== "OWNER" && <p className="mt-3 text-sm text-amber-900">Для загрузки базы владелец СТО должен назначить мастером себя.</p>}
      </Card>
    </div>
  );
}
