/* AAC-only decode. Reads bounded packet ranges and never decodes HEVC. */
import {getAudioTrack} from './mov.mjs';
const RATE=48000;
function aborted(signal){if(signal?.aborted)throw new DOMException('中止しました','AbortError');}
const upper=(a,x)=>{let l=0,h=a.length;while(l<h){const m=(l+h)>>1;if(a[m].startSeconds<x)l=m+1;else h=m;}return l;};
async function* packetData(file,list,signal){
 for(let i=0;i<list.length;){
  aborted(signal);
  let a=list[i].offset,b=a+list[i].size,j=i+1;
  while(j<list.length&&list[j].offset>=b&&list[j].offset-b<=32*1024&&list[j].offset+list[j].size-a<=1024*1024){
   b=list[j].offset+list[j].size;j++;
  }
  const data=new Uint8Array(await file.slice(a,b).arrayBuffer());
  if(data.byteLength!==b-a)throw Error('音声データが途中で終わっています。');
  for(let k=i;k<j;k++)yield [list[k],data.subarray(list[k].offset-a,list[k].offset-a+list[k].size)];
  i=j;
 }
}
export async function inspectAudio(file,options){
 if (typeof AudioDecoder!=='function') throw Error('音声を開く機能がありません。iPadOS 26以降のSafariで開いてください。');
 const t=await getAudioTrack(file,options);
 const config={codec:t.codec,sampleRate:t.sampleRate,numberOfChannels:t.channels,description:t.description};
 if(!(await AudioDecoder.isConfigSupported(config)).supported)throw Error('この動画の音声形式はSafariで開けません。AAC入りの元のMOVで試してください。');
 if(!(t.channels>=1&&t.channels<=2))throw Error('この検証版の文字起こしは1〜2チャンネルのAACに対応しています。');
 return {...t,config};
}
// Ask WebCodecs for the native representation, not a cross-format conversion.
export function nativeStereo(frame){
 const n=frame.numberOfFrames,c=frame.numberOfChannels,format=frame.format;
 if(!Number.isSafeInteger(n)||n<1||n>131072||c<1||c>2)throw Error('音声サンプルの並びを確認できません。');
 const planar=format?.endsWith('-planar'),type=({f32:Float32Array,s32:Int32Array,s16:Int16Array,u8:Uint8Array})[format?.replace(/-planar$/,'')];
 if(!type)throw Error('このSafariが返した音声サンプル形式には未対応です：'+format);
 const read=i=>{const a=new type(planar?n:n*c);frame.copyTo(a,{planeIndex:i});return a;};
 const raw=read(0),right=planar&&c===2?read(1):raw;
 const a=new Float32Array(n), b=c===1?a:new Float32Array(n);
 const norm=type===Float32Array?x=>x:type===Int32Array?x=>x/2147483648:type===Int16Array?x=>x/32768:x=>(x-128)/128;
 for(let i=0;i<n;i++){
  const v=norm(raw[planar?i:i*c]);
  const w=c===1?v:norm(right[planar?i:i*c+1]);
  if(!Number.isFinite(v)||!Number.isFinite(w))throw Error('読み出した音声データの値が不正です。');
  a[i]=v;b[i]=w;
 }
 return [a,b];
}
export async function decodeWindow(file,track,start,end,{signal}={}){
 aborted(signal);
 const count=Math.max(0,Math.round((end-start)*RATE));
 if(count>RATE*30)throw Error('音声の区間が長すぎます。');
 const out=new Int16Array(count*2);
 const first=Math.max(0,upper(track.packets,start-.10)-1);
 const last=upper(track.packets,end+.035);
 const packetList=track.packets.slice(first,last);
 if(!packetList.length)return out;
 const map=new Map();let failure=null;
 const decoder=new AudioDecoder({
  error(e){failure=e;},
  output(f){
   try{
    const nominal=f.timestamp/1e6+track.startOffsetSeconds;
    const movieTime=map.get(f.timestamp) ?? nominal;
    const j0=Math.round((movieTime-start)*RATE);
    const [a,b]=nativeStereo(f);
    const frames=Math.round(f.numberOfFrames*RATE/f.sampleRate);
    for(let j=Math.max(0,-j0);j<Math.min(frames,count-j0);j++){
     const src=j*f.sampleRate/RATE,i=Math.floor(src),k=Math.min(a.length-1,i+1),p=src-i;
     const v1=a[i]*(1-p)+a[k]*p,v2=b[i]*(1-p)+b[k]*p;
     out[(j0+j)*2]=Math.round(Math.max(-32768,Math.min(32767,v1*32768)));
     out[(j0+j)*2+1]=Math.round(Math.max(-32768,Math.min(32767,v2*32768)));
    }
   }catch(err){failure=err;}finally{f.close();}
  }
 });
 try{
  decoder.configure(track.config);
  for await(const [p,data] of packetData(file,packetList,signal)){
   aborted(signal);if(failure)throw failure;
   const timestamp=Math.round((p.decodeStartSeconds ?? p.startSeconds)*1e6);
   map.set(timestamp,p.startSeconds);
   decoder.decode(new EncodedAudioChunk({type:'key',timestamp,duration:Math.round(p.durationSeconds*1e6),data}));
   if(decoder.decodeQueueSize>8)await new Promise(resolve=>{const done=()=>{clearTimeout(timer);resolve();};const timer=setTimeout(done,25);decoder.addEventListener('dequeue',done,{once:true});});
  }
  await decoder.flush();aborted(signal);if(failure)throw failure;
  return out;
 }finally{if(decoder.state!=='closed')decoder.close();}
}
export function waveform(pcm){
 const rms=[],peaks=[];
 for(let i=0;i<pcm.length;i+=1920){
  let n=0,pk=0;const z=Math.min(pcm.length,i+1920);
  for(let k=i;k<z;k++){const x=pcm[k];n+=x*x;pk=Math.max(pk,Math.abs(x));}
  rms.push(20*Math.log10(Math.max(1,Math.sqrt(n/(z-i)))/32768));peaks.push(pk/32768);
 }
 return {rms,peaks};
}
export async function signal16(pcmFile,start,end,pad=0){
 const x=Math.max(0,Math.round(start*RATE)),y=Math.max(x,Math.round(end*RATE));
 const q=new Int16Array(await pcmFile.slice(x*4,y*4).arrayBuffer());
 const n=Math.floor(q.length/6),silence=Math.round(16000*pad);
 const mono=new Float32Array(n+silence*2);
 for(let i=0;i<n;i++){
  let sum=0;for(let j=0;j<6;j++)sum+=q[6*i+j];
  mono[i+silence]=sum/(6*32768);
 }
 return mono;
}
export function voiceGroups(rms,floor){
 const threshold=Math.max(-72,Math.min(-49,floor+17)),out=[];
 for(let i=0;i<rms.length;i++){
  if(rms[i]<threshold)continue;
  const a=i*.02,b=(i+1)*.02;
  if(out.length && a-out.at(-1).end<.16 && b-out.at(-1).start<12.4){out.at(-1).end=b;out.at(-1).live+=.02;}
  else out.push({start:a,end:b,live:.02,cross:false});
 }
 return out.filter(g=>g.live>=.085);
}

// Same averaging used by the old 48 kHz ASR path, but store only mono samples.
export function mono16(stereo,frames=Math.floor(stereo.length/6)){
 const out=new Int16Array(frames);
 for(let i=0;i<frames;i++){
  let sum=0;for(let j=0;j<6;j++)sum+=stereo[i*6+j]??0;
  out[i]=Math.round(sum/6);
 }
 return out;
}
export async function readMono16(pcm,a,b,pad=0){
 const start=Math.max(0,Math.round(a*16000)),end=Math.max(start,Math.round(b*16000)),padding=Math.round(pad*16000);
 if(end-start+padding*2>30*16000)throw Error('文字起こしの区間が長すぎます。');
 const raw=new Int16Array(await pcm.slice(start*2,end*2).arrayBuffer());
 if(raw.length!==end-start)throw Error('保存された音声が短すぎます。');
 const x=new Float32Array(raw.length+padding*2);
 for(let i=0;i<raw.length;i++)x[i+padding]=raw[i]/32768;
 return x;
}
