import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { IntegrationTabs } from "@/app/app/settings/integrations/integration-tabs";

const tabs = [
  { id: "arh", label: "AutoRemHub", content: createElement("p", null, "ARH settings") },
  { id: "rossko", label: "Rossko", content: createElement("p", null, "Rossko settings") },
  { id: "diagnostics", label: "Диагностика", content: createElement("p", null, "Diagnostic journal") },
];

describe("integration tabs", () => {
  it("shows exactly one active panel and keeps the others mounted but hidden", () => {
    const html = renderToStaticMarkup(createElement(IntegrationTabs, { tabs }));
    expect(html.match(/role="tab"/g)).toHaveLength(3);
    expect(html.match(/role="tabpanel"/g)).toHaveLength(3);
    expect(html.match(/aria-selected="true"/g)).toHaveLength(1);
    expect(html.match(/aria-selected="false"/g)).toHaveLength(2);
    expect(html.match(/hidden=""/g)).toHaveLength(2);
    expect(html).toMatch(/aria-controls="[^"]+-panel-arh" aria-selected="true" tabindex="0"/);
    expect(html).toMatch(/aria-controls="[^"]+-panel-diagnostics" aria-selected="false" tabindex="-1"/);
    expect(html).toContain("Diagnostic journal");
  });

  it("selects the first available tab when ARH is not exposed", () => {
    const html = renderToStaticMarkup(createElement(IntegrationTabs, { tabs: tabs.slice(1) }));
    expect(html).not.toContain("AutoRemHub");
    expect(html).toMatch(/aria-controls="[^"]+-panel-rossko" aria-selected="true" tabindex="0"/);
    expect(html.match(/hidden=""/g)).toHaveLength(1);
  });
});
