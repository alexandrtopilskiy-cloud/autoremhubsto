import Link from "next/link";
import { notFound } from "next/navigation";
import { PageTitle } from "@/components/ui";
import { requireSession } from "@/lib/auth";
import { vehicleTitle } from "@/lib/format";
import { can } from "@/lib/permissions";
import { recommendationDocument } from "@/lib/services/recommendations";
import { RecommendationSections } from "../sections";
import { RecommendationOrderTransfer } from "../order-transfer";

export default async function RecommendationPage({ params }: { params: Promise<{ id: string }> }) {
  const session = await requireSession();
  const { id } = await params;
  const document = await recommendationDocument(session.companyId, id);
  if (!document || !can(session.perms, "orders", "VIEW")) notFound();
  const vehicle = vehicleTitle(document.vehicle);
  const editable = !session.cloudReadOnly && can(session.perms, "orders", "EDIT");
  const sections = <RecommendationSections document={document} editable={editable} canPrice={session.perms.flags.prices} />;
  return (
    <div className="flex flex-col gap-4">
      <PageTitle tab={`Рекомендации · ${vehicle}`} actions={<Link href="/app/recommendations" className="text-sm text-blue-700 hover:underline">К списку</Link>}>
        Рекомендации · {vehicle}
      </PageTitle>
      <div className="flex flex-wrap gap-x-4 text-sm text-slate-600">
        {document.vehicle.vin && <span>VIN {document.vehicle.vin}</span>}
        <span>Менеджер: {document.manager?.name ?? "Не указан"}</span>
      </div>
      {editable ? (
        <RecommendationOrderTransfer documentId={document.id} lineIds={document.lines.map((line) => line.id)} canCreate={can(session.perms, "orders", "CREATE")}>
          {sections}
        </RecommendationOrderTransfer>
      ) : sections}
    </div>
  );
}
