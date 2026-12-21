/* Estimated on-device speech coverage. All offsets are source-media seconds. */
const EPS=1e-6,finite=Number.isFinite,clamp=(x,l,r)=>Math.max(l,Math.min(r,x));
const lex=x=>String(x??'').normalize('NFKC').replace(/[\p{P}\p{S}\s▁]/gu,'');
const textWord=w=>w&&Boolean(lex(w.text))&&!/^\s*[(（【](?:音楽|拍手|無音|雑音|効果音|環境音|BGM)[)）】]\s*$/iu.test(w.text);
export const spanOverlap=(a,b)=>Math.max(0,Math.min(a[1],b[1])-Math.max(a[0],b[0]));
export function unionSpans(rows,gap=0){
 const out=[];
 for(const [a,b] of rows.filter(x=>x&&x.every(finite)&&x[1]-x[0]>EPS).sort((x,y)=>x[0]-y[0]||x[1]-y[1])){
  const prior=out.at(-1);
  if(prior&&a<=prior[1]+gap+EPS)prior[1]=Math.max(prior[1],b);
  else out.push([a,b]);
 }
 return out;
}
export function subtractSpans(left,right){
 const out=[];let k=0;
 for(const [s,z] of left){
  let at=s;while(k<right.length&&right[k][1]<=s+EPS)k++;
  for(let j=k;j<right.length&&right[j][0]<z-EPS;j++){
   const [a,b]=right[j];if(a>at+EPS)out.push([at,Math.min(a,z)]);
   at=Math.max(at,b);if(at>=z-EPS)break;
  }
  if(z>at+EPS)out.push([at,z]);
 }
 return out;
}
export function estimateVoice({rms=[],peaks=[],prob,probStep=.032,duration,step=.02}){
 if(!finite(duration)||duration<=0||!rms.length)return [];
 const levels=rms.filter(finite).sort((a,b)=>a-b),pick=q=>levels[Math.floor((levels.length-1)*q)]??-90;
 const floor=pick(.18),upper=pick(.82);
 const soft=clamp(floor+4,-86,-40),strong=clamp(Math.min(floor+13,upper-3),-77,-38);
 const hasVad=prob?.length>0,mask=new Uint8Array(Math.min(rms.length,Math.ceil(duration/step)));
 const pAt=i=>prob?.[Math.floor((i+.5)*step/probStep)]??0;
 for(let i=0;i<mask.length;i++){
  const db=rms[i],p=pAt(i);
  if(!finite(db))continue;
  // Probability is deliberately permissive, but digital/near-digital
  // silence never becomes voice from lingering recurrent VAD state.
  const vad=p>=.22&&db>=Math.min(-45,soft-7) ||
    p>=.13&&db>=soft&&Math.max(pAt(Math.max(0,i-2)),pAt(i+2))>=.30;
  let min=db,max=db;
  if(db>=strong){
   for(let j=Math.max(0,i-6);j<=Math.min(mask.length-1,i+6);j++)if(finite(rms[j])){min=Math.min(min,rms[j]);max=Math.max(max,rms[j]);}
  }
  const energetic=db>=strong && (!hasVad||max-min>=5||p>=.06||peaks[i]>=10**((strong+14)/20));
  if(vad||energetic)mask[i]=1;
 }
 const raw=[];let at=-1;
 for(let i=0;i<=mask.length;i++){
  if(i<mask.length&&mask[i]){if(at<0)at=i;continue;}
  if(at>=0){raw.push([at*step,Math.min(duration,i*step)]);at=-1;}
 }
 return unionSpans(raw,.081).filter(([a,b])=>b-a>=.095);
}
/** ≤9.0 s owned core plus 0.5 s context on each end. */
export function coverageWindows(voice,rms,duration){
 const runs=unionSpans(voice,.32),out=[];
 for(const [i,[a,b]] of runs.entries()){
  let l=a;
  while(l<b-EPS){
   let r=Math.min(b,l+9);
   if(b-r>.22){
    let best=r,bestScore=Infinity;
    for(let i=Math.ceil((r-.9)/.02);i*.02<=r+EPS;i++){
     const t=i*.02,score=(rms[i]??-50)+4*(r-t);
     if(score<bestScore){best=t;bestScore=score;}
    }
    r=best;
   }
   const units=voice.reduce((n,v)=>n+spanOverlap(v,[l,r]),0);
      const leading=l<=a+EPS,trailing=r>=b-EPS;
   out.push({a:Math.max(0,l-.5),b:Math.min(duration,r+.5),l,r,
    acceptL:leading?Math.max(0,l-.5,(runs[i-1]?.[1]??-1)+.060):l-.105,
    acceptR:trailing?Math.min(duration,r+.5,(runs[i+1]?.[0]??duration+.5)-.060):r,
    voiced:Math.max(.10,units)});
   l=r;
  }
 }
 return out;
}
const mid=w=>(w.start+w.end)/2;
export function duplicateIn(w,others){
 return others.some(x=>Math.abs(mid(x)-mid(w))<=.16&&lex(x.text)===lex(w.text)&&(
    spanOverlap([w.start,w.end],[x.start,x.end])>0||Math.abs(w.start-x.start)<=.065));
}
export function ownWindowWords(rows,w,prior=[]){
 if(!finite(w.l)||!finite(w.r))return rows;
  const left=w.acceptL??w.l-.06,right=w.acceptR??w.r;
 return rows.filter(x=>textWord(x)&&finite(x.start)&&finite(x.end)&&mid(x)>=left-EPS&&mid(x)<=right+EPS&&!duplicateIn(x,prior))
  .map(x=>mid(x)<w.l-.06||mid(x)>w.r+.06
    ?{...x,start:clamp(x.start,w.l,w.r),end:clamp(x.end,w.l,w.r),timed:false}:x);
}
export function knownSpans(words,duration,{pad=true}={}){
 return unionSpans(words.filter(w=>textWord(w)&&w.timed&&!w.needsReview&&finite(w.start)&&finite(w.end)&&w.end-w.start>=.012)
   .map(w=>[clamp(w.start-(pad?.065:0),0,duration),clamp(Math.min(w.end,w.start+.64)+(pad?.095:0),0,duration)]),pad?.095:0);
}
export function coverageStats(voice,words,duration){
 const spans=unionSpans(voice),known=knownSpans(words,duration);
 const missing=subtractSpans(spans,known),rawMissing=subtractSpans(spans,knownSpans(words,duration,{pad:false})),sum=rows=>rows.reduce((n,[a,b])=>n+b-a,0);
 // Edge gaps down to 0.16s matter for short fillers. Inside a voiced
 // region, readings must be absent for at least 0.30s to trigger retry.
 const holes=[];let at=0;
 for(const [a,b] of rawMissing){
  while(at<spans.length-1&&spans[at][1]<a+EPS)at++;
  const [s,z]=spans[at],edge=a-s<.021||z-b<.021;
  if(b-a>=.30-EPS||(edge&&b-a>=.16-EPS)){
   holes.push({start:a,end:b,edge,short:edge&&b-a<.60,isolated:z-s<.64&&!spans.some((x,i)=>i!==at&&spanOverlap(x,[a-.48,b+.48])>.02)});
  }
 }
 const voiced=sum(spans),uncovered=sum(missing);
 return {voiced,covered:Math.max(0,voiced-uncovered),ratio:voiced?clamp((voiced-uncovered)/voiced,0,1):null,holes};
}
export function rescueUnits(holes,duration){
 const out=[];
 for(const h of holes){
  for(let l=h.start;l<h.end-EPS;l+=8.9){
   const r=Math.min(h.end,l+8.9);
   out.push({...h,l,r,a:Math.max(0,l-.5),b:Math.min(duration,r+.5),voiced:Math.max(.1,r-l)});
  }
 }
 return out;
}
const fillers=new Set(['え','えー','ええ','えーと','ええと','えっと','えーっと','ええっと','あ','あー','あの','あのー','あのう','うーん','うん','んー','そのー','まあ','まー']);
const fillerKey=s=>lex(s).replace(/[ァ-ヶ]/g,x=>String.fromCharCode(x.charCodeAt(0)-96));
export function rescuedWords(packet,unit,existing=[],{allowFiller=false}={}){
 if(!packet||packet.annotationOnly||!lex(packet.text))return [];
 const short=unit.short&&unit.r-unit.l<.6;
 const ws=(packet.words||[]).filter(w=>textWord(w)&&w.timed&&finite(w.start)&&finite(w.end)&&w.end-w.start>=.012
   &&mid(w)>=unit.l-.045&&mid(w)<=unit.r+.035&&spanOverlap([w.start,w.end],[unit.l,unit.r])>=.012
   &&!duplicateIn(w,existing));
 const detected=ws.map(x=>x.text).join('')||(unit.isolated&&!packet.needsReview?packet.text:''),target=fillerKey(detected);
 if(allowFiller&&short&&fillers.has(target)){
  return [{text:detected.trim(),start:unit.l,end:unit.r,timed:true,p:.55,filler:true,
    reason:'短い声をWhisper Baseで聞き直し、フィラーの可能性がありました。'}];
 }
 if(packet.needsReview)return [];
 if(allowFiller&&unit.r-unit.l<4&&/ご視聴(?:いただき)?ありがとう|ありがとうございました|チャンネル登録/u.test(lex(packet.text)))return [];
 const timed=ws.map(w=>({...w,start:Math.max(unit.l,w.start),end:Math.min(unit.r,w.end)})).filter(w=>w.end-w.start>=.012);
 const groups=[];
 for(const w of timed){
  const tail=groups.at(-1);
  if(tail&&w.start-tail.at(-1).end<=.24)tail.push(w);else groups.push([w]);
 }
 return groups.flatMap(g=>{
  const length=[...lex(g.map(w=>w.text).join(''))].length;
  const span=g.at(-1).end-g[0].start;
  const support=unionSpans(g.map(w=>[w.start,w.end])).reduce((n,[a,b])=>n+b-a,0);
  // An isolated character or courtesy hallucination is not enough evidence
  // to replace a real voice marker. Exact short fillers are handled above.
  return length>=(allowFiller?3:2)&&length<=Math.max(3,Math.ceil((span+.10)*15))
    &&support>=Math.min(.14,(unit.r-unit.l)*.28)?g:[];
 });
}
export function coverageMarkers(holes,acoustic=[]){
 return (holes||[]).map(({start,end},i)=>{
  const hit=acoustic.find(q=>spanOverlap([start,end],[q.startSeconds,q.endSeconds])>.13);
  return {id:'voice15-'+i+'-'+start.toFixed(3),text:'（声・文字なし '+(end-start).toFixed(1)+'秒）',
    start,end,gap:true,untranscribed:true,reviewHint:!!hit,reason:hit?.reason};
 });
}

// Leave short ANCHOR12 blocks independent. Subdivide only long ones, with
// 0.5s retained context and the classic 0.7s zero padding per call.
export function boundedSecond(work,duration,rms=[]){
 const result=[];
 for(const t of work){
  if(t.b-t.a<=8.600001){result.push(t);continue;}
  let l=t.s,chunk=0;
  while(l<t.z-EPS){
   let r=Math.min(t.z,l+7.5);
   if(t.z-r>.22){
    let score=Infinity,choice=r;
    for(let i=Math.ceil((r-.65)/.02);i*.02<=r+EPS;i++){
     const p=i*.02,v=(rms[i]??-50)+5*(r-p);
     if(v<score){choice=p;score=v;}
    }
    r=choice;
   }
   const a=Math.max(t.a,l-.5),b=Math.min(t.b,r+.5,duration);
   if(b>a)result.push({...t,s:l,z:r,a,b,l,r,inner:chunk,voiced:r-l});
   l=r;chunk++;
  }
 }
 return result;
}
