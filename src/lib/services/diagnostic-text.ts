export function parseLaunchText(text:string) {
 const field=(name:string)=>text.match(new RegExp("^[ \\t]*"+name+"[ \\t]*:[ \\t]*([^\\r\\n]*)","mi"))?.[1]?.trim()||null;
 const vin=field("VIN")?.toUpperCase()??null;
 const time=field("Время испытания");
 const match=time?.match(/^(\d{4})-(\d{2})-(\d{2})\s+(\d{1,2}):(\d{2}):(\d{2})\s*(AM|PM)?$/i);
 let localDateTime:string|null=null;
 if(match && (!match[7] || (Number(match[4])>=1 && Number(match[4])<=12))){
  let hour=Number(match[4]);const meridiem=match[7]?.toUpperCase();
  if(meridiem&&hour>=1&&hour<=12)hour=hour%12+(meridiem==="PM"?12:0);
  const candidate=match[1]+"-"+match[2]+"-"+match[3]+"T"+String(hour).padStart(2,"0")+":"+match[5]+":"+match[6];
  const d=new Date(candidate+"Z");
  if(Number.isFinite(d.getTime())&&d.toISOString().slice(0,19)===candidate)localDateTime=candidate;
 }
 const rows=text.split(/\r?\n/).flatMap(line=>{
  const m=line.match(/^\s*([A-Z][0-9A-F]{4}|\d{5})\s+(.*)$/);
  return m?[{code:m[1],rawLine:line.trim(),text:m[2].trim()}]:[];
 });
 return {vin:vin&&/^[A-HJ-NPR-Z0-9]{17}$/.test(vin)?vin:null,localDateTime,year:field("Год выпуска"),make:field("Серии а/м"),mileage:field("Пробег"),software:field("Версия ПО а/м"),rows};
}
