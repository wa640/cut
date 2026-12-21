import {insertTranscriptExtras} from './primary-transcript.mjs';
const clamp=(x,l,r)=>Math.min(r,Math.max(l,x));
const intersects=(a,b,l,r)=>Math.min(b,r)-Math.max(a,l);
const visible=x=>x&&x.trim();
let seg;
try{seg=new Intl.Segmenter('ja',{granularity:'word'});}catch{}
function pieces(text,approximate){
 if(!approximate||[...text].length<=4)return [text];
 if(seg)return Array.from(seg.segment(text),x=>x.segment);
 return Array.from(text);
}
export function transcriptTokens(blocks,duration,{preserveWords=false}={}){
 const out=[];
 for(const [i,b] of blocks.entries()){
  const from=clamp(b.start,0,duration),to=clamp(b.end,from,duration);
  if(!(to>from)&&!preserveWords)continue;
  const words=(b.words?.length?b.words:[{text:b.text,start:from,end:to,timed:false}]).filter(w=>visible(w.text));
  for(let j=0;j<words.length;){
   const w=words[j];
   if(w.timed&&Number.isFinite(w.start)&&Number.isFinite(w.end)&&w.end>w.start){
    out.push({id:'w'+i+'-'+j,text:w.text,start:clamp(w.start,from,to),end:clamp(w.end,from,to)});j++;continue;
   }
   let k=j+1;
   while(k<words.length&&(!words[k].timed||!Number.isFinite(words[k].start)||!(words[k].end>words[k].start)))k++;
   const l=clamp(j?words[j-1].end??from:from,from,to);
   const r=clamp(k<words.length?words[k].start:to,l,to);
   const run=words.slice(j,k).flatMap(x=>pieces(x.text,!preserveWords)).filter(visible);
   const weights=run.map(x=>Math.max(1,[...x].length)),n=weights.reduce((a,b)=>a+b,0);
   let t=0;
   for(const [m,x] of run.entries()){
    const a=l+(r-l)*t/n;t+=weights[m];
    const e=l+(r-l)*t/n;
    out.push({id:'w'+i+'-'+j+'-'+m,text:x,start:a,end:e,approximate:true});
   }
   j=k;
  }
 }
 return out;
}
export function subtractCuts(cuts,l,r,decode,encode){
 const out=[];
 for(const q of cuts){
  const [a,b]=decode(q);
  if(intersects(a,b,l,r)<=0){out.push(q);continue;}
  if(l-a>=.012)out.push(encode(a,l,q));
  if(b-r>=.012)out.push(encode(r,b,q));
 }
 return out;
}
export function markTokens(source,markers,cuts,decode,{preserveOrder=false}={}){
 const tokens=source.slice(), sortedText=source.filter(t=>t.end>t.start).sort((a,b)=>a.start-b.start);
 const firstRelevant=(list,v)=>{let lo=0,hi=list.length;while(lo<hi){const k=(lo+hi)>>1;if(list[k].prefixEnd<=v)lo=k+1;else hi=k;}return lo;};
 const index=list=>{let max=-Infinity;return list.map(q=>({...q,prefixEnd:max=Math.max(max,q.end)}));};
 const textSpans=index(sortedText);
 for(const [i,m] of markers.entries()){
  const mid=(m.start+m.end)/2;
  let overlaps=false;
  for(let j=firstRelevant(textSpans,m.start);j<textSpans.length&&textSpans[j].start<m.end;j++){
   const t=textSpans[j];if(mid>=t.start&&mid<t.end){overlaps=true;break;}
  }
  const pause=m.layer==='silence'||m.label==='無音'||m.label==='短い無音';
  if(!overlaps||pause)tokens.push({id:'g'+i+':'+m.start+':'+m.end,text:pause?'（間）':'（'+m.label.toString().slice(0,10)+'）',
    start:m.start,end:m.end,gap:true,pause});

 }
 const intervals=index(cuts.map(q=>{const [start,end]=decode(q);return {start,end,level:q[5]?.level,reason:q[5]?.reason};}).sort((a,b)=>a.start-b.start));
 const ordered=preserveOrder?insertTranscriptExtras(source,tokens.slice(source.length)):tokens.sort((a,b)=>a.start-b.start||a.end-b.end);
 return ordered.map(t=>{
  const mid=(t.start+t.end)/2;let cut=false,level='certain';const reasons=new Set();
  for(let j=firstRelevant(intervals,t.start-.000001);j<intervals.length&&intervals[j].start<=Math.max(mid,t.end);j++){
   const v=intervals[j];
   if((v.start<=mid&&mid<v.end)||intersects(v.start,v.end,t.start,t.end)>=.42*Math.max(.015,t.end-t.start)){
    cut=true;if(v.level==='review'){level='review';if(v.reason)reasons.add(v.reason.replace(/。$/u,''));}
   }
  }
  return {...t,cut,level,reasons:[...reasons]};
 });
}
