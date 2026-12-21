// Both the source and kept text are modeled as whole Janome morphemes.
// Never create a boundary by rounding to a character inside a morpheme.
const N=Number.isFinite,EPS=1e-6;
const end=w=>N(w.end)?Math.max(w.start,w.end):w.start;
const isSpeech=x=>/[\p{L}\p{N}]/u.test(x);
export function morphSpans(words,surfaces){
 const chars=words.flatMap(w=>[...w.text].map(c=>({c,a:w.start,b:end(w),review:!!w.needsReview})));
 if(!Array.isArray(surfaces)||surfaces.join('')!==chars.map(x=>x.c).join(''))return null;
 let at=0;
 const result=[];
 for(const surface of surfaces){
  const n=[...surface].length,items=chars.slice(at,at+n);at+=n;
  if(!isSpeech(surface))continue;
  const left=items[0]?.a,right=Math.max(...items.map(x=>x.b));
  if(!N(left)||!N(right)||right-left>20)return null;
  result.push({s:surface,a:left,b:Math.max(left,right),uncertain:items.some(x=>x.review)});
 }
 return result;
}
const join=rows=>rows.map(q=>q.s).join('');
const overlap=(a,b,l,r)=>Math.min(b,r)-Math.max(a,l);
function fence(morphs,i,rms,grid,edge){
 // Preserve neighboring morphology by searching only between the acoustic
 // extent of one morpheme and the onset of the next. Shared-timestamp
 // morphemes (one ASR token split by Janome) are intentionally not cut.
 const last=morphs[i-1],next=morphs[i];
 let lo=last?last.b:0,hi=next?next.a:(edge??Infinity);
 if(last?.uncertain||next?.uncertain||hi<lo-EPS||!N(hi))return null;
 const target=edge??(lo+hi)*.5;
 lo=Math.max(lo,target-.27);hi=Math.min(hi,target+.27);
 let value=null,best=Infinity;
 const check=(t)=>{
  if(t<lo-EPS||t>hi+EPS)return;
  const db=rms[Math.min(rms.length-1,Math.max(0,Math.floor(t/.02)))]??-100;
  const score=db+5*Math.abs(t-target);
  if(score<best){best=score;value=t;}
 };
 if(grid?.length){
  let l=0,r=grid.length;
  while(l<r){const m=(l+r)>>1;if(grid[m]<lo-EPS)l=m+1;else r=m;}
  for(let j=l;j<grid.length&&grid[j]<=hi+EPS;j++)check(grid[j]);
 }else{
  check(lo);check(hi);
  for(let j=Math.ceil(lo/.02-.5);(j+.5)*.02<=hi;j++)check((j+.5)*.02);
 }
 return value;
}
const pivots=['だからそういう意味でも','そういう意味でも','そういう点でも','そういった意味で','そういう意味で','ですから','だから','なので'];
// A repeated phrase separated by an explanatory connector is a restart:
// protect the connector and the complete second version from older partial
// matches. Both occurrences must be lexically aligned, not audio guesses.
export function connectorRetakes(morphs,rms,grid){
 if(!morphs?.length)return [];
 const out=[];
 for(let k=1;k<morphs.length;k++){
  let lead='',after=-1;
  for(let x=k;x<Math.min(k+8,morphs.length);x++){
   lead+=morphs[x].s;
   if(!pivots.some(p=>p.startsWith(lead)))break;
   if(pivots.includes(lead))after=x+1;
  }
  if(after<0||after>=morphs.length)continue;
  for(let i=Math.max(0,k-8);i<k;i++){
   const old=join(morphs.slice(i,k));
   if([...old].length<5||[...old].length>16||morphs[after].a-morphs[i].a>11||
      !(/[\p{Script=Han}]/u.test(old)||old.includes('あなた')))continue;
   let next='',z=after;
   for(;z<Math.min(after+9,morphs.length)&&next.length<=old.length+2;z++){
    next+=morphs[z].s;
    if(old===next||old+'て'===next||old===next+'て')break;
    if(!old.startsWith(next))break;
   }
   if(!(old===next||old+'て'===next||old===next+'て')||z>=morphs.length||morphs.slice(i,z+1).some(m=>m.uncertain))continue;
   const a=fence(morphs,i,rms,grid,morphs[i].a),b=fence(morphs,k,rms,grid,morphs[k].a);
   if(a==null||b==null||b-a<.16)continue;
   out.push({start:a,end:b,level:'review',label:'言い直し・重複',reason:'言い直しの塊だけを削り、つなぎの言葉と後の言い方は残します',
    keepThrough:morphs[z].b,repeatedStart:true,wholeMorph:true});
   k=z;break;
  }
 }
 return out;
}
export function fitMorphCut(cut,morphs,rms,grid){
 if(!morphs)return null; // dictionary unavailable: never risk speech auto cuts
 const {start:a,end:b}=cut;
 if(!N(a)||!N(b)||b-a<.06)return null;
 // Start/end may fall inside words. For a detector candidate, only remove
 // full morphemes already supported by the candidate, never a neighboring
 // word. A short edge sliver of the selected word is allowed; don't treat
 // an isolated 1–2-character fragment as adequate restart evidence.
 const hits=[];
 for(let i=0;i<morphs.length;i++){
  const q=morphs[i],d=q.b-q.a,f=overlap(a,b,q.a,q.b);
  if(f>EPS||d<=EPS&&q.a>=a-EPS&&q.a<b-EPS)hits.push({i,q,d,f});
 }
 if(!hits.length)return cut.wholeMorph?null:cut;
 if(hits.some(x=>x.q.uncertain))return null;
 const strong=hits.filter(x=>x.d<=EPS||x.f>=Math.max(x.d*.67,x.d-.10));
 if(!strong.length)return null;
 const i=strong[0].i,j=strong.at(-1).i;
 const lo=fence(morphs,i,rms,grid,a),hi=fence(morphs,j+1,rms,grid,b);
 if(lo==null||hi==null||hi-lo<.065||Math.abs(lo-a)>.28||Math.abs(hi-b)>.28)return null;
 if(morphs.some(m=>m.a<lo-EPS&&m.b>lo+EPS||m.a<hi-EPS&&m.b>hi+EPS))return null;
 return {...cut,start:lo,end:hi,wholeMorph:true};
}
export function splitMorphs(cuts,morphs){
 return (morphs||[]).filter(m=>cuts.some(([a,b])=>a>m.a+EPS&&a<m.b-EPS||b>m.a+EPS&&b<m.b-EPS));
}
// Export may need to move a frame boundary for HEVC dependencies. In that
// case extend the retained interval (never shave off part of a morpheme).
export function wholeExportKeeps(keep,morphs,grid,autoEdges){
 if(!morphs?.length||!grid?.length||!autoEdges?.length)return keep;
 const near=(t,i)=>autoEdges.some(e=>Math.abs(e[i]-t)<.54);
 const gridLeft=t=>{
  let a=0,b=grid.length;while(a<b){const m=(a+b)>>1;if(grid[m]<=t+EPS)a=m+1;else b=m;}return grid[Math.max(0,a-1)];
 };
 const gridRight=t=>{
  let a=0,b=grid.length;while(a<b){const m=(a+b)>>1;if(grid[m]<t-EPS)a=m+1;else b=m;}return grid[Math.min(grid.length-1,a)];
 };
 return keep.map(([a,b])=>{
  if(near(a,1)){
   for(let i=morphs.length-1;i>=0;i--){const m=morphs[i];if(m.a<a-EPS&&a<m.b-EPS)a=gridLeft(m.a);}
  }
  if(near(b,0)){
   for(const m of morphs)if(m.a<b-EPS&&b<m.b-EPS)b=gridRight(m.b);
  }
  return [a,b];
 });
}

// A whole isolated particle/inflection can also be a bad seam even if the
// dictionary boundaries themselves were exact. Leave true short replies
// alone; restore a neighboring automatic cut rather than deleting more.
export function orphanMorphKeeps(cuts,morphs){
 const spans=cuts.map(x=>x.slice()).sort((a,b)=>a[0]-b[0]),merged=[];
 for(const x of spans){
  const p=merged.at(-1);
  if(p&&x[0]<=p[1]+EPS)p[1]=Math.max(x[1],p[1]);else merged.push(x);
 }
 const orphan=/^(?:た|て|い|う|の|が|は|を|に|で|と|も|か|だ|な|です|ます|した|して|って|けど|から|とか|より|まで|ても)$/u;
 return merged.slice(1).flatMap(([end],i)=>{
  const start=merged[i][1];
  if(end-start>.74||end<=start+EPS)return [];
  const kept=(morphs||[]).filter(w=>(w.a+w.b)*.5>=start&&(w.a+w.b)*.5<end);
  return orphan.test(join(kept))?[[start,end]]:[];
 });
}
