import { Allowed } from "@/components/manager-only";
import { PageTitle } from "@/components/ui";
import { requireSession } from "@/lib/auth";
import { can } from "@/lib/permissions";
import { REPORTS } from "@/lib/report-registry";
import { ReportTabs } from "./tabs";

export default async function ReportsLayout({ children }: { children: React.ReactNode }) {
  const s = await requireSession();
  const canReports = can(s.perms, "reports");
  const canStock = can(s.perms, "stock");
  const tabs = [
    ...(canReports ? [{ href: "/app/reports", label: "Монитор" }] : []),
    ...(canStock ? [{ href: "/app/reports/stock", label: "Склад" }] : []),
    ...(canReports ? Object.entries(REPORTS)
      .filter(([, r]) => !r.costs || s.perms.flags.costs)
      .map(([k, r]) => ({ href: `/app/reports/${k}`, label: r.label })) : []),
  ];
  return (
    <div className="flex flex-col gap-4">
      <PageTitle>Отчёты</PageTitle>
      {canReports || canStock ? <>
        <ReportTabs tabs={tabs} />
        {children}
      </> : <Allowed perms={s.perms} section="reports">{null}</Allowed>}
    </div>
  );
}
