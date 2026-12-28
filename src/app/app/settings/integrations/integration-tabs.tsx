"use client";

import * as React from "react";

type IntegrationTab = {
  id: string;
  label: string;
  content: React.ReactNode;
};

/** Keep panels mounted so switching services does not discard unsaved inputs or action feedback. */
export function IntegrationTabs({ tabs }: { tabs: IntegrationTab[] }) {
  const prefix = React.useId();
  const [selected, setSelected] = React.useState(tabs[0]?.id ?? "");
  const active = tabs.some(tab => tab.id === selected) ? selected : tabs[0]?.id;
  const buttons = React.useRef<Record<string, HTMLButtonElement | null>>({});

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <div role="tablist" aria-label="Интеграции" className="flex flex-wrap gap-x-6 gap-y-1 border-b border-slate-200">
        {tabs.map((tab, index) => (
          <button
            key={tab.id}
            ref={element => { buttons.current[tab.id] = element; }}
            type="button"
            role="tab"
            id={`${prefix}-tab-${tab.id}`}
            aria-controls={`${prefix}-panel-${tab.id}`}
            aria-selected={tab.id === active}
            tabIndex={tab.id === active ? 0 : -1}
            onClick={() => setSelected(tab.id)}
            onKeyDown={event => {
              let nextIndex: number;
              switch (event.key) {
                case "ArrowRight": nextIndex = (index + 1) % tabs.length; break;
                case "ArrowLeft": nextIndex = (index + tabs.length - 1) % tabs.length; break;
                case "Home": nextIndex = 0; break;
                case "End": nextIndex = tabs.length - 1; break;
                default: return;
              }
              event.preventDefault();
              const next = tabs[nextIndex];
              if (next) {
                setSelected(next.id);
                buttons.current[next.id]?.focus();
              }
            }}
            className={`-mb-px border-b-2 py-2 text-[15px] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 ${tab.id === active ? "border-blue-500 font-medium text-blue-600" : "border-transparent text-slate-600 hover:text-blue-600"}`}
          >
            {tab.label}
          </button>
        ))}
      </div>
      {tabs.map(tab => (
        <div
          key={tab.id}
          role="tabpanel"
          id={`${prefix}-panel-${tab.id}`}
          aria-labelledby={`${prefix}-tab-${tab.id}`}
          hidden={tab.id !== active}
          className={tab.id === active ? "grid min-w-0 grid-cols-1 gap-4 md:grid-cols-2" : "hidden"}
        >
          {tab.content}
        </div>
      ))}
    </div>
  );
}
