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
