let sync=null;
self.onmessage=async ({data:d})=>{
 try{
  if(d.op==='open'){
   const root=await navigator.storage.getDirectory();
   const folder=await root.getDirectoryHandle(d.dir,{create:true});
   const h=await folder.getFileHandle(d.name==='mono16-v5.pcm'?'mono16-v5.pcm':d.name==='mono16.pcm'?'mono16.pcm':'voice.pcm',{create:true});
   sync=await h.createSyncAccessHandle();
   if(sync.getSize()<d.bytes)throw Error('保存していた音声が足りません。最初から読み直してください。');
   if(sync.getSize()>d.bytes)sync.truncate(d.bytes);
  } else if(d.op==='write'){
   if(!sync)throw Error('音声データを保存できません。');
   const n=sync.write(new Uint8Array(d.buffer),{at:d.position});
   if(n!==d.buffer.byteLength)throw Error('端末に音声を最後まで保存できません。空き容量を確認してください。');
   sync.flush();
  }else if(d.op==='close'&&sync){sync.flush();sync.close();sync=null;}
  self.postMessage({id:d.id,ok:true});
 }catch(e){if(d.op==='open'&&sync){sync.close();sync=null;} self.postMessage({id:d.id,error:String(e?.message||e)});}
};
