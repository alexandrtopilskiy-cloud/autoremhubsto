"use client";

import { useState, useTransition } from "react";
import { checkEuroavtoConnectionAction } from "./actions";

export function CheckEuroavtoButton() {
  const [isPending, startTransition] = useTransition();
  const [result, setResult] = useState<{ ok?: boolean; message?: string; error?: string } | null>(null);

  const handleCheck = () => {
    setResult(null);
    startTransition(async () => {
      const res = await checkEuroavtoConnectionAction();
      setResult(res);
    });
  };

  return (
    <div className="flex flex-col gap-1">
      <button
        type="button"
        onClick={handleCheck}
        disabled={isPending}
        className="rounded-md border border-slate-300 bg-white px-3 py-2 text-sm font-medium hover:bg-slate-50 disabled:opacity-50"
      >
        {isPending ? "Проверка..." : "Проверить подключение"}
      </button>
      
      {result?.error && <span className="text-xs text-red-600">{result.error}</span>}
      {result?.ok && <span className="text-xs text-green-600">✓ {result.message}</span>}
    </div>
  );
}
