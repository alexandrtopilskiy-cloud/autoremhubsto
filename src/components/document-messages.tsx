"use client";

import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";

type Message = { text: string; error: boolean };
const DocumentMessageContext = createContext<{
  message?: Message;
  setMessage: (message?: Message) => void;
} | null>(null);

export function DocumentMessages({ children, className }: { children: ReactNode; className?: string }) {
  const [message, setMessage] = useState<Message>();
  return <DocumentMessageContext.Provider value={{ message, setMessage }}>
    {className ? <div className={className}>{children}</div> : children}
  </DocumentMessageContext.Provider>;
}

export function useDocumentMessages() {
  return useContext(DocumentMessageContext);
}

export function DocumentNotice() {
  const message = useDocumentMessages()?.message;
  const ref = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (message?.error) ref.current?.scrollIntoView({ block: "nearest" });
  }, [message]);
  if (!message) return null;
  return <p ref={ref} role={message.error ? "alert" : "status"} className={
    `min-w-0 flex-1 basis-48 break-words text-sm ${message.error ? "text-red-700" : "text-green-700"}`
  }>{message.text}</p>;
}
