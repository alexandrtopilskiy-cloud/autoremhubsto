import { requireSession } from "@/lib/auth";
import { can } from "@/lib/permissions";
import { prisma } from "@/lib/db";
import { isLocalRuntime } from "@/lib/local-runtime";
import { createHash } from "node:crypto";

export const runtime = "nodejs";
export async function GET(request: Request, {params}: {params: Promise<{id:string}>}) {
 const s = await requireSession();
 if (isLocalRuntime() || !can(s.perms,"orders","VIEW")) return new Response(null,{status:403});
 const {id}=await params;
 const result=await prisma.equipmentResult.findFirst({where:{equipmentOrder:{companyId:s.companyId,workOrderId:id}},select:{pdf:true,sha256:true}});
 if (!result) return new Response(null,{status:404});
 if (createHash("sha256").update(result.pdf).digest("hex")!==result.sha256) {
  console.error(JSON.stringify({component:"equipment",event:"report_integrity_failed",workOrderId:id}));
  return new Response(null,{status:500});
 }
 const disposition=new URL(request.url).searchParams.get("download")==="1"?"attachment":"inline";
 return new Response(new Uint8Array(result.pdf),{headers:{"Content-Type":"application/pdf","Content-Disposition":disposition+'; filename="alignment-report.pdf"',"Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff"}});
}
