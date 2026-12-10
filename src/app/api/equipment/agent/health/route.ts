import { prisma } from "@/lib/db";
import { authenticateEquipmentAgent } from "@/lib/services/equipment-agent-auth";
import { z } from "zod";
const schema=z.object({status:z.enum(["OK","UNAUTHORIZED","REJECTED","TRANSPORT"])}).strict();
export async function POST(request:Request){
 const agent=await authenticateEquipmentAgent(request);
 if(!agent)return Response.json({error:"unauthorized"},{status:401});
 const raw=await request.text();
 if(raw.length>256)return Response.json({error:"invalid body"},{status:400});
 let data:unknown;
 try{data=JSON.parse(raw);}catch{return Response.json({error:"invalid JSON"},{status:400});}
 const parsed=schema.safeParse(data);
 if(!parsed.success)return Response.json({error:"invalid status"},{status:400});
 await prisma.equipmentDevice.updateMany({where:{id:agent.id,companyId:agent.companyId,enabled:true},data:{standCheckedAt:new Date(),standHealth:parsed.data.status}});
 console.info(JSON.stringify({component:"equipment",event:"stand_health",deviceId:agent.id,status:parsed.data.status}));
 return Response.json({ok:true},{headers:{"Cache-Control":"no-store"}});
}
