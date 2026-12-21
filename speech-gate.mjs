// Conservative 20 ms RMS/peak gate. This only excludes quiet stretches; it
// does not claim to tell speech from music. Keep a little context at edges.
const step=.02;
export function buildSpeechGate(rms,peaks,end){
 const n=Math.min(rms.length,Math.ceil(end/step-1e-6));
 const levels=Array.from({length:n},(_,i)=>Number.isFinite(rms[i])?rms[i]:-100).sort((a,b)=>a-b);
 const floor=levels[Math.floor(.15*Math.max(0,n-1))]??-100;
 const threshold=Math.max(-66,Math.min(-43,floor+12));
 const spans=[];
 let first=-1,last=-1,hits=0;
 const flush=()=>{
  if(hits>=2)spans.push([first*step,Math.min(end,(last+1)*step)]);
 };
 for(let i=0;i<n;i++){
  const peak=peaks[i]||0;
  if(rms[i]>=threshold||peak>=10**((threshold+9)/20)){
   if(last<0||i-last>13){flush();first=i;hits=0;}
   last=i;hits++;
  }
 }
 flush();
 return spans.map(([l,r],i)=>[
   Math.max(0,l-.12,i?(spans[i-1][1]+l)/2:0),
   Math.min(end,r+.12,i+1<spans.length?(r+spans[i+1][0])/2:end),
 ]);
}
export function speechWithin(spans,a,b,min=.04){
 let lo=0,hi=spans.length;
 while(lo<hi){const k=(lo+hi)>>1;if(spans[k][1]<=a)lo=k+1;else hi=k;}
 const out=[];
 for(let j=lo;j<spans.length&&spans[j][0]<b;j++){
  const l=Math.max(spans[j][0],a),r=Math.min(spans[j][1],b);
  if(r-l>=min)out.push([l,r]);
 }
 return out;
}

// Split the original timeline without concatenating audio or shifting timestamps.
// Every submitted window contains detected sound. Prefer a nearby quiet edge,
// while bounding the context even if the first voice lasts only a few frames.
export function planContextWindows(gate,rms,end,{target=17,min=10,max=25}={}){
 if(!gate.length||!Number.isFinite(end)||end<=0)return [];
 const count=Math.max(1,Math.ceil(end/max),Math.min(Math.floor(end/min),Math.round(end/target)));
 const out=[];
 let a=0;
 for(let i=0;i<count;i++){
  const left=count-i-1;
  let b=end;
  if(left){
   const ideal=a+(end-a)/(left+1);
   const lo=Math.max(a+min,end-left*max,ideal-2);
   const hi=Math.min(a+max,end-left*min,ideal+2);
   let best=Infinity;b=Math.min(hi,Math.max(lo,ideal));
   for(let j=Math.ceil(lo/step-1e-8);j<=Math.floor(hi/step+1e-8);j++){
    const local=((rms[j-1]??-100)+(rms[j]??-100)+(rms[j+1]??-100))/3;
    const score=local+2*Math.abs(j*step-ideal);
    if(score<best){best=score;b=j*step;}
   }
   b=Math.max(lo,Math.min(hi,b));
  }
  const live=speechWithin(gate,a,b);
  if(live.length){
   const l=live[0][0],r=live.at(-1)[1];
   const length=Math.min(b-a,Math.max(min,r-l));
   const from=Math.min(b-length,Math.max(a,(l+r-length)/2));
   out.push({a:from,b:Math.min(b,from+length),voiced:live.reduce((n,[l,r])=>n+r-l,0)});
  }
  a=b;
 }
 return out;
}

// Align the second-pass words back to the original per-phrase groups, so the
// editor and retake detector still use the actual source timeline.
export function collectContextWords(work,words,a,b,needsReview){
 const candidates=work.filter(w=>w[3]>a-.08&&w[2]<b+.08);
 const slots=new Map();
 function slot(w){
  if(!slots.has(w)){
   const [i,j,s,z]=w;slots.set(w,{i,j,s,z,text:'',words:[],needsReview});
  }
  return slots.get(w);
 }
 if(needsReview)for(const w of candidates)slot(w);
 for(const word of words){
  const t=(word.start+word.end)*.5;
  let pick=null,score=.30;
  for(const w of candidates){
   const l=w[2],r=w[3];
   const d=t<l?l-t:t>=r?t-r:0;
   if(d<score){score=d;pick=w;}
   if(score===0)break;
  }
  if(!pick&&candidates.length&&needsReview)pick=candidates[0];
  if(pick){
   const q=slot(pick);q.words.push(word);q.text+=word.text;
  }
 }
 return [...slots.values()];
}
