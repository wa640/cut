/* Stateless speech grouping, plus on-device per-block checkpoints. */
const RATE=16000, FRAME=320;
function check(abort){if(abort?.aborted)throw abort.reason||new DOMException('中止しました。','AbortError');}

function dbOpen() {
  return new Promise((resolve,reject)=>{
    const req=indexedDB.open('silencecut-asr-results-v1',1);
    req.onupgradeneeded=()=>req.result.createObjectStore('blocks');
    req.onsuccess=()=>resolve(req.result);
    req.onerror=()=>reject(req.error);
  });
}
function txn(db,mode,fn) {
  return new Promise((resolve,reject)=>{
    const t=db.transaction('blocks',mode);
    let v;
    const q=fn(t.objectStore('blocks'));
    q.onsuccess=()=>v=q.result;
    q.onerror=()=>reject(q.error);
    t.oncomplete=()=>resolve(v);
    t.onabort=()=>reject(t.error||new Error('途中結果の保存に失敗しました。'));
  });
}
export async function openASRCheckpoints() {
  const db=await dbOpen();
  return {
    get:(key)=>txn(db,'readonly',s=>s.get(key)),
    put:(key,value)=>txn(db,'readwrite',s=>s.put(value,key)),
    close:()=>db.close(),
  };
}

/** Return ranges in samples. Look at 20 ms RMS, then split on ≥160 ms quiet. */
export function planSpeech(pcm,{dbAboveFloor=17,padSeconds=.10}={}) {
  if(!(pcm instanceof Float32Array) || !pcm.length) return [];
  const levels=[];
  for(let l=0;l<pcm.length;l+=FRAME) {
    let power=0;const n=Math.min(pcm.length-l,FRAME);
    for(let i=0;i<n;i++) power+=pcm[l+i]*pcm[l+i];
    levels.push(10*Math.log10(Math.max(1e-12,power/n)));
  }
  const sorted=[...levels].sort((a,b)=>a-b);
  const floor=sorted[Math.min(sorted.length-1,Math.floor(.12*sorted.length))];
  const cutoff=Math.min(-38,Math.max(-65,floor+dbAboveFloor));
  const spans=[];
  let first=-1,last=-1;
  for(let i=0;i<levels.length;i++) if(levels[i]>=cutoff){
    if(first>=0 && i-last>8) {
      if(last-first>=2)spans.push([first*FRAME,Math.min(pcm.length,(last+1)*FRAME)]);
      first=i;
    } else if(first<0) first=i;
    last=i;
  }
  if(first>=0 && last-first>=2) spans.push([first*FRAME,Math.min(pcm.length,(last+1)*FRAME)]);
  const pad=Math.max(0,Math.round(padSeconds*RATE));
  return spans.map(([a,z],i)=>{
    const prev=i?spans[i-1][1]:0;
    const next=i+1<spans.length?spans[i+1][0]:pcm.length;
    // Leave a clean midpoint between calls instead of feeding neighboring words.
    return [Math.max(0,a-pad,Math.floor((prev+a)/2)),Math.min(pcm.length,z+pad,Math.ceil((next+z)/2))];
  });
}

function stamp(v){return Math.round(v*16000);}
/**
 * blocks(pass) -> AsyncIterable<{start:number,pcm:Float32Array}>; reconstruct
 * from the same file on resume. First pass recognizes independent long blocks.
 * Second pass recognizes each speech span independently. Existing base results
 * are never overwritten by the second pass.
 * A pause within a single block is the fine-grained checkpoint on disk.
 */
export async function runTwoPass({projectKey,model='small',asr,blocks,totalSeconds=0,onStep=()=>{},signal,store}){
  if(!projectKey || typeof blocks!=='function')throw new Error('続きから使うには動画を識別するIDが必要です。');
  const kv=store||await openASRCheckpoints();
  const stats={freshSeconds:0,freshTime:0};
  const results={first:[],second:[]};
  const estimated=(pass,done)=>{
    const measured=stats.freshSeconds>=20?stats.freshTime/stats.freshSeconds:null;
    return {measuredRealTimeFactor:measured, firstPassRemainingSeconds:measured!==null&&pass===1&&totalSeconds?Math.ceil(Math.max(0,totalSeconds-done)*measured):null};
  };
  try {
    for(const pass of [1,2]){
      for await(const block of blocks(pass)){
        check(signal);
        const {start,pcm}=block;
        if(!Number.isFinite(start) || !(pcm instanceof Float32Array) || pcm.length>30*RATE) throw new Error('音声は30秒以下のまとまりが必要です。');
        const ranges=planSpeech(pcm);
        if(!ranges.length)continue;
        let use=pass===1?[[0,pcm.length]]:ranges;
        for(const [l,r] of use){
          check(signal);
          const time=start+l/RATE;
          const key=JSON.stringify([projectKey,model,'passes-v1',pass,stamp(time),r-l]);
          let found=await kv.get(key);
          const cached=!!found;
          if(!found){
            // Stage 12's independently decoded second chunks had room around
            // the speech before/after it. Padding is removed from timestamps.
            const part=pcm.slice(l,r);
            const padding=pass===2?Math.round(.70*RATE):0;
            const padded=new Float32Array(part.length+2*padding);
            padded.set(part,padding);
            const answer=await asr.infer(padded,{start:time-padding/RATE,pass});
            found={...answer,start:time,end:time+part.length/RATE,pass,
              words:answer.words.map(w=>{
                const start=Math.max(time,Math.min(time+part.length/RATE,w.start));
                return {...w,start,end:w.end===null?null:Math.max(start,Math.min(time+part.length/RATE,w.end)),
                  timed:w.timed&&w.start>=time-.075&&w.end!==null&&w.end>time};
              })};
            check(signal);
            await kv.put(key,found);
            stats.freshSeconds+=answer.audioSeconds;
            stats.freshTime+=answer.elapsedMs/1000;
          }
          results[pass===1?'first':'second'].push(found);
          onStep({pass,cached,start:time,end:found.end,doneSeconds:found.end,range:found,...estimated(pass,found.end)});
        }
      }
    }
    return results;
  } finally {if(!store)kv.close();}
}
