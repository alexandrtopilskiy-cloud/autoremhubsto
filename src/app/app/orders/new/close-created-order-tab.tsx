"use client";

import { useEffect } from "react";
import { CLOSE_TAB_EVENT } from "@/components/app-shell/tab-title";

export function CloseCreatedOrderTab() {
  useEffect(() => {
    window.dispatchEvent(new CustomEvent(CLOSE_TAB_EVENT, { detail: { path: "/app/orders/new" } }));
    const address = new URL(window.location.href);
    address.searchParams.delete("created");
    window.history.replaceState(null, "", address);
  }, []);
  return null;
}
