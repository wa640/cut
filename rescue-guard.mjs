/* A read of padded audio is never permission to insert its neighbors. */
const eps=1e-6,n=Number.isFinite;
export const canon=x=>String(x??'').normalize('NFKC').replace(/[ァ-ヶ]/g,c=>String.fromCharCode(c.charCodeAt(0)-96))
 .replace(/[\p{P}\p{S}\s▁]/gu,'').replace(/なにか/gu,'なんか');
const join=words=>words.map(w=>String(w.text??'')).join('');
const point=w=>n(w.start)&&n(w.end)&&w.end>=w.start;
const collide=(x,y)=>x.start<y.end-eps&&y.start<x.end-eps||point(y)&&y.end-y.start<.012&&y.start>=x.start-eps&&y.start<=x.end+eps;
const fillers=new Set(['え','えー','ええ','えーと','ええと','えっと','えーっと','ええっと','あ','あー','あの','あのー','あのう','うーん','うん','んー','そのー','まあ','まー']);

function anchored(words,existing,l,r){
 return words.every(w=>point(w)&&w.timed&&!w.needsReview&&w.end-w.start>=.012&&
  w.start>=l-eps&&w.end<=r+eps&&!existing.some(x=>point(x)&&canon(x.text)&&collide(w,x)));
}
export function stageRescue(packet,u,existing,{model='reazon'}={}){
 if(!packet||packet.annotationOnly||packet.needsReview||!canon(packet.text))return [];
 if(model==='basegap'&&/ご視聴(?:いただき)?ありがとう|ありがとうございました|チャンネル登録/u.test(canon(packet.text)))return [];
 const l=u.l,r=u.r;
 if(![l,r].every(n)||r-l<.5-eps)return [];
 const groups=[];
 // Reject boundary-crossing WORDS as a whole. No clipping or moving of
 // timestamps, even if a part of the word falls inside the target.
 for(const w of packet.words||[]){
  if(!canon(w.text)||!anchored([w],existing,l,r)){
   if(groups.at(-1)?.length)groups.push([]);continue;
  }
  const tail=groups.at(-1);
  if(tail&&(!tail.length||w.start>=tail.at(-1).end-eps&&w.start-tail.at(-1).end<=.20))tail.push({...w});
  else groups.push([{...w}]);
 }
 return groups.flatMap(words=>{
  if(!words.length)return [];
  const normalized=canon(join(words)),isFiller=model==='basegap'&&u.short&&fillers.has(normalized);
  const a=words[0].start,b=words.at(-1).end;
  const support=words.reduce((v,w)=>v+w.end-w.start,0);
  if(!isFiller&&([ ...normalized ].length<(model==='basegap'?3:2)||support<Math.min(.16,(r-l)*.32)))return [];
  return [{words,model,l,r,filler:isFiller,at:[a,b]}];
 });
}
function localText(existing,start,end){
 // Keep transcript order: token timestamps sometimes run backwards at a
 // Japanese word split (e.g. the second character before the first).
 const near=existing.filter(w=>point(w)&&canon(w.text)&&w.end>=start-.85&&w.start<=end+.85);
 const left=near.filter(w=>w.end<=start+eps).slice(-12),right=near.filter(w=>w.start>=end-eps).slice(0,12);
 return [join(left).slice(-52),join(right).slice(0,52)];
}
function lookupParts(block,original){
 const [a,b]=block.at,[l,r]=localText(original,a,b);
 return [join(block.words).slice(0,160),l,r];
}
const han=/\p{Script=Han}/u;
const options=(s,value)=>[...new Set([canon(s),canon(value?.reading),...(value?.alternates??[]).map(canon)].filter(Boolean))];
function common(a,b){
 let best=0;
 for(let k=1;k<=Math.min(a.length,b.length);k++){
  for(let i=0;i+k<=a.length;i++)if(b.includes(a.slice(i,i+k)))best=k;
 }
 return best;
}
function echo(candidate,neighbor){
 if(!candidate||!neighbor)return false;
 if(neighbor.includes(candidate))return true;
 // Common single kanji stems with changed inflections must not be
 // duplicated simply because the end of a word got a different token.
 if(candidate.length<=5&&/^\p{Script=Han}[ぁ-ゖ]+$/u.test(candidate)&&
    (neighbor.startsWith(candidate[0])||neighbor.endsWith(candidate[0])))return true;
 // Context-tails can differ in conjugation or be retokenized across the
 // seam (e.g. いき / いきます, あっ / あう, なにか / なんか).
 for(let k=2;k<=Math.min(candidate.length,neighbor.length);k++){
  if(neighbor.endsWith(candidate.slice(0,k))||neighbor.startsWith(candidate.slice(-k)))return true;
 }
 const c=common(candidate,neighbor);
 if(c>=2&&c>=Math.ceil(Math.min(candidate.length,neighbor.length)*.60))return true;
 const stem=x=>x.replace(/(?:ます|です|った|って|っ|う|て|た|ね)$/u,'');
 if(candidate.length<=6){
  const stemmed=stem(candidate);
  if(stemmed.length&&stemmed!==candidate){
   for(let size=2;size<=Math.min(7,neighbor.length);size++){
    if([neighbor.slice(0,size),neighbor.slice(-size)].some(s=>s!==stem(s)&&stem(s)===stemmed))return true;
   }
  }
 }
 return false;
}
/**
 * Validate a batch of candidate phrase-reads together using the shared
 * dictionary. Unknown readings near a Kanji boundary are rejected, not guessed.
 * The second pass for candidate detection does NOT consume these insertions.
 */
export async function acceptRescues(blocks,existing,normalize,signal){
 let overlaps=0,echoes=0,unknown=0;
 const inputs=blocks.map(x=>lookupParts(x,existing)).flat();
 if(!inputs.length)return {accepted:[],audit:{added:0,overlaps:0,echoes:0,unknown:0}};
 let reads=[];
 try{
  if(inputs.some(s=>han.test(s)))reads=await normalize(inputs,signal);
 }catch(e){if(signal?.aborted)throw signal.reason;/* reject unresolved Kanji below */}
 const accepted=[],acceptedBlocks=[];
 for(const [i,x] of blocks.entries()){
  if(signal?.aborted)throw signal.reason;
  const together=[...existing,...accepted];
  if(!anchored(x.words,together,x.l,x.r)){overlaps++;continue;}
  const [word,left,right]=inputs.slice(i*3,i*3+3),info=reads.slice(i*3,i*3+3);
  if([word,left,right].some((s,k)=>han.test(s)&&(!info[k]?.reading||info[k]?.unknown))){unknown++;continue;}
  const forms=options(word,info[0]), neighbors=[...options(left,info[1]),...options(right,info[2])];
  const prior=acceptedBlocks.filter(p=>Math.min(Math.abs(p.at[1]-x.at[0]),Math.abs(x.at[1]-p.at[0]))<.16).flatMap(p=>p.forms);
  if(forms.some(form=>[...neighbors,...prior].some(neighbor=>echo(form,neighbor)))){echoes++;continue;}
  acceptedBlocks.push({at:x.at,forms});
  accepted.push(...x.words.map(w=>({...w,rescue16:true,rescueModel:x.model,scope:[x.l,x.r],
   ...(x.filler?{filler:true,reason:'独立した短い声をBaseで確認しました。フィラーの可能性があります。'}:{})})));
 }
 return {accepted,audit:{added:accepted.length,overlaps,echoes,unknown,unsafe:countRescueIntersections(existing,accepted)}};
}
export function countRescueIntersections(existing,inserted){
 return inserted.reduce((c,w,i)=>c+(!w.scope||!anchored([w],[...existing,...inserted.slice(0,i)],...w.scope)?1:0),0);
}
