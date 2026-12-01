import Link from "next/link";
import { Badge, Card, PageTitle, td, th } from "@/components/ui";
import { formatDate } from "@/lib/format";
import { requirePlatformAdmin } from "@/lib/platform-access";
import { listPlatformWorkshops, WORKSHOPS_PATH } from "@/lib/services/platform-admin";

export default async function WorkshopsPage() {
  await requirePlatformAdmin();
  const workshops = await listPlatformWorkshops();
  return <div className="space-y-4">
    <PageTitle>Управление СТО</PageTitle>
    <Card>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead><tr className="border-b">
            {["СТО", "Город", "Дата подключения", "Аккаунты", "Заказ-наряды", "Статус"].map((label) =>
              <th scope="col" key={label} className={th}>{label}</th>)}
          </tr></thead>
          <tbody>{workshops.map((workshop) => <tr key={workshop.id} className="border-b border-slate-100">
            <td className={td}><Link href={`${WORKSHOPS_PATH}/${workshop.id}`} className="font-medium text-blue-700 hover:underline">{workshop.name}</Link></td>
            <td className={td}>{workshop.city || "—"}</td>
            <td className={td}>{formatDate(workshop.createdAt)}</td>
            <td className={td}>{workshop._count.memberships}</td>
            <td className={td}>{workshop._count.workOrders}</td>
            <td className={td}><Badge tone={workshop.platformBlockedAt ? "red" : "green"}>{workshop.platformBlockedAt ? "Заблокирована" : "Подключена"}</Badge></td>
          </tr>)}</tbody>
        </table>
      </div>
    </Card>
  </div>;
}
