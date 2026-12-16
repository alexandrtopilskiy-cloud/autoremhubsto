import Link from "next/link";
import { ActionForm, Submit } from "@/components/form";
import { Card, Field, Select } from "@/components/ui";
import type { OfflineReservePhase } from "@prisma/client";
import { shutdownDesktopAction, revokeWorkstationAction, setOfflineMasterAction } from "./actions";

const labels: Record<OfflineReservePhase, string> = {
  ONLINE: "Обычный режим",
  OFFLINE: "Только просмотр",
  SYNCING: "Синхронизация",
};

export function OfflineReserveCard({
  members,
  reserve,
  sync,
  isOfflineMaster,
}: {
  members: { id: string; user: { name: string; email: string } }[];
  reserve: {
    masterMembershipId: string;
    phase: OfflineReservePhase;
    workstation: { name: string | null; pairedAt: Date | null; pairingExpiresAt: Date | null; publicKey: string | null } | null;
  } | null;
  sync: { deviceId: string; publicKey: string | null; leaseUntil: Date | null; shutdownId: string | null; detachRequestedAt: Date | null } | null;
  isOfflineMaster: boolean;
}) {
  const master = members.find((member) => member.id === reserve?.masterMembershipId);
  const workstation = reserve?.workstation;
  const pending = !!workstation?.pairingExpiresAt && workstation.pairingExpiresAt > new Date();
  const deviceId = workstation?.pairedAt && workstation.publicKey && sync?.publicKey === workstation.publicKey ? sync.deviceId : null;
  const controlled = !!sync?.leaseUntil || !!sync?.shutdownId;
  return (
    <Card title="Офлайн-резерв">
      {reserve ? (
        <p className="mb-2 text-sm text-slate-600">
          {labels[reserve.phase]} · Мастер: {master?.user.name}
        </p>
      ) : null}
      {(!reserve || reserve.phase === "ONLINE") && (
        <ActionForm action={setOfflineMasterAction} className="flex flex-wrap items-end gap-3">
          <Field label="Мастер офлайн-резерва" className="min-w-56">
            <Select name="masterMembershipId" defaultValue={reserve?.masterMembershipId ?? ""}>
              <option value="">Не назначен</option>
              {members.map((member) => (
                <option value={member.id} key={member.id}>{member.user.name} ({member.user.email})</option>
              ))}
            </Select>
          </Field>
          <Submit>Сохранить мастера</Submit>
        </ActionForm>
      )}
      {reserve && (
        <div className="mt-4 space-y-2 border-t border-slate-200 pt-4 text-sm">
          <p>{workstation?.pairedAt ? `Привязан ПК «${workstation.name}»` : pending ? "Ожидается привязка ПК" : "Резервный ПК не привязан"}</p>
          {isOfflineMaster && (
            <Link className="inline-block text-blue-600 hover:underline" href="/app/offline-device">Открыть настройки резервного ПК</Link>
          )}
          {deviceId && controlled && (
            <>
              {sync?.detachRequestedAt ? <p>Ожидается полная отвязка ПК.</p> : sync?.shutdownId ? (
                <p>{sync.leaseUntil ? "Ожидается завершение отключения." : "Автоматический резерв отключён."}</p>
              ) : null}
              {!sync?.detachRequestedAt && <p className="text-slate-600">Отключение завершится после связи с ПК и синхронизации. Полная отвязка дополнительно удаляет локальную копию.</p>}
              {sync?.leaseUntil && !sync.shutdownId && <ActionForm action={shutdownDesktopAction}>
                <input type="hidden" name="deviceId" value={deviceId} />
                <input type="hidden" name="operation" value="disable" />
                <Submit>Отключить автоматический резерв</Submit>
              </ActionForm>}
              {!sync?.detachRequestedAt && <ActionForm action={shutdownDesktopAction}>
                <input type="hidden" name="deviceId" value={deviceId} />
                <input type="hidden" name="operation" value="detach" />
                <Submit variant="danger">Запросить полную отвязку ПК</Submit>
              </ActionForm>}
            </>
          )}
          {reserve.phase === "ONLINE" && workstation?.pairedAt && !controlled && (
            <>
              <p className="text-slate-600">Автоматический резерв ещё не активирован. Отзыв привязки не удаляет локальную копию.</p>
              <ActionForm action={revokeWorkstationAction}>
                <Submit variant="danger">Отозвать неактивную привязку</Submit>
              </ActionForm>
            </>
          )}
          {reserve.phase === "ONLINE" && !workstation?.pairedAt && pending && (
            <>
              <p className="text-slate-600">При смене мастера текущая привязка или код будут сброшены.</p>
              <ActionForm action={revokeWorkstationAction}>
                <Submit variant="danger">Отозвать код</Submit>
              </ActionForm>
            </>
          )}
        </div>
      )}
    </Card>
  );
}
