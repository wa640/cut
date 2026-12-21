/** Rewrite only static MOV date metadata. Keep all other safe atom bytes intact. */
const qkey='com.apple.quicktime.creationdate';
const enc=new TextEncoder(), dec=new TextDecoder();
const view=b=>new DataView(b.buffer,b.byteOffset,b.byteLength);
const code=(b,p)=>String.fromCharCode(...b.subarray(p,p+4));
const u32=n=>{const b=new Uint8Array(4);view(b).setUint32(0,n);return b;};
const zero=n=>new Uint8Array(n);
const join=(...parts)=>{const out=new Uint8Array(parts.reduce((s,b)=>s+b.length,0));let p=0;for(const b of parts){out.set(b,p);p+=b.length;}return out;};
const typeBytes=s=>Uint8Array.from(s,c=>c.charCodeAt(0));
const atom=(name,...args)=>{const p=join(...args);return join(u32(8+p.length),typeof name==='string'?typeBytes(name):u32(name),p);};
const data=s=>atom('data',u32(1),zero(4),s);
function parse(b,p=0,z=b.length){
 const a=[];const d=view(b);
 while(p<z){
  if(z-p<8){if(b.subarray(p,z).every(x=>!x))break;throw Error('Truncated metadata atom');}
  let n=d.getUint32(p),h=8;
  if(n===1){if(z-p<16)throw Error('Truncated metadata atom');n=Number(d.getBigUint64(p+8));h=16;}
  if(n===0)n=z-p;
  if(!Number.isSafeInteger(n)||n<h||n>z-p)throw Error('Invalid metadata atom size');
  a.push({type:code(b,p+4),id:d.getUint32(p+4),p,body:p+h,end:p+n});p+=n;
 }
 return a;
}
const raw=(b,x)=>b.subarray(x.p,x.end);
const rest=(b,arr,start,end)=>b.subarray(arr.at(-1)?.end??start,end);
const one=(a,type)=>a.find(x=>x.type===type);
function readMeta(b,x){
 // ISO meta has full-box flags; QuickTime mdta commonly omits them.
 let a;
 try{a=parse(b,x.body,x.end);}catch{}
 if(a&&one(a,'hdlr'))return [0,a];
 if(x.end-x.body>=4){
  try{const t=parse(b,x.body+4,x.end);if(one(t,'hdlr')||!a)return [4,t];}catch{}
 }
 return [0,a??parse(b,x.body,x.end)];
}
function readKeys(b,k){
 if(!k||k.end-k.body<8)return null;
 const entries=parse(b,k.body+8,k.end);
 if(entries.length!==view(b).getUint32(k.body+4))return null;
 return entries;
}
const matching=(b,k)=>k.type==='mdta'&&dec.decode(b.subarray(k.body,k.end))===qkey;
const dateBytes=localDate=>{
 if(typeof localDate!=='string'||!localDate.trim()||enc.encode(localDate).length>255||/[\x00-\x1f]/.test(localDate))throw Error('撮影日時の書式が正しくありません。');
 return enc.encode(localDate);
};
function patchItem(b,x,value){
 try{
  const a=parse(b,x.body,x.end);
  if(a.some(v=>v.type==='data')){
   return atom(x.id,...a.map(v=>v.type==='data'?data(value):raw(b,v)),rest(b,a,x.body,x.end));
  }
 }catch{}
 return atom(x.id,data(value));
}
function patchDay(b,x,value){
 let a;try{a=parse(b,x.body,x.end);}catch{}
 if(a?.some(v=>v.type==='data'))return patchItem(b,x,value);
 // Legacy QuickTime user-data text (length, language, UTF-8 date).
 const h=zero(4),d=view(h);d.setUint16(0,value.length);
 if(x.end-x.body>=4)d.setUint16(2,view(b).getUint16(x.body+2));
 return atom(x.id,h,value);
}
const offsets=new Set(['iloc','idat','iinf','ipro','iref','pitm','iprp','dinf']);
function change(b,x,value,addMissing){
 if(x.type==='©day')return value?patchDay(b,x,value):raw(b,x);
 if(x.type==='udta'){
  const a=parse(b,x.body,x.end);const parts=a.map(z=>['meta','udta','©day'].includes(z.type)?change(b,z,value,addMissing):raw(b,z));
  return atom('udta',...parts,rest(b,a,x.body,x.end));
 }
 if(x.type!=='meta')return raw(b,x);
 const [prefix,a]=readMeta(b,x);
 // File-relative item locations cannot be copied to a rebuilt movie.
 if(a.some(z=>offsets.has(z.type)))return zero(0);
 if(!value)return raw(b,x);
 const h=one(a,'hdlr'),k=one(a,'keys'),il=one(a,'ilst');
 const canMdta=h&&h.end-h.body>=12&&code(b,h.body+8)==='mdta';
 const entries=k?readKeys(b,k):[];
 const matches=canMdta&&entries?entries.flatMap((e,i)=>matching(b,e)?[i+1]:[]):[];
 const newKey=addMissing&&canMdta&&entries&&!matches.length;
 const keyIndex=newKey?entries.length+1:null;
 if(newKey)matches.push(keyIndex);
 const updatedKeys=newKey?atom('keys',k?b.subarray(k.body,k.body+4):zero(4),u32(entries.length+1),
  ...entries.map(z=>raw(b,z)),atom('mdta',enc.encode(qkey))):null;
 const items=il?parse(b,il.body,il.end):[];
 const updatedItems=il||matches.length?atom('ilst',
  ...items.map(z=>matches.includes(z.id)?patchItem(b,z,value):z.type==='©day'?patchDay(b,z,value):raw(b,z)),
  ...matches.filter(id=>!items.some(z=>z.id===id)).map(id=>atom(id,data(value))),
  ...(il?[rest(b,items,il.body,il.end)]:[])):null;
 return atom('meta',b.subarray(x.body,x.body+prefix),
  ...a.map(z=>z===k&&updatedKeys?updatedKeys:z===il&&updatedItems?updatedItems:raw(b,z)),
  ...(!k&&updatedKeys?[updatedKeys]:[]),...(!il&&updatedItems?[updatedItems]:[]),
  rest(b,a,x.body+prefix,x.end));
}
export function patchMetadata(rawBox,{localDate,addMissing=true}={}){
 const b=rawBox instanceof Uint8Array?rawBox:new Uint8Array(rawBox);
 const [x,...extra]=parse(b);
 if(!x||extra.length||x.end!==b.length)throw Error('Expected one complete metadata atom');
 return change(b,x,localDate==null?null:dateBytes(localDate),addMissing);
}
export function newCreationMetadata(localDate){
 const h=atom('hdlr',zero(8),typeBytes('mdta'),zero(13));
 const k=atom('keys',zero(4),u32(1),atom('mdta',enc.encode(qkey)));
 return atom('meta',h,k,atom('ilst',atom(1,data(dateBytes(localDate)))));
}
export function hasCreationMetadata(rawBox){
 const b=rawBox instanceof Uint8Array?rawBox:new Uint8Array(rawBox);
 function has(x){
  if(x.type==='udta')return parse(b,x.body,x.end).some(z=>['meta','udta'].includes(z.type)&&has(z));
  if(x.type!=='meta')return false;
  const [,a]=readMeta(b,x),h=one(a,'hdlr'),k=one(a,'keys'),l=one(a,'ilst');
  if(!h||h.end-h.body<12||code(b,h.body+8)!=='mdta'||!k||!l)return false;
  const keys=readKeys(b,k);
  return !!keys&&parse(b,l.body,l.end).some(z=>z.id>=1&&z.id<=keys.length&&matching(b,keys[z.id-1]));
 }
 return parse(b).some(has);
}
