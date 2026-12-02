import { redirect } from "next/navigation";
import { currentSession } from "@/lib/auth";

export default async function Home() {
  redirect(await currentSession() ? "/app" : "/login");
}
