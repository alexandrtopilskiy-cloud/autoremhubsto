import {spawn} from "node:child_process";
export async function extractPdfText(pdf:Uint8Array):Promise<string>{
 if(pdf.byteLength>24*1024*1024||Buffer.from(pdf.subarray(0,5)).toString()!=="%PDF-")throw new Error("INVALID_PDF");
 return new Promise((resolve,reject)=>{
  const child=spawn("pdftotext",["-layout","-enc","UTF-8","-","-"],{stdio:["pipe","pipe","pipe"],shell:false});
  const chunks:Buffer[]=[];let size=0;let settled=false;
  const finish=(error?:Error)=>{if(settled)return;settled=true;clearTimeout(timer);if(error){child.kill("SIGKILL");reject(error);}else resolve(Buffer.concat(chunks).toString("utf8"));};
  const timer=setTimeout(()=>finish(new Error("PDF_TIMEOUT")),15000);
  child.on("error",()=>finish(new Error("PDF_EXTRACTOR_UNAVAILABLE")));
  child.stdout.on("data",(chunk:Buffer)=>{size+=chunk.length;if(size>4*1024*1024)finish(new Error("PDF_TEXT_LIMIT"));else chunks.push(chunk);});
  child.stderr.resume();
  child.stdin.on("error",()=>finish(new Error("PDF_INPUT_FAILED")));
  child.on("close",code=>finish(code===0?undefined:new Error("PDF_EXTRACTION_FAILED")));
  child.stdin.end(pdf);
 });
}
