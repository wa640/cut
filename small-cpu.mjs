/* Single-thread whisper.cpp wrapper. The WASM heap has a hard 937.5 MiB limit. */
import load from './vendor-small/small-cpu.mjs';
export async function openSmall(response,size,report){
 if(!response?.body)throw Error('Whisper Smallのデータが保存されていません。');
 const wasm=await load({print:()=>{},printErr:()=>{}});
 const bytes=()=>wasm.HEAPU8.buffer.byteLength;
 const stats=()=>report(bytes());
 let model;
 try{
  stats();model=wasm._malloc(size);
  if(!model)throw Error('モデルを置くためのメモリが足りません。');
  stats();
  const reader=response.body.getReader();
  let at=0;
  try{
   while(true){
    const {value,done}=await reader.read();
    if(done)break;
    if(at+value.byteLength>size)throw Error('Whisper Smallの保存サイズが合いません。');
    wasm.HEAPU8.set(value,model+at);at+=value.byteLength;
   }
   if(at!==size)throw Error('Whisper Smallのデータが途中までしかありません。');
  }finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
  const code=wasm._sc_load(model,size);stats();
  if(code!==0)throw Error('Whisper Smallを開けませんでした（'+code+'）。');
 }catch(e){stats();throw e;}
 finally{if(model)wasm._free(model);}
 return {
   infer(pcm,tokens,start){
    let ptr;
    try{
     ptr=wasm._malloc(pcm.byteLength);
     if(!ptr)throw Error('音声を置くためのメモリが足りません。');
     wasm.HEAPF32.set(pcm,ptr>>>2);
     const r=wasm._sc_run(ptr,pcm.length,tokens);stats();
     if(!r)throw Error('Whisper Smallで区間を処理できませんでした。');
     const {text,words}=JSON.parse(wasm.UTF8ToString(r)),seconds=pcm.length/16000;
     const clip=x=>Math.max(0,Math.min(seconds,x/100));
     return {text,words:words.map(w=>({text:w.text,start:start+clip(w.l),end:start+Math.max(clip(w.l),clip(w.r)),timed:w.timed&&w.r>w.l,p:w.p}))};
    }catch(e){stats();throw e;}
    finally{if(ptr)wasm._free(ptr);}
   },
   dispose(){wasm._sc_close();},
 };
}
