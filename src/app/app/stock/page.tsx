import { redirect } from "next/navigation";
import { previewHref } from "@/lib/list-query";

export default async function StockPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const params = await searchParams;
  redirect(previewHref("/app/reports/stock", params, typeof params.preview === "string" ? params.preview : undefined));
}
