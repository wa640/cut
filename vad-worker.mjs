import {createSileroEngine} from './vad-engine.mjs';
let engine=null, busy=false,failed=false;
self.onmessage=async ({data:m})=>{
 const id=m?.id;
 if(!Number.isSafeInteger(id))return;
 if(busy){self.postMessage({id,error:'音声の判定は順番に処理してください。'});return;}
 busy=true;
 try{
   if(m.action==='init'){
     if(engine||failed)throw Error('音声判定を初期化できません。');
     engine=await createSileroEngine();
     self.postMessage({id,value:{ready:true,wasmBytes:globalThis.__coverageVadHeapBytes??null}});return;
   }
   if(m.action==='dispose'){
     await engine?.dispose();engine=null;failed=true;
     self.postMessage({id,value:{disposed:true}});return;
   }
   if(m.action==='feed'&&engine&&!failed){
     const value=await engine.feed(m.pcm,{final:m.final===true});
     value.wasmBytes=globalThis.__coverageVadHeapBytes??null;self.postMessage({id,value},[value.frames.buffer]);return;
   }
   throw Error('音声判定の操作が不正です。');
 }catch(error){failed=true;self.postMessage({id,error:String(error?.message||error)});}
 finally{busy=false;}
};
