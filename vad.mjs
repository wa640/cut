export function createVAD(){
 const worker=new Worker(new URL('./vad-worker.mjs',import.meta.url),{type:'module',name:'silero-local-vad'});
 let id=0,pending=null,closed=false;
 function fail(error){if(pending){pending.reject(error);pending=null;}}
 worker.onmessage=({data})=>{
   if(!pending||pending.id!==data.id)return;
   if(data.error){fail(Error(data.error));return;}
   const p=pending;pending=null;p.resolve(data.value);
 };
 worker.onerror=e=>{fail(Error(e.message||'音声判定を開始できません。'));close();};
 worker.onmessageerror=()=>{fail(Error('音声判定の応答を読み取れません。'));close();};
 function send(action,params={},transfer=[]){
   if(closed||pending)return Promise.reject(Error('音声の判定は順番に処理してください。'));
   return new Promise((resolve,reject)=>{
      pending={id:++id,resolve,reject};
      try{worker.postMessage({id,action,...params},transfer);}catch(e){fail(e);}
   });
 }
 function close(){if(!closed){closed=true;worker.terminate();fail(new DOMException('中止しました','AbortError'));}}
 return {
   init:()=>send('init'),
   feed:(pcm,{final=false,transfer=false}={})=>{
      if(!(pcm instanceof Float32Array))return Promise.reject(TypeError('16 kHz モノラル Float32Array が必要です。'));
      const direct=transfer&&pcm.buffer instanceof ArrayBuffer&&pcm.byteOffset===0&&pcm.byteLength===pcm.buffer.byteLength;
      const data=direct?pcm:pcm.slice();
      return send('feed',{pcm:data,final},[data.buffer]);
   },
   dispose:()=>send('dispose'),
   close,
 };
}
