// Preserve the recognizer's typography. Only reconcile harmless Unicode /
// whitespace differences between its textual and token representations.
const fold=s=>s.normalize('NFKC').replace(/[\s▁]/gu,'');
const isSpecial=s=>/^<(?:blk|s|\/s|pad|unk)>$/iu.test(s);
const clamp=(t,a,b)=>Math.max(a,Math.min(b,t));
export function alignReazon(raw,{start=0,seconds}={}){
 const text=String(raw?.text??'').trim();
 if(!text||!(seconds>0))return {text,words:[]};
 const input=Array.isArray(raw?.tokens)?raw.tokens:[];
 const stamps=raw?.timestamps??raw?.times;
 const tokens=input.map((t,i)=>({text:String(t??'').replace(/▁/g,' ').replace(/^<space>$/,' '),t:Number(stamps?.[i]),raw:String(t??'')}))
  .filter(x=>x.raw&&!isSpecial(x.raw));
 const n=tokens.length;
 if(!n||fold(tokens.map(x=>x.text).join(''))!==fold(text)){
  // Do not invent trustworthy word time when token/output alignment fails.
  return {text,words:[{text,start,end:start+seconds,timed:false,p:.4}]};
 }
 const words=[];let previous=0;
 // ANCHOR12: trust observed onsets, shorten inferred tails before pauses.
 for(let i=0;i<n;i++){
  const token=tokens[i], rawTime=token.t;
  const known=Number.isFinite(rawTime)&&rawTime>=-.055&&rawTime<=seconds+.055;
  const l=known?clamp(rawTime,previous,seconds):previous;
  const next=tokens[i+1]?.t;
  const outside=Number.isFinite(next)?clamp(next,l,seconds):seconds;
  const expected=clamp(.056*[...token.text.trim()].length,.045,.25);
  const r=known?Math.max(l,Math.min(l+Math.max(.09,expected*1.6),outside)):l;
  const timed=known&&r-l>=.018&&Math.abs(l-rawTime)<.055;
  words.push({text:token.text,start:start+l,end:start+r,timed,p:timed?.8:.38});previous=l;
 }
 return {text,words};
}
// ANCHOR12 passes one speech block per recognition call. Padding is synthetic
// silence, separate from the real ~100ms margins in speechmap's lo/hi.
export function independentSecond(work,duration){
 return (work||[]).flatMap(row=>{
  const [i,j,s,z,l,r]=row;
  if(!Number.isInteger(i)||!Number.isInteger(j)||![s,z,l,r].every(Number.isFinite)||z<=s||r<=l)return [];
  const a=clamp(l,0,duration),b=clamp(r,a,duration);
  return b<=a?[]:[{i,j,s,z,a,b,pad:.70,voiced:z-s}];
 });
}
