import Link from "next/link";
import { notFound } from "next/navigation";
import { ActionForm, Submit } from "@/components/form";
import { Badge, Card, PageTitle, td, th } from "@/components/ui";
import { requireSession } from "@/lib/auth";
import { holdingOverview } from "@/lib/services/holding";
import { isWorking } from "@/lib/services/staff";
import { assignHoldingEmployeeAction } from "./actions";

export default async function HoldingPage() {
  const session = await requireSession();
  if (!session.isHoldingOwner) notFound();
  const holding = await holdingOverview(session.companyId, session.userId);
  if (!holding) notFound();

  const activeBranches = holding.branches.filter(({ platformBlockedAt }) => !platformBlockedAt);
  const employees = new Map<string, { id: string; name: string; position: string | null; branches: Set<string> }>();
  for (const branch of activeBranches) {
    for (const employee of branch.employees.filter(isWorking)) {
      const key = employee.holdingStaffKey ?? employee.id;
      const group = employees.get(key);
      if (group) group.branches.add(branch.id);
      else employees.set(key, { ...employee, branches: new Set([branch.id]) });
    }
  }

  return <div className="space-y-4">
    <PageTitle actions={<Link href="/app/settings" className="text-sm text-blue-700 hover:underline">Настройки компании</Link>}>
      {holding.name}
    </PageTitle>
    <Card title="Филиалы">
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead><tr className="border-b">
            {["СТО", "Префикс", "Город", "Юрлица", "Доступ"].map((item) => <th key={item} scope="col" className={th}>{item}</th>)}
          </tr></thead>
          <tbody>{holding.branches.map((branch) => <tr key={branch.id} className="border-b border-slate-100">
            <td className={td}>{branch.name}</td>
            <td className={td}>{branch.branchPrefix}</td>
            <td className={td}>{branch.city || "—"}</td>
            <td className={td}>{branch.organizations.map(({ name, inn }) => inn ? `${name} (ИНН ${inn})` : name).join(", ") || "—"}</td>
            <td className={td}><Badge tone={branch.platformBlockedAt ? "red" : "green"}>{branch.platformBlockedAt ? "Заблокирована" : "Активна"}</Badge></td>
          </tr>)}</tbody>
        </table>
      </div>
    </Card>
    <Card title="Распределение сотрудников по СТО">
      <p className="mb-3 text-sm text-slate-600">Отметьте все СТО, в которых сотрудник работает. Для перевода снимите отметку с прежней СТО и выберите новую.</p>
      {!employees.size && <p className="text-sm text-slate-500">Действующих сотрудников пока нет.</p>}
      <div className="divide-y">
        {[...employees.values()].sort((a, b) => a.name.localeCompare(b.name, "ru")).map((employee) =>
          <ActionForm key={employee.id} action={assignHoldingEmployeeAction.bind(null, employee.id)} className="py-3" successMessage="Назначения сохранены">
            <fieldset disabled={session.cloudReadOnly} className="flex flex-wrap items-center gap-x-5 gap-y-2 text-sm">
              <legend className="mb-2 font-medium">{employee.name}{employee.position ? ` · ${employee.position}` : ""}</legend>
              {activeBranches.map((branch) => <label key={branch.id} className="flex items-center gap-2">
                <input type="checkbox" name="branchId" value={branch.id} defaultChecked={employee.branches.has(branch.id)} />
                {branch.name}
              </label>)}
              <Submit variant="ghost">Сохранить</Submit>
            </fieldset>
          </ActionForm>
        )}
      </div>
    </Card>
  </div>;
}
