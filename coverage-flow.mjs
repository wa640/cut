import {createASR,cachedASR} from './asr.mjs';
import {readMono16} from './audio.mjs';
import {coverageStats,rescueUnits,rescuedWords,estimateVoice,coverageWindows} from './coverage.mjs';
const stopError=()=>new DOMException('処理を中止しました。','AbortError');
function live(signal){if(signal?.aborted)throw signal.reason||stopError();}
async function limited(p,ms){
 let timer;
 try{return await Promise.race([p,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('処理の応答がありませんでした。')),ms);})]);}
 finally{clearTimeout(timer);}
}
export async function voiceSweep({pcm,end,rms,peaks,signal,onProgress=()=>{}}){
 let vad,prob=null,mode='Silero VAD＋音量',warning;
 const close=()=>vad?.close();
 signal?.addEventListener('abort',close,{once:true});
 try{
  const {createVAD}=await import('./vad.mjs');
  live(signal);vad=createVAD();
  await limited(vad.init(),35000);
  prob=new Float32Array(Math.ceil(Math.round(end*16000)/512));
  for(let a=0;a<end-1e-7;a+=8){
   live(signal);
   const b=Math.min(end,a+8),data=await readMono16(pcm,a,b);
   const r=await limited(vad.feed(data,{final:b>=end-1e-7,transfer:true}),40000);
   prob.set(r.frames,Math.round(r.startSample/512));
   onProgress({phase:'voice',at:b,total:end,wasmBytes:r.wasmBytes});
  }
 }catch(e){
  live(signal);prob=null;mode='音量のみ';warning='VADが使えなかったため、音量だけで推定しました。';
 }finally{
  if(vad&&!signal?.aborted)try{await limited(vad.dispose(),750);}catch{}
  close();signal?.removeEventListener('abort',close);
 }
 live(signal);
 const voice=estimateVoice({rms,peaks,prob,duration:end});
 return {voice,windows:coverageWindows(voice,rms,end),mode,warning};
}

/** Retry holes only. Reazon and compact Base never occupy WASM at once. */
export async function fillCoverage({pcm,voice,words,duration,signal,checkpoint={},persist=async()=>{},
  onProgress=()=>{},skipBase=false,skipReazon=false,scanMode=''}){
 const initial=coverageStats(voice,words,duration);
 const stored=checkpoint.reazon??(checkpoint.reazon=[]);
 const storedBase=checkpoint.base??(checkpoint.base=[]);
 const errors=[];
 async function phase(model,units,saved,existing){
  let worker=null,loaded=0,now=-1,bytes=null,done=0;
  const close=()=>{worker?.close();worker=null;};
  signal?.addEventListener('abort',close,{once:true});
  try{
   if(!units.length)return;
   if(units.every((u,i)=>Array.isArray(saved[i])))return;
   const have=await cachedASR(model);
   for(const [i,u] of units.entries()){
    live(signal);
    if(Array.isArray(saved[i]))continue;
    now=i;
    const report=(wasmBytes=bytes)=>onProgress({phase:'retry',model,at:i,total:units.length,span:u,wasmBytes});
    try{
     if(!worker){
      worker=createASR({onProgress:p=>{if(p?.phase==='memory'&&Number.isFinite(p.wasmBytes)){
       bytes=Math.max(bytes??0,p.wasmBytes);report(bytes);
      }else if(p?.phase==='download')onProgress({phase:'download',model,p});}});
      report();
      // Automatic Base preparation concerns the public model only.
      // Never wait on a download in airplane mode.
      if(!have&&!(await cachedASR(model)))await limited(worker.init({model,backend:'wasm',allowDownload:true,prepareOnly:true}),240000);
      await limited(worker.init({model,backend:'wasm',allowDownload:false}),120000);
      loaded=0;
     }
     report();const data=await readMono16(pcm,u.a,u.b);
     const result=await limited(worker.infer(data,{start:u.a,pass:3,transfer:true,memorySafe:true,speechSeconds:u.voiced}),150000);
     live(signal);
     // This ASR uses overlapping context but claims only words whose
     // original timings place them inside the hole, not neighboring text.
     saved[i]=rescuedWords(result,u,existing,{allowFiller:model==='basegap'});
     existing.push(...saved[i]);done++;loaded++;await persist(checkpoint);
     if(loaded>=(model==='basegap'?8:28)||(bytes??0)>=900*1048576){
      try{await limited(worker.dispose(),700);}catch{}
      close();bytes=null;
     }
    }catch(e){
     live(signal);errors.push({model,at:now,done,why:String(e?.message||e)});
     // Changes to the transcript remain saved; don't repeatedly load a
     // failing model in this job. Unprocessed spans will remain visible.
     break;
    }
   }
  }finally{
   if(worker&&!signal?.aborted)try{await limited(worker.dispose(),750);}catch{}
   close();signal?.removeEventListener('abort',close);
  }
 }
 const firstUnits=rescueUnits(initial.holes,duration);
 if(!skipReazon)await phase('reazon',firstUnits,stored,[...words,...stored.flat()]);
 const mid=coverageStats(voice,[...words,...stored.flat()],duration);
 const baseUnits=rescueUnits(mid.holes,duration);
 // Base is only run after Reazon has released its worker.
 if(!skipBase)await phase('basegap',baseUnits,storedBase,[...words,...stored.flat(),...storedBase.flat()]);
 const recovered=[...stored.flat(),...storedBase.flat()].filter(Boolean).sort((a,b)=>a.start-b.start||a.end-b.end);
 const stats=coverageStats(voice,[...words,...recovered],duration);
 return {...stats,initial,recovered,errors,scanMode,baseSkipped:skipBase&&!!baseUnits.length};
}
