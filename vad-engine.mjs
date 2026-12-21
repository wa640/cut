import {env,InferenceSession,Tensor} from './vendor-vad/ort.wasm.min.mjs';

export const RATE=16000,FRAME=512,CONTEXT=64,MAX_CHUNK=RATE*30;
export const MODEL_BYTES=2327524; // runtime also validates the pinned model SHA-256
export const MODEL_SHA256='1a153a22f4509e292a94e67d6f9b85e8deb25b4988682b7e174c65279d8788e3';
const BASE=new URL('./vendor-vad/',import.meta.url).href;
const MODEL=new URL('./silero-vad-v6.2.3.onnx',import.meta.url);

export async function createSileroEngine({modelBytes,locateRuntime=BASE}={}){
 const wasm=env.wasm;wasm.numThreads=1;wasm.proxy=false;wasm.wasmPaths=locateRuntime;
 if(!modelBytes){
   const response=await fetch(MODEL,{credentials:'same-origin',referrerPolicy:'no-referrer'});
   if(!response.ok)throw new Error('Silero VADのファイルを開けません。');
   modelBytes=new Uint8Array(await response.arrayBuffer());
 }
 if(!(modelBytes instanceof Uint8Array)||modelBytes.byteLength!==MODEL_BYTES)throw Error('Silero VADのファイルサイズが一致しません。');
 const hex=[...new Uint8Array(await crypto.subtle.digest('SHA-256',modelBytes))].map(x=>x.toString(16).padStart(2,'0')).join('');
 if(hex!==MODEL_SHA256)throw Error('Silero VADのファイルを確認できません。');
 const session=await InferenceSession.create(modelBytes,{
   executionProviders:['wasm'],executionMode:'sequential',enableCpuMemArena:false,enableMemPattern:false,
 });
 if(!['input','state','sr'].every(x=>session.inputNames.includes(x))||!['output','stateN'].every(x=>session.outputNames.includes(x))){
    await session.release();throw Error('Silero VADの入力・出力が一致しません。');
 }
 const sr=new Tensor('int64',BigInt64Array.of(BigInt(RATE)),[]);
 const window=new Float32Array(FRAME+CONTEXT),state=new Float32Array(256);
 const sampleInput=new Tensor('float32',window,[1,window.length]),stateInput=new Tensor('float32',state,[2,1,128]);
 let pending=0,seen=0,started=0,ended=false,released=false;
 async function frame(){
    let values;
    try{
      values=await session.run({input:sampleInput,state:stateInput,sr});
      const p=values.output.data[0],next=values.stateN.data;
      if(!Number.isFinite(p)||p<0||p>1||next.length!==state.length)throw Error('Silero VADの計算結果が不正です。');
      state.set(next);
      window.copyWithin(0,FRAME,FRAME+CONTEXT);
      pending=0;started+=FRAME;return p;
    }finally{if(values)for(const t of Object.values(values))t.dispose();}
 }
 return {
   async feed(pcm,{final=false}={}){
     if(ended||released)throw Error('音声判定は既に終了しました。');
     if(!(pcm instanceof Float32Array)||pcm.length>MAX_CHUNK||(!pcm.length&&!final))throw Error('音声判定に渡すPCMの長さが不正です。');
     const startSample=started, frames=new Float32Array(Math[final?'ceil':'floor']((pending+pcm.length)/FRAME));
     let pos=0,index=0;
     while(pos<pcm.length){
       const n=Math.min(pcm.length-pos,FRAME-pending);
       for(let i=0;i<n;i++){
         const x=pcm[pos+i];if(!Number.isFinite(x)||Math.abs(x)>1.0001)throw Error('音声判定に不正な値が含まれています。');
         window[CONTEXT+pending+i]=x;
       }
       pending+=n;pos+=n;
       if(pending===FRAME)frames[index++]=await frame();
     }
     seen+=pcm.length;
     if(final){
       ended=true;
       if(pending){window.fill(0,CONTEXT+pending);frames[index++]=await frame();}
     }
     return {frames,startSample,frameSamples:FRAME,sampleRate:RATE,endSample:seen,final:ended};
   },
   async dispose(){
     if(released)return;
     released=true;sampleInput.dispose();stateInput.dispose();sr.dispose();await session.release();
   },
 };
}
