import type { MenuIcon } from "@/lib/nav";

// Заполненные силуэты с просветами, чтобы детали различались в компактном меню.
const menuPaths = {
  // Передняя часть автомобиля.
  service: "M5.2 4.5a2 2 0 0 1 1.8-1h6a2 2 0 0 1 1.8 1l2.1 4.3 1 1a2 2 0 0 1 .6 1.4v4a1 1 0 0 1-1 1H17v1a1 1 0 0 1-1 1h-1a1 1 0 0 1-1-1v-1H6v1a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-1h-.5a1 1 0 0 1-1-1v-4a2 2 0 0 1 .6-1.4l1-1ZM6.7 5.5 5.1 9h9.8l-1.6-3.5ZM4 11.5v2h3v-2Zm9 0v2h3v-2Z",
  // Часы с вырезанными стрелками.
  schedule: "M10 1.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17ZM9 5h2v4.6l3.2 1.8-1 1.8L9 10.8Z",
  // Ящики на поддоне.
  stock: "M7 2h6a1 1 0 0 1 1 1v5H6V3a1 1 0 0 1 1-1Zm2 1.5V6h2V3.5ZM3 9.5h6.2V16H2v-5.5a1 1 0 0 1 1-1Zm1 1.5v2h2v-2Zm6.8-1.5H17a1 1 0 0 1 1 1V16h-7.2Zm3.2 1.5v2h2v-2ZM2 17.5h16v1H2Z",
  // Монеты и рубль.
  money: "M8.5 2a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13Zm-2 2.8h3a2.1 2.1 0 0 1 0 4.2H8v.8h2.5V11H8v1.1H6.5V11H5.4V9.8h1.1V9H5.4V7.8h1.1ZM8 6v1.8h1.4a.9.9 0 0 0 0-1.8Zm8.4 2A6.4 6.4 0 0 1 9 17.1 5.6 5.6 0 1 0 16.4 8Z",
  reports: "M9 2a8 8 0 1 0 9 9H9Zm2 0v7h7a8 8 0 0 0-7-7Z",
  // Картотека.
  catalog: "M3 3h7l2 2h5a1 1 0 0 1 1 1v2H2V4a1 1 0 0 1 1-1Zm-1 6.5h16v6.8a1.2 1.2 0 0 1-1.2 1.2H3.2A1.2 1.2 0 0 1 2 16.3Zm5 2.3v2.1h6v-2.1Z",
  // Три регулятора.
  manage: "M4 2h2v3h2v4H6v9H4V9H2V5h2Zm5 0h2v9h2v4h-2v3H9v-3H7v-4h2Zm5 0h2v3h2v4h-2v9h-2V9h-2V5h2Z",
  help: "M4 2h12a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H8l-5 3.5V15a2 2 0 0 1-1-1.8V4a2 2 0 0 1 2-2Zm6 2.3c-1.8 0-3.1 1.1-3.2 2.7h1.8c.1-.7.6-1.1 1.4-1.1.7 0 1.2.4 1.2 1 0 .4-.3.7-.9 1.1-.9.5-1.3 1.1-1.3 2.1h1.7c0-.5.2-.8.8-1.2.8-.5 1.5-1.1 1.5-2.1 0-1.5-1.2-2.5-3-2.5Zm-1 7v1.7h1.8v-1.7Z",
  developer: "M4 3h12a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2Zm1 4.3 2.5 2.6L5 12.5l1.2 1.2 3.7-3.8-3.7-3.8ZM11 12v1.5h4V12Z",
  workstation: "M3 2.5h14A1.5 1.5 0 0 1 18.5 4v9a1.5 1.5 0 0 1-1.5 1.5h-5V17h3v1.5H5V17h3v-2.5H3A1.5 1.5 0 0 1 1.5 13V4A1.5 1.5 0 0 1 3 2.5Zm10.2 3.1-4.1 4L7 7.5 5.7 8.8l3.4 3.4 5.4-5.3Z",
  logout: "M3 2h8v4H9V4H5v12h4v-2h2v4H3Zm11 3 5 5-5 5-1.5-1.6 2.3-2.4H8V9h6.8l-2.3-2.4Z",
  collapse: "M3.5 2.5h13A1.5 1.5 0 0 1 18 4v12a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 2 16V4a1.5 1.5 0 0 1 1.5-1.5ZM5 4.5v11h2v-11Zm7.4 2.3L9 10l3.4 3.2 1.2-1.3-2-1.9 2-1.9Z",
  expand: "M3.5 2.5h13A1.5 1.5 0 0 1 18 4v12a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 2 16V4a1.5 1.5 0 0 1 1.5-1.5ZM5 4.5v11h2v-11Zm5 3.6 2 1.9-2 1.9 1.2 1.3 3.4-3.2-3.4-3.2Z",
  burger: "M2 3a1 1 0 0 1 1-1h5a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1Zm9 0a1 1 0 0 1 1-1h5a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1h-5a1 1 0 0 1-1-1Zm-9 9a1 1 0 0 1 1-1h5a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1Zm9 0a1 1 0 0 1 1-1h5a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1h-5a1 1 0 0 1-1-1Z",
  submenu: "M7 4.5v11l8-5.5Z",
} satisfies Record<MenuIcon | "logout" | "collapse" | "expand" | "burger" | "submenu", string>;

const toolbarPaths = {
  search: "M9 15a6 6 0 1 0 0-12 6 6 0 0 0 0 12Z M13.5 13.5 17 17",
  close: "M5 5l10 10 M15 5 5 15",
};

type IconName = keyof typeof menuPaths | keyof typeof toolbarPaths;

export function Icon({ name, className = "h-5 w-5" }: { name: IconName; className?: string }) {
  return (
    <svg viewBox="0 0 20 20" className={className} aria-hidden="true">
      {name === "search" || name === "close" ? (
        <path d={toolbarPaths[name]} fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" />
      ) : (
        <path d={menuPaths[name]} fill="currentColor" fillRule="evenodd" />
      )}
    </svg>
  );
}
