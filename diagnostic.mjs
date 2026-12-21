export function createJournal({storage,key='silencecut-ipad-diagnostic-v3',now=Date.now}={}){
 if(storage===undefined)try{storage=globalThis.localStorage}catch{}
 let s=null;try{const x=JSON.parse(storage?.getItem(key)??'null');if(x?.version===1&&x.video&&Array.isArray(x.events))s=x}catch{}
 const clone=x=>JSON.parse(JSON.stringify(x)),prior=s?.status==='active'?clone(s):null;
 const num=x=>typeof x==='number'&&Number.isFinite(x)&&x>=0?x:null,txt=(x,n=200)=>typeof x==='string'?x.slice(0,n):'';
 const save=()=>{try{storage?.setItem(key,JSON.stringify(s));return !!storage}catch{return false}};
 return {begin({name,size,duration,fingerprint}={}){s={version:1,status:'active',startedAt:now(),updatedAt:now(),video:{name:txt(name,256),size:num(size),duration:num(duration),fingerprint:txt(fingerprint,64)},events:[]};return save()},
 record(phase,{chunk,totalChunks,estimatedBytes,wasmBytes,jsHeapBytes,detail,model}={}){if(s?.status!=='active')return false;s.updatedAt=now();s.phase=txt(phase,80);s.events.push({at:s.updatedAt,phase:s.phase,chunk:num(chunk),totalChunks:num(totalChunks),estimatedBytes:num(estimatedBytes),wasmBytes:num(wasmBytes),jsHeapBytes:num(jsHeapBytes),detail:txt(detail),model:txt(model,16)});s.events=s.events.slice(-48);return save()},
 finish(status='done',detail=''){if(s?.status!=='active')return false;s.status=txt(status,32)||'done';s.updatedAt=now();s.detail=txt(detail);return save()},read:()=>clone(s),interrupted:()=>clone(prior),clear(){s=null;try{storage?.removeItem(key)}catch{}}};
}
