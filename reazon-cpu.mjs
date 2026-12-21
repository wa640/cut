import {alignReazon} from './reazon-time.mjs';
const paths={
 'encoder.onnx':'encoder-epoch-99-avg-1.int8.onnx',
 'decoder.onnx':'decoder-epoch-99-avg-1.onnx',
 'joiner.onnx':'joiner-epoch-99-avg-1.int8.onnx',
 'tokens.txt':'tokens.txt',
};
export async function openReazon({spec,response,progress}){
 const models={};
 for(const [name,path] of Object.entries(paths)){
  const r=await response(path);
  if(!r?.ok)throw Error('保存済みのモデルを読み出せません：'+path);
  const blob=await r.blob();
  if(blob.size!==spec.files[path])throw Error('保存済みのモデルのサイズが合いません：'+path);
  models[name]=blob;
 }
 const worker=new Worker(new URL('./reazon-worker.js',import.meta.url),{name:'silencecut-reazonspeech-cpu'});
 const waiting=new Map();let serial=0,closed=false;
 const stop=error=>{
  for(const v of waiting.values())v.reject(error);waiting.clear();
  if(!closed){closed=true;worker.terminate();}
 };
 worker.onerror=event=>stop(Error(event.message||'ReazonSpeechワーカーが停止しました。'));
 worker.onmessageerror=()=>stop(Error('ReazonSpeechワーカーの結果を読めません。'));
 worker.onmessage=({data})=>{
  const q=waiting.get(data?.id);if(!q)return;
  if(data.progress){q.report?.(data.progress);return;}
  waiting.delete(data.id);if(data.error)q.reject(Error(data.error));else q.resolve(data.value);
 };
 function call(action,fields,report,transfers=[]){
  if(closed)return Promise.reject(Error('ReazonSpeechを停止しました。'));
  return new Promise((resolve,reject)=>{
   const id=++serial;waiting.set(id,{resolve,reject,report});
   try{worker.postMessage({id,action,...fields},transfers);}catch(e){waiting.delete(id);reject(e);}
  });
 }
 try{await call('init',{models},progress);}
 catch(e){stop(e);throw e;}
 return {
  async infer(pcm,start,report){
   const seconds=pcm.length/16000;
   const raw=await call('infer',{pcm},report,[pcm.buffer]);
   return alignReazon(raw,{start,seconds});
  },
  async dispose(){
   try{await call('dispose',{});}finally{stop(new DOMException('終了','AbortError'));}
  },
 };
}
