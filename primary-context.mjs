/* Real audio on both sides of the owned first-pass region. The padding is
 * never a second owner. Local rereads repair sparse first-pass windows
 * before the completed primary transcript is committed to the detector. */
import {coverageStats,unionSpans} from './coverage.mjs';
const mid=w=>(w.start+w.end)*.5;
const norm=s=>String(s??'').normalize('NFKC').replace(/[\s\p{P}\p{S}]/gu,'');
export function paddedRegion(a,b,duration){
 return {a:Math.max(0,a-.30),b:Math.min(duration,b+.30)};
}
export function ownedPrimary(words,a,b,tail=[],last=false){
 return words.filter(w=>{
  const t=mid(w);
  if(t<a-1e-7||t>=b-1e-7&&!(last&&t<=b+1e-7))return false;
  // Deduplicate only near-identical times, not spoken restarts.
  return norm(w.text)&&!tail.some(p=>norm(p.text)===norm(w.text)&&Math.abs(mid(p)-t)<.13&&Math.min(p.end,w.end)-Math.max(p.start,w.start)>.006);
 });
}
export function sparsePrimaryRegions(voice,words,duration){
 const holes=coverageStats(voice,words,duration).holes;
 return unionSpans(holes.map(h=>[h.start,h.end]),.81).filter(([a,b])=>b-a>=1.34).flatMap(([a,b])=>{
  const n=Math.ceil((b-a)/8.4);
  return Array.from({length:n},(_,i)=>[a+(b-a)*i/n,a+(b-a)*(i+1)/n]);
 }).slice(0,Math.max(2,Math.ceil(duration/14)));
}
function anchored(old,fresh,edge,side){
 const good=[];
 for(let i=0;i<old.length-1;i++){
  const o=old[i],p=old[i+1],t=mid(o);
  if(Math.abs(t-edge)>.88||side==='left'&&t>edge+.12||side==='right'&&t<edge-.35)continue;
  const x=norm(o.text),y=norm(p.text);
  if(!x||!y||/[ぁ-ん]$/u.test(x)&&x===y)continue;
  for(let j=0;j<fresh.length-1;j++){
   if(x!==norm(fresh[j].text)||y!==norm(fresh[j+1].text)||Math.abs(t-mid(fresh[j]))>.52||Math.abs(mid(p)-mid(fresh[j+1]))>.56)continue;
   const third=norm(old[i+2]?.text),matchesThird=third&&third===norm(fresh[j+2]?.text)&&Math.abs(mid(old[i+2])-mid(fresh[j+2]))<.55;
   good.push({i,j,score:(matchesThird?0:.25)+Math.abs(t-edge)+Math.abs(t-mid(fresh[j]))});
  }
 }
 return good.sort((a,b)=>a.score-b.score)[0];
}
export function repairPrimary(words,fresh,[a,b],{head=false,weakLead=false}={}){
 if(fresh.length<3)return words;
 const x=head?null:anchored(words,fresh,a,'left'),y=anchored(words,fresh,head?a+.45:b,'right');

 let i=x?x.i+2:words.findIndex(w=>mid(w)>=a-(head?.55:.25)),j=y?y.i:words.findIndex(w=>mid(w)>=b+.20);
 let m=x?x.j+2:head||weakLead?0:fresh.findIndex(w=>mid(w)>=a-.30),n=y?y.j:fresh.findIndex(w=>mid(w)>b+.27);
 if(i<0)i=words.length;if(j<0)j=words.length;if(m<0)m=fresh.length;if(n<0)n=fresh.length;
 if(i>j||m>=n)return words;
 const outgoing=words.slice(i,j),incoming=fresh.slice(m,n).map((w,k)=>{
  if((head||weakLead)&&!x&&w.start<a-.34){
   // Zipformer can backdate the head token to the first input sample.
   // Keep the text but don't present that guessed time as measured.
   const t=Math.min(a-.045,Math.max(a-.32,(words[i-1]?.end??0)+.002)+k*.035);
   return {...w,start:t,end:t+.025,timed:false};
  }
  return w;
 });
 const text=xs=>xs.map(w=>norm(w.text)).join(''),newText=text(incoming),oldText=text(outgoing);
 if([...newText].length<Math.max(3,[...oldText].length+2))return words;
 // An independent reread may improve a stranded character, but cannot
 // replace fluent material unless it contains that material in order.
 let pos=0,miss=0;
 for(const c of oldText){const k=newText.indexOf(c,pos);if(k<0)miss++;else pos=k+1;}
 if(miss&&[...oldText].length>2||head&&!y&&outgoing.length>2)return words;
 const before=words[i-1],after=words[j];
 if(before&&mid(incoming[0])<mid(before)-.06||after&&mid(incoming.at(-1))>mid(after)+.06)return words;
 return [...words.slice(0,i),...incoming,...words.slice(j)];
}
export function primaryBlocks(blocks,words,duration){
 // Keep original audio bounds for the displayed segment, placing only
 // repaired words into the chronological slots; words remain immutable.
 const out=blocks.map(x=>({...x,words:[],text:''}));
 let j=0;
 for(const w of words){
  while(j+1<out.length&&mid(w)>=out[j+1].start)j++;
  if(out[j]){out[j].words.push(w);out[j].text+=w.text;}
 }
 for(const [i,g] of out.entries()){
  if(g.words.length){g.start=Math.max(0,Math.min(g.start,g.words[0].start));
   g.end=Math.min(duration,Math.max(g.end,...g.words.map(w=>w.end)));}
 }
 return out;
}

export function anchorLeading(words,readStart,ownerStart,previous){
 const first=words[0],next=words[1];
 if(!first||!next||first.start>=ownerStart||first.start-readStart>.055||
    next.start-first.start>1.40||next.start<ownerStart+.023)return words;
 if(previous&&norm(previous.text)===norm(first.text)&&Math.abs(previous.start-next.start)<.36)return words;
 const t=Math.max(ownerStart+.003,next.start-.18);
 return [{...first,start:t,end:Math.min(next.start,t+.072),timed:false},...words.slice(1)];
}
export function seamOverlap(left,right,boundary){
 // A split hypothesis may recognize the *same* two tokens on both sides.
 // Match only a tight suffix/prefix at this window seam. Preserve other
 // spoken repeats, even when the spelling is identical.
 for(let n=Math.min(6,left.length,right.length-2);n>=2;n--){
  const a=left.slice(-n),b=right.slice(0,n);
  if(mid(a[0])<boundary-.74||mid(b[0])>boundary+.27)continue;
  if(a.every((w,i)=>norm(w.text)&&norm(w.text)===norm(b[i].text)&&Math.abs(mid(w)-mid(b[i]))<.58)&&
     mid(a.at(-1))<=boundary+.06&&mid(b.at(-1))>=boundary-.06)return n;
 }
 return 0;
}
export function compactRepeats(words){
 const out=[];
 for(let i=2;i<words.length-5;i++){
  for(let n=2;n<=3;n++){
   const a=words.slice(i,i+n),b=words.slice(i+n,i+n*2);
   if(b.length<n||b[0].start-a[0].start>.44||b[0].start<=a[0].start+.045||b.at(-1).end-a[0].start>1.02)continue;
   const name=a.map(w=>norm(w.text)).join('');
   if(!/[\p{Script=Han}]/u.test(name)||a.some((w,k)=>norm(w.text)!==norm(b[k].text)))continue;
   const before=words.slice(i-2,i).map(w=>norm(w.text)).join('');
   const after=words.slice(i+n*2,i+n*2+2).map(w=>norm(w.text)).join('');
   if(before.length<2||after.length<2)continue;
   out.push({i,n,start:a[0].start,end:b.at(-1).end,before,after,name});i+=n*2-1;break;
  }
 }
 return out;
}
export function corroboratedSingleton(repeat,packet){
 const s=norm(packet.text);
 const {before,after,name}=repeat;
 if(s.includes(name+name)||!s.includes(name+after))return false;
 const nearby=(packet.words||[]).filter(w=>Number.isFinite(w.start)&&w.start>=repeat.start-.55&&w.start<=repeat.end+.45);
 return nearby.map(w=>norm(w.text)).join('').includes(name);
}
