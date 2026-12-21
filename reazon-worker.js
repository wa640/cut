/* CPU-only native decoder hosted in a classic Worker. No media fetch. */
'use strict';
const CAP_BYTES=983040000;
const ROOT=new URL('./vendor-reazon/',self.location.href);
const urls=['sherpa-onnx-asr.js','sherpa-onnx-wasm-main-vad-asr.js'].map(x=>new URL(x,ROOT).href);
const names=['encoder.onnx','decoder.onnx','joiner.onnx','tokens.txt'];
let recognizer=null, modulePromise=null,tail=Promise.resolve();
const send=(id,p)=>postMessage({id,progress:p});
function stats(id){
 const wasmBytes=self.Module?.wasmMemoryBytes?.()??null;
 if(wasmBytes!=null&&wasmBytes>CAP_BYTES)throw Error('WASMの確保量が上限を超えました。');
 send(id,{phase:'memory',wasmBytes,jsHeapBytes:null});
}
function load(){
 return modulePromise??=new Promise((resolve,reject)=>{
  self.Module={
   locateFile(name){return new URL(name,ROOT).href;},
   print(){},printErr(){},
   onRuntimeInitialized:()=>resolve(self.Module),
   onAbort:why=>reject(Error(String(why||'WASMを初期化できません。'))),
  };
  importScripts(...urls);
 });
}
function modelFS(M){return M.FS??(typeof FS==="object"?FS:null);}
function releaseFiles(M){
 for(const filename of names){
  try{if(M.FS_unlink)M.FS_unlink('/'+filename);else modelFS(M)?.unlink?.('/'+filename);}catch{}
 }
}
self.onmessage=({data})=>{
 const {id,action}=data||{};
 if(!Number.isSafeInteger(id))return;
 tail=tail.then(async()=>{
  try{
   if(action==='init'){
    if(recognizer)throw Error('ReazonSpeechの読み込みが重複しています。');
    const M=await load();stats(id);
    send(id,{phase:'prepare',status:'session',backend:'wasm'});
    try{
     for(const name of names){
      const blob=data.models?.[name];
      if(!(blob instanceof Blob)||!blob.size)throw Error(name+' がありません。');
      const fs=modelFS(M);
      if(fs?.open&&fs?.write&&fs?.ftruncate){
       // One exact-size allocation avoids overlapping JS copies of the weights.
       // Read small blocks so we don't also hold a full-size ArrayBuffer.
       const f=fs.open('/'+name,'w');
       const rd=blob.stream().getReader();
       try{
        fs.ftruncate(f.fd,blob.size);
        let at=0;
        for(;;){
         const {done,value}=await rd.read();if(done)break;
         if(at+value.byteLength>blob.size)throw Error('モデルのサイズが合いません。');
         const n=fs.write(f,value,0,value.byteLength,at);
         if(n!==value.byteLength)throw Error('モデルを書き込めませんでした。');
         at+=n;
        }
        if(at!==blob.size)throw Error('モデルの読み込みが途中で止まりました。');
       }finally{fs.close(f);await rd.cancel().catch(()=>{});rd.releaseLock();}
      }else{
       M.FS_createDataFile('/',name,new Uint8Array(await blob.arrayBuffer()),true,false,true);
      }
     }
     recognizer=new OfflineRecognizer({
      featConfig:{sampleRate:16000,featureDim:80},
      modelConfig:{
       transducer:{encoder:'/encoder.onnx',decoder:'/decoder.onnx',joiner:'/joiner.onnx'},
       tokens:'/tokens.txt',numThreads:1,provider:'cpu',debug:0,
      },decodingMethod:'greedy_search',
     },M);
    }finally{releaseFiles(M);}
    stats(id);postMessage({id,value:true});return;
   }
   if(action==='dispose'){
    recognizer?.free();recognizer=null;
    postMessage({id,value:true});return;
   }
   if(action!=='infer'||!recognizer)throw Error('ReazonSpeechが準備されていません。');
   const pcm=data.pcm;
   if(!(pcm instanceof Float32Array)||!pcm.length||pcm.length>480000)throw Error('音声は16 kHz・30秒以下で渡してください。');
   const stream=recognizer.createStream();
   try{
    stream.acceptWaveform(16000,pcm);
    recognizer.decode(stream);
    const result=recognizer.getResult(stream);
    stats(id);postMessage({id,value:typeof result==='string'?JSON.parse(result):result});
   }finally{stream.free();}
  }catch(e){try{stats(id);}catch{}postMessage({id,error:e?.message||String(e)});}
 });
};
