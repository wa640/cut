let dbJob;
function db(){
 if(!dbJob)dbJob=new Promise((ok,no)=>{
   const req=indexedDB.open('silencecut-ipad-pilot',1);
   req.onupgradeneeded=()=>req.result.createObjectStore('app');
   req.onsuccess=()=>ok(req.result);req.onerror=()=>no(req.error);
 });
 return dbJob;
}
async function op(mode,run){
 const q=await db();
 return new Promise((ok,no)=>{
  const t=q.transaction('app',mode);let result;
  const req=run(t.objectStore('app'));
  req.onsuccess=()=>{result=req.result};
  t.oncomplete=()=>ok(result);t.onerror=()=>no(t.error);t.onabort=()=>no(t.error);
 });
}
export const read=key=>op('readonly',s=>s.get(key));
export const save=(key,value)=>op('readwrite',s=>s.put(value,key));
export async function fingerprint(file){
 const n=65536,m=Math.max(0,Math.floor((file.size-n)/2));
 const bites=[new TextEncoder().encode(String(file.size)),...await Promise.all([0,m,Math.max(0,file.size-n)].map(async x=>new Uint8Array(await file.slice(x,x+n).arrayBuffer())))];
 const joined=new Uint8Array(bites.reduce((n,x)=>n+x.length,0));let at=0;
 for(const s of bites){joined.set(s,at);at+=s.length;}
 const hash=await crypto.subtle.digest('SHA-256',joined);
 return [...new Uint8Array(hash)].map(v=>v.toString(16).padStart(2,'0')).join('');
}
export async function localFolder(key){
 const f=await navigator.storage.getDirectory();
 return await f.getDirectoryHandle('sc13-'+key.slice(0,32),{create:true});
}
export async function writer(folder,name,keepExistingData=false){
 const handle=await folder.getFileHandle(name,{create:true});
 if(typeof handle.createWritable!=='function')throw Error('このSafariでは端末内への書き込みが使えません。iPadOS 26以降で開いてください。');
 const stream=await handle.createWritable({keepExistingData});
 return {handle,stream};
}
