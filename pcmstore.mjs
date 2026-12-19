export function pcmStore(){
 let seq=0;
 const p=new Map(), worker=new Worker(new URL('./pcmstore.worker.mjs',import.meta.url),{type:'module'});
 worker.onmessage=({data:d})=>{const pending=p.get(d.id);if(pending){p.delete(d.id);d.ok?pending.ok():pending.no(new Error(d.error));}};
 worker.onerror=(e)=>{for(const t of p.values())t.no(new Error(e.message||'音声保存の準備ができません。'));p.clear();};
 function request(op,extra={},transfer=[]){
  return new Promise((ok,no)=>{
   const id=++seq;p.set(id,{ok,no});worker.postMessage({id,op,...extra},transfer);
  });
 }
 return {open:(dir,bytes,name)=>request('open',{dir,bytes,name}),write:(position,buffer)=>request('write',{position,buffer},[buffer]),close:async()=>{try{await request('close');}finally{worker.terminate();}},abort:()=>worker.terminate()};
}
