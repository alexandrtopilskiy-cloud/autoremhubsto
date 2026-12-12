export async function register(){
 if(process.env.NEXT_RUNTIME === "nodejs"){
  if(process.env.STO_LOCAL_RUNTIME==="1"||process.env.STO_DIAGNOSTIC_WORKER!=="1")return;
  const {runDiagnosticCycle}=await import("./lib/services/diagnostic-cycle");
  const state=globalThis as typeof globalThis & {stoDiagnosticTimer?:ReturnType<typeof setInterval>};
  if(state.stoDiagnosticTimer)return;
  const tick=()=>{void runDiagnosticCycle().catch(()=>console.error("DIAGNOSTIC_CYCLE_FAILED"));};
  state.stoDiagnosticTimer=setInterval(tick,15000);
  state.stoDiagnosticTimer.unref();
 }
}
