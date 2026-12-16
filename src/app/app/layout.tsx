import { WriteModeRefresh } from "@/components/write-mode-refresh";
import { AppShell } from "@/components/app-shell/app-shell";
import { hasOnlineConflict } from "@/lib/services/sync-review";
import { isLocalRuntime } from "@/lib/local-runtime";
import { requireSession } from "@/lib/auth";
import { allowedMenu, MENU, MENU_BOTTOM, WORKSPACE_LINKS } from "@/lib/nav";
import { can } from "@/lib/permissions";
import { logoutAction } from "./actions";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const s = await requireSession();
  const local = isLocalRuntime();
  const settingsMenu = local ? MENU_BOTTOM : MENU_BOTTOM.map((item) => item.key === "manage"
    ? { ...item, children: [...(item.children ?? []), { label: "Мой аккаунт", href: "/app/account" },
      ...(s.isHoldingOwner ? [{ label: "Холдинг", href: "/app/holding" }] : [])] }
    : item);
  const bottom = allowedMenu(s.perms, settingsMenu);
  if (s.isPlatformAdmin) bottom.push({
    key: "developer", label: "Разработчик", icon: "developer",
    children: [
      { href: "/app/developer/workshops", label: "Управление СТО" },
      ...(!local ? [{ href: "/app/developer/documents", label: "Удаление документов" }] : []),
      ...(!local ? [{ href: "/app/developer/import", label: "Импорт базы данных" }] : []),
    ],
  });
  if (s.isOfflineMaster) {
    bottom.push({ key: "offline-device", label: "Резервный ПК", href: "/app/offline-device", section: "settings", icon: "workstation" });
  }
  return (
    <AppShell
      menu={allowedMenu(s.perms, MENU)}
      bottom={bottom}
      workspaceLinks={WORKSPACE_LINKS.filter((link) => !link.section || can(s.perms, link.section))}
      user={{ name: s.userName, company: s.companyName, role: s.roleName }}
      logout={logoutAction}
    >
      {!local && <WriteModeRefresh readOnly={s.cloudReadOnly} initialConflict={s.cloudReadOnly && await hasOnlineConflict(s.companyId)} />}
      {local && (
        <p role="status" className="mb-3 rounded-md border border-blue-200 bg-blue-50 px-3 py-2 text-sm text-blue-900">
          {s.cloudReadOnly ? "Локальная копия открыта для просмотра." : "Офлайн-кабинет. Изменения сохраняются в базе на этом ПК."}
        </p>
      )}
      {children}
    </AppShell>
  );
}
