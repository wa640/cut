import { MODELS, MODEL_CACHE, modelURL } from './asr-models.mjs';
export { MODELS, ASR_RUNTIME_ASSETS } from './asr-models.mjs';

export async function cachedASR(model='small') {
  const m=MODELS[model];
  if(!m || !Object.hasOwn(MODELS,model) || !globalThis.caches) return false;
  const c=await caches.open(MODEL_CACHE);
  for(const name of Object.keys(m.files)) if(!await c.match(modelURL(m,name))) return false;
  return true;
}

export function createASR({onProgress=()=>{}}={}) {
  const w=new Worker(new URL('./asr-worker.mjs',import.meta.url),{type:'module',name:'silencecut-local-asr'});
  const waiting=new Map();
  let serial=0, closed=false;
  function fail(error) {
    for(const {reject} of waiting.values()) reject(error);
    waiting.clear();
  }
  w.onmessage=({data})=>{
    const pending=waiting.get(data?.id);
    if(!pending) return;
    if(data.progress) {onProgress(data.progress);return;}
    waiting.delete(data.id);
    if(data.error) pending.reject(Object.assign(new Error(data.error),{code:data.code}));
    else pending.resolve(data.value);
  };
  w.onerror=(e)=>fail(Object.assign(new Error(e.message||'文字起こしの準備に失敗しました。'),{code:'ASR_WORKER'}));
  w.onmessageerror=()=>fail(Object.assign(new Error('文字起こしの途中で結果を受け取れませんでした。'),{code:'ASR_WORKER'}));
  function call(data,transfer=[]) {
    if(closed)return Promise.reject(new Error('文字起こしを停止しました。'));
    return new Promise((resolve,reject)=>{
      const id=++serial;
      waiting.set(id,{resolve,reject});
      try{w.postMessage({...data,id},transfer);}
      catch(e){waiting.delete(id);reject(e);}
    });
  }
  return {
    init:(options={})=>call({action:'init',options}),
    infer:(input,options={})=>{
      if(!(input instanceof Float32Array)) return Promise.reject(new TypeError('16 kHz mono Float32Array が必要です。'));
      const exclusive=options.transfer===true&&input.byteOffset===0&&input.byteLength===input.buffer.byteLength&&input.buffer instanceof ArrayBuffer;
      const pcm=exclusive?input:input.slice();
      return call({action:'infer',pcm,options},[pcm.buffer]);
    },
    dispose:()=>call({action:'dispose'}),
    close(){
      if(closed)return;
      closed=true;w.terminate();fail(new DOMException('文字起こしを停止しました。','AbortError'));
    },
  };
}
