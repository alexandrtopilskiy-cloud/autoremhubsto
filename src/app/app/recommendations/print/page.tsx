import { notFound } from "next/navigation";
import { PrintButton } from "@/app/app/orders/[id]/print/print-button";
import { requireSession } from "@/lib/auth";
import { formatDate, formatQty, vehicleTitle } from "@/lib/format";
import { can } from "@/lib/permissions";
import { prisma } from "@/lib/db";

export default async function PrintRecommendations() {
  const session = await requireSession();
  if (!can(session.perms, "orders", "VIEW")) notFound();
  const list = await prisma.recommendationDocument.findMany({
    where: { companyId: session.companyId, lines: { some: {} } },
    include: { vehicle: true, lines: { orderBy: [{ kind: "asc" }, { position: "asc" }] } },
    orderBy: [{ updatedAt: "desc" }, { id: "asc" }],
  });
  return (
    <div className="mx-auto max-w-3xl bg-white p-8 text-sm print:p-0">
      <div className="mb-4 flex justify-between print:hidden">
        <span className="text-slate-500">Предпросмотр печати</span>
        <PrintButton />
      </div>
      <h1 className="mb-4 text-lg font-bold">Рекомендации по автомобилям на {formatDate(new Date())}</h1>
      {list.map((document) => (
        <div key={document.id} className="mb-4 break-inside-avoid">
          <p className="font-semibold">{vehicleTitle(document.vehicle)} {document.vehicle.vin}</p>
          <ul className="list-disc pl-5">
            {document.lines.map((line) => (
              <li key={line.id}>
                {line.name} × {formatQty(Number(line.qty))}{line.kind === "WORK" ? " ч." : ` ${line.unit ?? "шт."}`}
                {line.comment && ` (${line.comment})`}
              </li>
            ))}
          </ul>
        </div>
      ))}
      {!list.length && <p>Рекомендаций нет.</p>}
    </div>
  );
}
