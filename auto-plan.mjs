const finite=Number.isFinite, STEP=.02;
const bound=(x,a,b)=>Math.min(b,Math.max(a,x));
const key=x=>String(x??'').normalize('NFKC').replace(/[\p{P}\p{S}\s]/gu,'');
export function quietBoundary(rms,time,{min=0,max=Infinity,radius=.16,step=STEP}={}){
 if(!finite(time)||max<min)return NaN;
 const t=bound(time,min,max);
 if(!rms?.length||!finite(step)||step<=0)return t;
 const lo=Math.max(0,min,t-radius),hi=Math.min(max,t+radius);
 let best=t,bv=rms[Math.min(rms.length-1,Math.max(0,Math.floor(t/step)))];
 for(let i=Math.ceil(lo/step-.5);i<=Math.floor(hi/step-.5);i++){
  if(i<0||i>=rms.length||!finite(rms[i]))continue;
  const x=(i+.5)*step,v=rms[i];
  if(!finite(bv)||v<bv||v===bv&&Math.abs(x-t)<Math.abs(best-t)){best=x;bv=v;}
 }
 return best;
}
function wordsWithTimes(words,groups,duration){
 const src=words?.length?words:(groups||[]).flatMap(g=>g.second_words||g.words||[]);
 return src.map(w=>({...w,k:key(w.text)})).filter(w=>w.k&&finite(w.start)&&finite(w.end)
  &&w.start>=0&&w.end>w.start+.009&&w.end<=duration+.25&&w.end-w.start<5)
  .sort((a,b)=>a.start-b.start||a.end-b.end);
}
export function buildAutoCuts({duration,rms=[],peaks=[],words=[],groups=[],candidates=[],fps=30,keepGap=.30,includeSilence=true}={}){
 if(!finite(duration)||duration<=.08)return [];
 fps=finite(fps)&&fps>0?fps:30;
 const smallest=Math.max(.065,1.15/fps);
 const timed=wordsWithTimes(words,groups,duration),out=[];
 const add=(start,end,label,level='review',reason,extra)=>{
  if(!finite(start)||!finite(end))return;
  start=bound(start,0,duration);end=bound(end,start,duration);
  if(end-start>=smallest-1e-8)out.push({start,end,label,level,reason,...extra});
 };
 for(const c of candidates||[]){
  if(!c||c.manual||c.state==='keep'||c.type==='無音'||c.type==='手動')continue;
  const a=finite(c.startSeconds)?c.startSeconds:finite(c.start)?c.start:c.a/fps,b=finite(c.endSeconds)?c.endSeconds:finite(c.end)?c.end:c.b/fps;
  const label=c.type==='要確認'?(c.keepText?'言い直し・重複':'フィラー・言い間違いの可能性'):(c.type||'言い直し・重複');
  add(a,b,label,c.confidence==='high'||c.confidence==='certain'?'certain':'review',c.reason,c.repeatedStart?{repeatedStart:true}:undefined);
 }
 const native=out.slice();
 if(includeSilence)out.push(...buildSilenceCuts({duration,rms,peaks,fps,keepGap}));
 const fillers=new Set(['えっと','えーっと','ええと','えーと','えと','えー','ええ','あのー','あのう','あの','あー','うーん','うー','んー','うん','そのー','まあ','まー','なんだろう','え']);
 const strong=new Set(['えっと','えーっと','ええと','えーと','あのー','あのう','うーん','んー','そのー']);
 const correction=new Set(['じゃなくて','じゃなくって','ではなくて','というか','っていうか','じゃなく']);
 function addWords(i,j,label,level){
  const a=timed[i],b=timed[j],p=timed[i-1],n=timed[j+1];
  if(!a||!b||b.end-a.start>3)return;
  if(native.some(c=>Math.min(b.end,c.end)-Math.max(a.start,c.start)>(b.end-a.start)*.48))return;
  const s=quietBoundary(rms,a.start,{min:Math.max(0,Math.min(a.start,p?.end??0)),max:Math.min(b.end,a.start+.035),radius:.12});
  const e=quietBoundary(rms,b.end,{min:Math.max(s,b.end-.035),max:Math.max(b.end,n?.start??duration),radius:.12});
  const reason=label==='フィラー'?'ためらいの語に見えますが、文の一部の可能性があります':
   label==='重複の可能性'?'短い同じ言葉が続いていますが、意図した繰り返しの可能性があります':
   '言い換えの合図の前に続く語です。削っても自然か聞いて確認してください';
  add(s,e,label,level,level==='review'?reason:undefined);
 }
 const tokens=timed.map(w=>w.k),repeats=[];
 for(let i=0;i<timed.length;i++){
  let part='';
  for(let j=i;j<Math.min(timed.length,i+5);j++){
   if(j>i&&timed[j].start-timed[j-1].end>.15)break;
   part+=tokens[j];if(part.length>8)break;
   if(fillers.has(part)&&timed[j].end-timed[i].start<=1.4){
    const p=timed[i-1],n=timed[j+1];
    const separate=(!p||timed[i].start-p.end>=.09)&&(!n||n.start-timed[j].end>=.09);
    const certain=strong.has(part)&&separate&&timed.slice(i,j+1).every(w=>w.timed!==false&&!w.needsReview);
    if(strong.has(part)||separate){addWords(i,j,'フィラー',certain?'certain':'review');break;}
   }
   if(correction.has(part)&&i>0&&j+1<timed.length){
    let l=i-1;
    while(l>0&&i-l<5&&timed[i].start-timed[l-1].start<1.8&&timed[l].start-timed[l-1].end<.14&&!/[。！？]/u.test(timed[l-1].text))l--;
    if(timed[i].start-timed[i-1].end<=.55&&timed[j+1].start-timed[j].end<=.8&&tokens.slice(l,i).join('').length>=2)
     addWords(l,j,'言い間違い・言い直しの可能性','review');
   }
  }
  let lhs='';
  for(let j=i;j<Math.min(i+5,timed.length-1);j++){
   if(j>i&&timed[j].start-timed[j-1].end>.24)break;
   lhs+=tokens[j];if(lhs.length>14)break;
   if(lhs.length<3||/^(?:そうそう|もっと|ますます|だんだん|どんどん|とても|本当に)$/.test(lhs))continue;
   if(timed[j+1].start-timed[j].end>1.4)continue;
   let rhs='';
   for(let k=j+1;k<Math.min(j+6,timed.length);k++){
    if(k>j+1&&timed[k].start-timed[k-1].end>.24)break;
    rhs+=tokens[k];if(rhs===lhs){repeats.push({i,j});break;}
    if(!lhs.startsWith(rhs))break;
   }
  }
 }
 repeats.sort((a,b)=>(b.j-b.i)-(a.j-a.i)||a.i-b.i);
 const covered=[];
 for(const {i,j} of repeats){if(!covered.some(([a,b])=>i>=a&&j<=b)){covered.push([i,j]);addWords(i,j,'重複の可能性','review');}}
 const sorted=out.sort((a,b)=>a.start-b.start||a.end-b.end);
 const keep=Math.min(duration,Math.max(.16,2.5/fps));
 let cursor=0,largest=0;
 for(const r of sorted){largest=Math.max(largest,r.start-cursor);cursor=Math.max(cursor,r.end);}
 largest=Math.max(largest,duration-cursor);
 if(largest>=Math.min(keep,smallest))return sorted;
 const useful=timed.find(w=>w.timed!==false&&!w.needsReview);
 const pin=bound(useful?.start??(duration-keep)/2,0,duration-keep);
 return sorted.flatMap(r=>{
  if(r.end<=pin||r.start>=pin+keep)return [r];
  return [{...r,end:Math.min(r.end,pin)},{...r,start:Math.max(r.start,pin+keep)}].filter(x=>x.end-x.start>=smallest);
 });
}

// No model, language files, text timestamps or PCM storage is required.
export function buildSilenceCuts({duration,rms=[],peaks=[],fps=30,keepGap=.30}={}){
 if(!finite(duration)||duration<=.08)return [];
 fps=finite(fps)&&fps>0?fps:30;
 const smallest=Math.max(.065,1.15/fps),retained=bound(finite(keepGap)?keepGap:.30,0,3),out=[];
 const add=(start,end,label,level)=>out.push({start,end,label,level});
 const n=Math.min(rms.length,Math.ceil(duration/STEP));
 const valid=Array.from({length:n},(_,i)=>rms[i]).filter(finite).sort((a,b)=>a-b);
 if(valid.length>=3){
  const floor=valid[Math.floor((valid.length-1)*.18)],hi=valid[Math.floor((valid.length-1)*.80)];
  const threshold=bound(hi-floor>=10?Math.min(floor+8,hi-9):floor+4,-87,-44);
  const peakMax=10**((threshold+12)/20);
  let first=-1;
  for(let i=0;i<=n;i++){
   const q=i<n&&finite(rms[i])&&rms[i]<=threshold&&(!finite(peaks[i])||peaks[i]<=peakMax);
   if(q){if(first<0)first=i;continue;}
   if(first<0)continue;
   const a=first*STEP,b=Math.min(duration,i*STEP);first=-1;
   const head=a<=STEP/2,tail=b>=duration-STEP/2;
   if(b-a<Math.max(.16,retained+smallest))continue;
   const margin=retained/2;
   const s=head?0:a+margin,e=tail?duration:b-margin;
   if(e-s>=smallest){
    const x=head?s:quietBoundary(rms,s,{min:s,max:Math.min(s+STEP,e),radius:STEP});
    const y=tail?e:quietBoundary(rms,e,{min:Math.max(x,e-STEP),max:e,radius:STEP});
    add(x,y,'無音','certain');
   }
  }
 }

 // A muted input has no speech to distinguish; leave the clip intact.
 if(out.some(q=>q.start<=1e-7&&q.end>=duration-1e-7))return [];
 return out;
}
