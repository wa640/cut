/* AAC-LC export from signed 16-bit little-endian stereo PCM on local storage.
   Neither source audio nor calibration audio is transmitted. */
const A=1024,PAD=4096;
const aborted=s=>{if(s?.aborted)throw new DOMException('中止しました','AbortError');};
const us=(n,rate)=>Math.round(n*1e6/rate);

export function audioRanges(keep,rate,sourceFrames){
 let total=0, previous=0;
 return keep.map(([a,b])=>{
  if(!Number.isFinite(a)||!Number.isFinite(b)||a<previous-1e-8||b<=a)throw Error('音声の編集範囲が正しくありません。');
  previous=b;
  const inputStart=Math.round(a*rate), destStart=Math.round(total*rate);
  total+=b-a;
  const frames=Math.round(total*rate)-destStart;
  if(inputStart+frames>sourceFrames+2)throw Error('元の音声の範囲を超えています。');
  return {inputStart,destStart,frames};
 }).filter(r=>r.frames>0);
}
function config(rate,channels,bitrate){return {codec:'mp4a.40.2',sampleRate:rate,numberOfChannels:channels,bitrate,aac:{format:'aac'}};}
export function audioDescription(rate,channels){
 const ix=[96000,88200,64000,48000,44100,32000,24000,22050,16000,12000,11025,8000,7350].indexOf(rate);
 if(ix<0||channels<1||channels>2)throw Error('この音声形式は書き出せません。');
 return Uint8Array.of(16|(ix>>1),((ix&1)<<7)|(channels<<3));
}
function feed(encoder,buf,time,rate,channels){
 const frame=new AudioData({format:'s16',sampleRate:rate,numberOfFrames:buf.length/channels,numberOfChannels:channels,timestamp:us(time,rate),data:buf});
 try{encoder.encode(frame);}finally{frame.close();}
}
function reference(){
 let rng=12345;
 const points=Float64Array.from({length:1050},()=>{rng=(Math.imul(rng,1664525)+1013904223)>>>0;return (rng/2**32-.5)*22000;});
 return Int16Array.from({length:8192},(_,i)=>{
  const t=i/8, f=(1-Math.cos((t%1)*Math.PI))/2, k=Math.floor(t);
  return points[k]*(1-f)+points[k+1]*f;
 });
}
export function recoverLag(out,ref){
 const left=1024,right=7168,scores=[];
 for(let k=0;k+right<=out.length&&k<=16384;k++){
  let xy=0,xx=0,yy=0;
  for(let i=left;i<right;i+=13){const x=ref[i],y=out[k+i];xy+=x*y;xx+=x*x;yy+=y*y;}
  scores.push(xy/Math.max(1e-8,Math.sqrt(xx*yy)));
 }
 let best=0;for(let k=0;k<scores.length;k++)if(scores[k]>scores[best])best=k;
 let other=0;for(let k=0;k<scores.length;k++)if(Math.abs(k-best)>12)other=Math.max(scores[k],other);
 if(best<PAD-2||!(scores[best]>.68)||scores[best]-other<.08)
  throw Error('このブラウザの音声のずれを安全に補正できませんでした。元ファイルは変更していません。');
 return best;
}
const calibration=new Map();
async function calibrate(cfg,description){
 const key=JSON.stringify(cfg);
 if(calibration.has(key))return calibration.get(key);
 const work=(async()=>{
  const rate=cfg.sampleRate,ch=cfg.numberOfChannels,ref=reference(),count=PAD+ref.length+PAD;
  const encoded=[];let fail=null;
  const e=new AudioEncoder({output:c=>encoded.push(c),error:x=>{fail=x;}});
  try{
   e.configure(cfg);
   for(let p=0;p<count;p+=A){
    const b=new Int16Array(A*ch);
    for(let i=0;i<A;i++)b.fill(ref[p+i-PAD]??0,i*ch,(i+1)*ch);
    feed(e,b,p,rate,ch);
   }
   await e.flush();if(fail)throw fail;
  }finally{if(e.state!=='closed')e.close();}
  const decoded=[];
  const d=new AudioDecoder({error:x=>{fail=x;},output:f=>{
   try{
    if(f.sampleRate!==rate||f.numberOfFrames!==A)throw Error('AAC音声の時間単位を確認できませんでした。');
    const values=new Float32Array(f.numberOfFrames);f.copyTo(values,{planeIndex:0,format:'f32-planar'});decoded.push({values,timestamp:f.timestamp});
   }catch(x){fail=x;}finally{f.close();}
  }});
  try{
   d.configure({codec:cfg.codec,sampleRate:rate,numberOfChannels:ch,description});
   for(let i=0;i<encoded.length;i++){
    const c=encoded[i], data=new Uint8Array(c.byteLength);c.copyTo(data);
    d.decode(new EncodedAudioChunk({type:'key',timestamp:us(i*A,rate),duration:us(A,rate),data}));
   }
   await d.flush();if(fail)throw fail;
  }finally{if(d.state!=='closed')d.close();}
  const out=new Float32Array(encoded.length*A);
  // A decoder may discard priming entirely. Packet timestamps, not callback
  // counts, map decoded samples to the encoded timeline.
  let previous=-A;
  for(const {values,timestamp} of decoded){
   const start=Math.round(timestamp*rate/1e6);
   if(!Number.isSafeInteger(start)||start<0||start<previous+A||start+values.length>out.length)
    throw Error('AAC音声の先頭位置を確認できませんでした。');
   out.set(values,start);previous=start;
  }
  return recoverLag(out,ref);
 })();
 calibration.set(key,work);
 try{return await work;}catch(e){calibration.delete(key);throw e;}
}
export async function encodeEditedAudio(pcmFile,keepSeconds,{
 signal,onProgress=()=>{},rate=48000,channels=2,bitrate=192000,
}={}){
 aborted(signal);
 if(typeof AudioEncoder!=='function'||typeof AudioDecoder!=='function'||typeof AudioData!=='function')
  throw Error('この端末にはAAC音声の書き出し機能がありません。iPadOS 26以降のSafariで試してください。');
 if(channels!==2||rate!==48000||pcmFile.size%4)throw Error('48 kHzのステレオ音声を準備できませんでした。');
 const cfg=config(rate,channels,bitrate),description=audioDescription(rate,channels);
 if(!(await AudioEncoder.isConfigSupported(cfg)).supported)throw Error('このSafariではAAC音声を書き出せません。');
 const ranges=audioRanges(keepSeconds,rate,pcmFile.size/4);
 if(!ranges.length)throw Error('書き出す音声がありません。');
 onProgress({phase:'audio-calibration',done:0,total:1});
 const mediaStart=await calibrate(cfg,description);
 aborted(signal);
 const dir=await navigator.storage.getDirectory(), name='edited-audio-'+crypto.randomUUID()+'.bin';
 const handle=await dir.getFileHandle(name,{create:true});
 const dispose=async()=>{try{await dir.removeEntry(name);}catch(e){if(e.name!=='NotFoundError')throw e;}};
 let sink, encoder, failure=null;
 const queue=[],packets=[];let offset=0, sent=0, used=0;
 const buf=new Int16Array(A*channels);
 const total=ranges.at(-1).destStart+ranges.at(-1).frames,ramp=Math.round(rate*.004);
 try{
  sink=await handle.createWritable();
  encoder=new AudioEncoder({error:e=>{failure=e;},output:c=>{
   try{
    if(!c.byteLength||(c.duration!=null&&Math.abs(c.duration-us(A,rate))>2))throw Error('AACの書き出し時間が正しくありません。');
    const data=new Uint8Array(c.byteLength);c.copyTo(data);queue.push(data);
   }catch(e){failure=e;}
  }});
  encoder.configure(cfg);
  const pump=async()=>{
   if(failure)throw failure;
   if(queue.length){
    const list=queue.splice(0),size=list.reduce((s,v)=>s+v.length,0),bytes=new Uint8Array(size);let p=0;
    for(const data of list){packets.push({offset:offset+p,size:data.length,duration:A});bytes.set(data,p);p+=data.length;}
    await sink.write(bytes);offset+=size;
   }
  };
  const add=async(data,count)=>{
   for(let pos=0;pos<count;){
    const n=Math.min(A-used,count-pos);
    if(data)buf.set(data.subarray(pos*channels,(pos+n)*channels),used*channels);
    else buf.fill(0,used*channels,(used+n)*channels);
    pos+=n;used+=n;
    if(used===A){
     aborted(signal);if(failure)throw failure;
     feed(encoder,buf,sent,rate,channels);sent+=A;used=0;
     while(encoder.encodeQueueSize>24){
      aborted(signal);await new Promise(r=>setTimeout(r,10));await pump();
     }
     if(queue.length>=32)await pump();
    }
   }
  };
  await add(null,PAD);
  for(let j=0;j<ranges.length;j++){
   const {inputStart,destStart,frames}=ranges[j];
   for(let i=0;i<frames;i+=rate){
    aborted(signal);
    const len=Math.min(rate,frames-i), lo=(inputStart+i)*4;
    const bytes=await pcmFile.slice(lo,lo+len*4).arrayBuffer(),read=new DataView(bytes), data=new Int16Array(len*channels);
    for(let k=0;k<len;k++){
     const p=i+k;
     const gain=Math.min(1,j>0?p/ramp:1,j+1<ranges.length?(frames-1-p)/ramp:1);
     for(let ch=0;ch<channels;ch++){
      const off=(k*channels+ch)*2;
      data[k*channels+ch]=off+1<bytes.byteLength?Math.round(read.getInt16(off,true)*gain):0;
     }
    }
    await add(data,len);
    onProgress({phase:'audio',done:destStart+i+len,total});
   }
  }
  await add(null,PAD);if(used)await add(null,A-used);
  await encoder.flush();await pump();aborted(signal);
  if(packets.length*A<mediaStart+total)throw Error('AACの書き出しが途中で終わりました。');
  await sink.close();sink=null;
  return {sampleRate:rate,channels,description,packets,file:await handle.getFile(),mediaStart,dispose};
 }catch(e){await sink?.abort().catch(()=>{});await dispose().catch(()=>{});throw e;}
 finally{if(encoder&&encoder.state!=='closed')encoder.close();}
}
