export function alignmentDueDate(performedAt:Date):Date{
 const due=new Date(performedAt);
 const day=due.getUTCDate();
 due.setUTCDate(1);
 due.setUTCMonth(due.getUTCMonth()+6);
 const last=new Date(due);
 last.setUTCMonth(last.getUTCMonth()+1,0);
 due.setUTCDate(Math.min(day,last.getUTCDate()));
 return due;
}
export function isAlignmentOverdue(performedAt:Date,now:Date):boolean{
 return Number.isFinite(performedAt.getTime())&&now.getTime()>alignmentDueDate(performedAt).getTime();
}
