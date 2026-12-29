import { notFound } from "next/navigation";
import { Card, Field, Input, PageTitle, Select, td, th } from "@/components/ui";
import { Pager } from "@/components/list-view";
import { requireSession } from "@/lib/auth";
import { formatQty } from "@/lib/format";
import { paginate, parseListQuery } from "@/lib/list-query";
import { formatRub } from "@/lib/money";
import { can } from "@/lib/permissions";
import { listGroups } from "@/lib/services/catalog";
import { stockBalances } from "@/lib/services/stock";

const PATH = "/app/reports/stock";

export default async function StockPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const s = await requireSession();
  if (!can(s.perms, "stock")) notFound();
  const query = parseListQuery(await searchParams, {
    sorts: ["name"], sort: "name", dir: "asc", filters: ["run", "group", "article", "brand", "deficit"],
  });
  const { q, f: { run, group, article, brand, deficit } } = query;
  const generated = run === "1";
  const [rows, groups] = await Promise.all([
    generated ? stockBalances(s.companyId, q, { groupId: group, article, brand, deficit: deficit === "1", nonzero: true, all: true }) : [],
    listGroups(s.companyId),
  ]);
  const page = paginate(rows, query);
  const costs = s.perms.flags.costs;
  return (
    <div className="flex flex-col gap-4">
      <PageTitle tab="Склад">Склад</PageTitle>
      <Card>
        <form action={PATH} method="get" className="flex flex-wrap items-end gap-3">
          <input type="hidden" name="run" value="1" />
          {query.per !== 50 && <input type="hidden" name="per" value={query.per} />}
          <Field label="Поиск" className="min-w-56 flex-1">
            <Input name="q" defaultValue={q} placeholder="Наименование, артикул, производитель или штрихкод" />
          </Field>
          <Field label="Артикул"><Input name="article" defaultValue={article} /></Field>
          <Field label="Производитель"><Input name="brand" defaultValue={brand} /></Field>
          <Field label="Группа">
            <Select name="group" defaultValue={group ?? ""}>
              <option value="">Все группы</option>
              {groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
              <option value="none">Без группы</option>
            </Select>
          </Field>
          <label className="flex items-center gap-1 pb-2 text-sm">
            <input type="checkbox" name="deficit" value="1" defaultChecked={deficit === "1"} /> Только ниже минимума
          </label>
          <button type="submit" className="silver-primary rounded-lg px-4 py-2 text-sm font-medium">Сформировать</button>
        </form>
      </Card>
      <Card>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b">
                <th scope="col" className={th}>Наименование ЗЧ</th>
                <th scope="col" className={th}>Артикул</th>
                <th scope="col" className={th}>Производитель</th>
                <th scope="col" className={`${th} text-right`}>Количество на складе</th>
                <th scope="col" className={`${th} text-right`}>Резерв</th>
                <th scope="col" className={`${th} text-right`}>Доступно</th>
                {costs && <th scope="col" className={`${th} text-right`}>Стоимость остатка</th>}
              </tr>
            </thead>
            <tbody>
              {page.rows.map((r) => (
                <tr key={r.id} className="border-b last:border-0">
                  <td className={td}>{r.name}</td>
                  <td className={td}>{r.article}</td>
                  <td className={td}>{r.brand}</td>
                  <td className={`${td} text-right whitespace-nowrap ${r.qty < 0 ? "text-red-600" : ""}`}>
                    {formatQty(r.qty)} {r.unit}
                  </td>
                  <td className={`${td} text-right whitespace-nowrap`}>{formatQty(r.reserved)}</td>
                  <td className={`${td} text-right whitespace-nowrap ${r.available < 0 ? "text-red-600" : ""}`}>{formatQty(r.available)}</td>
                  {costs && <td className={`${td} text-right whitespace-nowrap`}>{formatRub(r.value)}</td>}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {generated && !rows.length && <p role="status" className="px-2 py-3 text-sm text-slate-600">Нет позиций с ненулевым остатком по выбранным фильтрам.</p>}
        {generated && <Pager path={PATH} query={query} total={page.total} page={page.page} pages={page.pages} />}
      </Card>
    </div>
  );
}
