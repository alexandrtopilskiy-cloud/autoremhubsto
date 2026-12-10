import { Card, PageTitle } from "@/components/ui";
import { requirePlatformAdmin } from "@/lib/platform-access";
import { listPlatformWorkshops } from "@/lib/services/platform-admin";
import { EmployeeImportForm } from "./form";

export default async function DatabaseImportPage({ searchParams }: { searchParams: Promise<{ companyId?: string }> }) {
  await requirePlatformAdmin();
  const workshops = await listPlatformWorkshops();
  const { companyId } = await searchParams;
  return <div className="space-y-4">
    <PageTitle>Импорт базы данных</PageTitle>
    <Card title="1. Сотрудники">
      <EmployeeImportForm workshops={workshops.map((w) => ({ id: w.id, name: w.name }))} selected={companyId ?? ""} />
    </Card>
  </div>;
}
