/* Narrow ANCHOR12 supplement: several short restarts of the same Japanese
 * word, both passes agreeing. Do not rewrite either transcript. */
import {quietBoundary} from './auto-plan.mjs';
const startReason='短い間に同じ言葉で3回以上言い始めています。最後の言い方を残す候補です';
const finite=Number.isFinite,clean=x=>String(x??'').normalize('NFKC').replace(/[\s\p{P}\p{S}▁]/gu,'');
let segmenter;
try{segmenter=new Intl.Segmenter('ja',{granularity:'word'});}catch{}
const chars=words=>words.flatMap(w=>{
 const letters=[...clean(w.text)],a=w.start,b=Math.max(a,finite(w.end)?w.end:a);
 return !finite(a)?[]:letters.map((c,i)=>({c,a:a+(b-a)*i/letters.length,b:a+(b-a)*(i+1)/letters.length,uncertain:w.needsReview}));
});
export function repeatedStarts(words,groups,rms,{duration=Infinity,fps=30}={}){
 if(!segmenter||!rms?.length)return [];
 const rows=chars(words),text=rows.map(w=>w.c).join('');
 if(text.length!==rows.length)return repeatedStarts(words.map(w=>({...w,text:[...String(w.text)].filter(c=>c.length===1).join('')})),groups,rms,{duration,fps});
 const prev=groups.flatMap(g=>chars(g.second_words||[]));
 const paired=prev.map(w=>w.c).join('');
 if(paired.length!==prev.length)return [];
 const lexical=new Set();
 for(const part of segmenter.segment(text)){
  if(part.isWordLike)lexical.add(part.index);
 }
 const levels=(a,b)=>{
  const out=[];for(let i=Math.max(0,Math.ceil(a/.02-.5));i<rms.length&&(i+.5)*.02<=b;i++)if(finite(rms[i]))out.push(rms[i]);
  return out;
 };
 const snap=(time,lo,hi)=>{
  if(hi<lo)return null;
  const t=quietBoundary(rms,time,{min:lo,max:hi,radius:.16});
  const near=levels(time-.28,time+.28).sort((a,b)=>a-b),db=rms[Math.floor(t/.02)];
  // With no local trough leave the existing detector in charge rather
  // than choosing a cut directly through a syllable.
  return finite(db)&&(db<=-60||db<=near[Math.floor(near.length*.70)]-8)?t:null;
 };
 const out=[];let cursor=0;
 for(let i=0;i<rows.length-5;i++){
  if(rows[i].a<cursor||!lexical.has(i)||rows[i].uncertain)continue;
  for(let len=Math.min(6,rows.length-i);len>=2;len--){
   const word=text.slice(i,i+len);
   if(!/^[\p{Script=Han}々]{2,4}$/u.test(word)&&
      !(len>=3&&/^[\p{Script=Han}ぁ-ゖァ-ヶー]+$/u.test(word)&&lexical.has(i+len)&&/\p{Script=Han}/u.test(word)))continue;
   const starts=[i];
   for(let k=i+len;k+len<=rows.length&&rows[k].a-rows[i].a<=6;k++){
    const last=starts.at(-1);
    if(k-last>len+8||rows[k].a-rows[last].a>2.9)break;
    if(text.startsWith(word,k)&&!rows[k].uncertain){starts.push(k);k+=len-1;}
   }
   if(starts.length<3||starts.length>5)continue;
   const last=starts.at(-1),a=rows[i].a,b=rows[last].a;
   if(b-a<.55||!rows[last+len+2]||rows[last+len+2].a-rows[last+len-1].b>1.6)continue;
   const continued=starts.slice(0,-1).map((j,m)=>text.slice(j+len,starts[m+1]));
   if(!continued.some(s=>s.length<=1||/^[のにをがでと、]$/u.test(s)))continue;
   // Repeated identical full clauses, conjunctions, or separated examples
   // in a list are not a repeated failed start.
   if(continued.some(s=>s.length>=7||/^(?:と|や|も|は|について)$/u.test(s)))continue;
   let at=0,corroborated=true;
   for(const j of starts){
    while(at<prev.length&&prev[at].a<rows[j].a-.65)at++;
    while(at<prev.length&&prev[at].a<=rows[j].a+.65&&(!paired.startsWith(word,at)||prev[at].uncertain))at++;
    if(at>=prev.length||prev[at].a>rows[j].a+.65){corroborated=false;break;}
    at+=len;
   }
   if(!corroborated)continue;
   const l=snap(a,Math.max(0,a-.14,rows[i-1]?.b??0),a+.026);
   const r=snap(b,Math.max(l??0,b-.16,rows[last-1].b),Math.min(duration,b+.008));
   if(l==null||r==null||r-l<.55)continue;
   out.push({id:'restarts17:'+Math.round(a*1000)+':'+word,type:'言い直し・重複',a:Math.round(l*fps),b:Math.round(r*fps),
    startSeconds:l,endSeconds:r,confidence:'review',reason:startReason,removeText:text.slice(i,last),
    keepText:text.slice(last,last+len+6),repeatedStart:true});
   cursor=b+.12;break;
  }
 }
 return out;
}
