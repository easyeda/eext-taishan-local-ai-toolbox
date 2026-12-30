// Each editor embeds this adapter in its own scope. The original caller still
// handles cancellation, user-facing errors and cleanup.
async function rkCadTask(stage,work,onCancel){
 const tool=document.documentElement.dataset.tspPanel;
 const title=tool==='shell'?'PCB 外壳生成':'器件 3D 建模';
 const meter=parent.rkLocalProgress(title,stage,onCancel,tool);
 try{
  const result=await work(meter);
  meter.throwIfCancelled();
  meter.done();
  return result;
 }catch(error){
  meter.fail(error);
  throw error;
 }
}
