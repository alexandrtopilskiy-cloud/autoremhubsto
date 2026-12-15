export async function register(){
 if(process.env.NEXT_RUNTIME === "nodejs"){
  if(process.env.STO_LOCAL_RUNTIME==="1")return;
  if(process.env.STO_ARH_REVOCATION_WORKER==="1"){
   const {runArhRevocationCycle}=await import("./lib/services/arh-revocation-cycle");
   const revocationState=globalThis as typeof globalThis & {stoArhRevocationTimer?:ReturnType<typeof setInterval>};
   if(!revocationState.stoArhRevocationTimer){
    let running=false;
    const tick=()=>{if(running)return;running=true;void runArhRevocationCycle().catch(()=>console.error("ARH_REVOCATION_CYCLE_FAILED")).finally(()=>{running=false;});};
    revocationState.stoArhRevocationTimer=setInterval(tick,60000);
    revocationState.stoArhRevocationTimer.unref();
   }
  }
  if(process.env.STO_DIAGNOSTIC_WORKER!=="1")return;
  const {runDiagnosticCycle}=await import("./lib/services/diagnostic-cycle");
  const state=globalThis as typeof globalThis & {stoDiagnosticTimer?:ReturnType<typeof setInterval>};
  if(state.stoDiagnosticTimer)return;
  const tick=()=>{void runDiagnosticCycle().catch(()=>console.error("DIAGNOSTIC_CYCLE_FAILED"));};
  state.stoDiagnosticTimer=setInterval(tick,15000);
  state.stoDiagnosticTimer.unref();
 }
}
