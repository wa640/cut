// Work on source times and the actual VFR frame grid, using the same nearest
// frame rule as the remuxer. Unmeasured or audible gaps are kept, not guessed.
const EPS=1e-7, STEP=.02;
export function mergeKeeps(spans){
 const out=[];
 for(const [l,r] of spans.filter(([l,r])=>Number.isFinite(l)&&Number.isFinite(r)&&r-l>EPS).sort((a,b)=>a[0]-b[0])){
  const p=out.at(-1);
  if(p&&l<=p[1]+EPS)p[1]=Math.max(p[1],r);else out.push([l,r]);
 }
 return out;
}
export function invertRanges(spans,duration){
 let at=0;const out=[];
 for(const [l0,r0] of mergeKeeps(spans)){
  const l=Math.max(0,Math.min(l0,duration)),r=Math.max(l,Math.min(r0,duration));
  if(l>at+EPS)out.push([at,l]);at=Math.max(at,r);
 }
 if(at<duration-EPS)out.push([at,duration]);
 return out;
}
export function makeQuietCheck(rms=[],peaks=[],{noAudio=false}={}){
 if(noAudio)return ()=>true;
 const levels=Array.from(rms).filter(Number.isFinite).sort((a,b)=>a-b);
 const base=levels[Math.floor((levels.length-1)*.18)]??-86;
 const limit=Math.max(-82,Math.min(-48,base+7));
 const peakLimit=10**((limit+12)/20);
 return ([l,r])=>{
  const a=Math.max(0,Math.floor(l/STEP+EPS)),b=Math.ceil(r/STEP-EPS);
  if(b<=a||b>rms.length)return false;
  for(let i=a;i<b;i++){
   if(!Number.isFinite(rms[i])||rms[i]>limit||Number.isFinite(peaks[i])&&peaks[i]>peakLimit)return false;
  }
  return true;
 };
}
function lower(g,t){
 let a=0,b=g.length;while(a<b){const m=(a+b)>>1;if(g[m]<t-EPS)a=m+1;else b=m;}return a;
}
function nearest(g,t){
 if(t>=g.at(-1)-EPS)return g.length-1;
 const q=Math.min(g.length-1,lower(g,t));
 return q&&g[q]-t>=t-g[q-1]-EPS?q-1:q;
}
export function isShortKeep(span,g){
 const [l,r]=span;
 return r-l<.2-EPS||nearest(g,r)-nearest(g,l)<2||g[nearest(g,r)]-g[nearest(g,l)]<.2-EPS;
}
export function expandKeep([l,r],g){
 // Floor the beginning, ceil the end so no speech from the original is lost.
 let a=Math.min(g.length-1,lower(g,l)),b=Math.min(g.length-1,lower(g,r));
 if(a&&g[a]>l+EPS)a--;
 const last=g.length-1;
 while((b-a<2||g[b]-g[a]<.2-EPS)&&(a>0||b<last)){
  if(!a)b++;
  else if(b===last)a--;
  else if(l-g[a-1]<=g[b+1]-r)a--;
  else b++;
 }
 return [g[a],g[b]];
}
export function repairShortKeeps(source,grid,isQuiet){
 const keep=[],events=[];
 let longest=null;
 for(const span of mergeKeeps(source)){
  if(!longest||span[1]-span[0]>longest[1]-longest[0])longest=span;
  if(!isShortKeep(span,grid)){keep.push(span);continue;}
  if(isQuiet(span)){events.push({mode:'quiet',span});continue;}
  const expanded=expandKeep(span,grid);keep.push(expanded);events.push({mode:'voice',span,expanded});
 }
 if(!keep.length&&longest){
  // Never produce a zero-frame file if editing leaves only short quiet bits.
  const expanded=expandKeep(longest,grid);keep.push(expanded);
  const index=events.findIndex(e=>e.span===longest);
  events[index]={mode:'minimum',span:longest,expanded};
 }
 return {keep:mergeKeeps(keep),events};
}
export function shortKeepSummary(events){
 if(!events.length)return '';
 const n=m=>events.filter(e=>e.mode===m).length;
 return [n('quiet')&&('短い無音を結合 '+n('quiet')+'区間'),n('voice')&&('音を残すためカットを短縮 '+n('voice')+'区間'),
 n('minimum')&&'再生できる最短の映像を保持'].filter(Boolean).join(' ／ ');
}
