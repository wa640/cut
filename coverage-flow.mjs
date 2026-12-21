import {emptyPrimaryHoles} from './primary-transcript.mjs';
import {createASR,cachedASR} from './asr.mjs';
import {readMono16} from './audio.mjs';
import {coverageStats,rescueUnits,eligibleBaseHole,estimateVoice,coverageWindows} from './coverage.mjs';
import {stageRescue,acceptRescues} from './rescue-guard.mjs';
import {normalizeReadings} from './kana-readings.mjs';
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

const retryKey=(m,u)=>[m,u.a,u.b,u.l,u.r].map(x=>typeof x==='number'?Math.round(16000*x):x).join(':');
const flatten=m=>Object.values(m).flat();
/** All optional retry work shares one wall-clock deadline (half main time).
 * Reazon, Base and the dictionary never occupy the tab simultaneously. */
export async function fillCoverage({pcm,voice,words,duration,signal,checkpoint={},persist=async()=>{},
  onProgress=()=>{},skipBase=false,skipReazon=false,scanMode='',mainMs=0}){
 const started=performance.now(),budgetMs=Math.max(0,Math.floor(mainMs*.5));
 // Leave the dictionary time to vet what was found. A slower Base
 // run must never consume the time needed to reject seam duplicates.
 const deadline=started+budgetMs,recognitionDeadline=deadline-Math.min(13000,budgetMs*.52);
 const initial=coverageStats(voice,words,duration),errors=[],attempts={reazon:0,basegap:0};
 const stored=checkpoint.reazon16??(checkpoint.reazon16={}),storedBase=checkpoint.base16??(checkpoint.base16={});
 let baseNeedsDownload=false,timedOut=false;
 const within=()=>performance.now()<recognitionDeadline-25;
 const cap=async(call,limit=recognitionDeadline)=>{
  const left=limit-performance.now();
  if(left<=0)throw Object.assign(Error('読み直しの時間上限に達しました。'),{code:'RETRY_LIMIT'});
  let timer;
  try{return await Promise.race([call(),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Object.assign(
    Error('読み直しの時間上限に達しました。'),{code:'RETRY_LIMIT'})),left);})]);}
  finally{clearTimeout(timer);}
 };
 async function phase(model,units,saved,existing){
  let worker=null,idx=-1,held=0,bytes=null;
  const close=()=>{worker?.close();worker=null;};
  if(!units.some(u=>!Array.isArray(saved[retryKey(model,u)])))return;
  signal?.addEventListener('abort',close,{once:true});
  try{
   if(!within()){timedOut=true;return;}
   if(!await cap(()=>cachedASR(model))){if(model==='basegap')baseNeedsDownload=true;return;}
   for(const [i,u] of units.entries()){
    live(signal);
    const key=retryKey(model,u);
    if(Array.isArray(saved[key]))continue;
    if(!within()){timedOut=true;break;}
    idx=i;
    const report=()=>onProgress({phase:'retry',model,at:i,total:units.length,span:u,wasmBytes:bytes});
    if(!worker){
     worker=createASR({onProgress:p=>{if(p?.phase==='memory'&&Number.isFinite(p.wasmBytes)){bytes=Math.max(bytes??0,p.wasmBytes);report();}}});
     report();await cap(()=>worker.init({model,backend:'wasm',allowDownload:false}));held=0;
    }
    report();const data=await cap(()=>readMono16(pcm,u.a,u.b));attempts[model]++;
    const packet=await cap(()=>worker.infer(data,{start:u.a,pass:3,transfer:true,memorySafe:true,speechSeconds:u.voiced}));
    live(signal);
    const block=stageRescue(packet,u,existing,{model});
    saved[key]=block;
    existing.push(...block.flatMap(q=>q.words));
    held++;
    await cap(()=>persist(checkpoint));
    if(held>=24||(bytes??0)>=900*1048576){close();bytes=null;}
   }
  }catch(e){
   live(signal);
   if(e?.code==='RETRY_LIMIT')timedOut=true;
   else errors.push({model,at:idx,why:String(e?.message||e)});
  }finally{
   // Termination is synchronous. Never start a new engine with the timed-out
   // one still running, nor wait for an out-of-budget dispose RPC.
   close();signal?.removeEventListener('abort',close);
  }
 }
 const first=rescueUnits(emptyPrimaryHoles(initial.holes,words),duration).sort((a,b)=>b.voiced-a.voiced||a.l-b.l);
 if(!skipReazon)await phase('reazon',first,stored,[...words,...flatten(stored).flatMap(q=>q.words)]);
 const tentative=flatten(stored);
 const mid=coverageStats(voice,[...words,...tentative.flatMap(q=>q.words)],duration);
 const second=rescueUnits(emptyPrimaryHoles(mid.holes.filter(eligibleBaseHole),words).filter(h=>initial.holes.some(x=>x.start<=h.start+1e-6&&x.end>=h.end-1e-6)),duration).sort((a,b)=>Number(b.short)-Number(a.short)||b.voiced-a.voiced||a.l-b.l);
 if(!skipBase)await phase('basegap',second,storedBase,[...words,...tentative.flatMap(q=>q.words),...flatten(storedBase).flatMap(q=>q.words)]);
 live(signal);
 // Saved entries have sample-bound keys. Ignore any no longer compatible
 // with this scan, rather than advancing a mismatched positional checkpoint.
 const valid=(model,units,saved)=>units.flatMap(x=>saved[retryKey(model,x)]??[]);
 const staged=[...valid('reazon',first,stored),...valid('basegap',second,storedBase)].sort((a,b)=>a.at[0]-b.at[0]);
 let checked={accepted:[],audit:{added:0,unsafe:0,overlaps:0,echoes:0,unknown:0}};
 if(staged.length&&performance.now()<deadline){
  const readAbort=new AbortController(),cancel=()=>readAbort.abort(signal.reason);
  signal?.addEventListener('abort',cancel,{once:true});
  const timer=setTimeout(()=>readAbort.abort(Object.assign(Error('読み直しの時間上限に達しました。'),{code:'RETRY_LIMIT'})),Math.max(0,deadline-performance.now()));
  try{checked=await acceptRescues(staged,words,normalizeReadings,readAbort.signal);}
  catch(e){live(signal);if(e?.code==='RETRY_LIMIT')timedOut=true;else errors.push({model:'dictionary',why:String(e?.message||e)});}
  finally{clearTimeout(timer);readAbort.abort();signal?.removeEventListener('abort',cancel);}
 }else if(staged.length)timedOut=true;
 const recovered=checked.audit.unsafe?[]:checked.accepted.filter(w=>emptyPrimaryHoles([{start:w.scope[0],end:w.scope[1]}],words).length);
 const stats=coverageStats(voice,[...words,...recovered],duration);
 const budget={mainMs,budgetMs,actualMs:performance.now()-started,timedOut,attempts,eligibleBase:second.length,baseNeedsDownload};
 return {...stats,initial,recovered,errors,scanMode,budget,audit:checked.audit,baseSkipped:(skipBase||baseNeedsDownload)&&!!second.length};
}
