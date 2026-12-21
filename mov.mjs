/** Offline QuickTime trim by movie edit lists only.
 * Keeps original media and sample tables byte for byte. Not a redaction.
 */
const MAX_MOOV=48*1024*1024, MAX_FRAMES=2_000_000, MAX_TOP=10_000, COPY_BYTES=4*1024*1024;
const view=b=>new DataView(b.buffer,b.byteOffset,b.byteLength);
const str=(b,o)=>String.fromCharCode(...b.subarray(o,o+4));
const fail=s=>{throw new Error(s)};
const limits=(n,k,what)=>{if (!(Number.isSafeInteger(n)&&n>=k))fail('壊れているか未対応のMOVです：'+what);return n};
const number=b=>{const n=Number(b);if(!Number.isSafeInteger(n))fail('このファイルの時刻や位置が大きすぎます。');return n};
const done=(signal)=>{if(signal?.aborted)throw signal.reason ?? new DOMException('作業を中止しました','AbortError')};
async function load(file,start,end){
  if(start<0||end>file.size||start>end)fail('MOVの範囲が正しくありません。');
  const v=new Uint8Array(await file.slice(start,end).arrayBuffer());
  if(v.length!==end-start)fail('ファイルを途中までしか読み込めませんでした。');
  return v;
}
function head(b,p,end,open=true){
  limits(end-p,8,'箱の見出し');const d=view(b);
  let size=d.getUint32(p),h=8;const type=str(b,p+4);
  if(size===1){limits(end-p,16,'長い箱の見出し');size=number(d.getBigUint64(p+8));h=16;}
  else if(size===0){if(!open)fail('サイズを持たない箱は処理できません。');size=end-p;}
  if(type==='uuid'){h+=16;}
  if(size<h||size>end-p)fail('MOVの箱の大きさが正しくありません：'+type);
  return {p,q:p+h,e:p+size,h,size,type};
}
function boxes(b,p,e){
  const r=[];
  while(p<e){
    if(r.length>=200_000)fail('MOVの箱が多すぎます。');
    const x=head(b,p,e,false);r.push(x);p=x.e;
  }
  return r;
}
function one(list,type,required=true){
  const r=list.filter(v=>v.type===type);
  if(r.length>1||(required&&!r.length))fail('必要なMOV情報が見つからないか、重複しています：'+type);
  return r[0];
}
const from=(b,x)=>b.subarray(x.p,x.e);
const body=(b,x)=>b.subarray(x.q,x.e);
function join(xs){
  const total=xs.reduce((n,x)=>n+x.length,0);
  if(total>MAX_MOOV)fail('編集リストが大きすぎます。');
  const v=new Uint8Array(total);let at=0;for(const x of xs){v.set(x,at);at+=x.length;}return v;
}
function box(type,contents){
  const h=new Uint8Array(8);view(h).setUint32(0,8+contents.length);
  for(let i=0;i<4;i++)h[4+i]=type.charCodeAt(i);
  return join([h,contents]);
}
async function tops(file,signal){
  const result=[];
  for(let p=0;p<file.size;){
    done(signal);if(result.length>=MAX_TOP)fail('MOVの箱が多すぎます。');
    const h=await load(file,p,Math.min(file.size,p+32));
    limits(h.length,8,'最上位の箱');
    const d=view(h);let size=d.getUint32(0),width=8;
    const type=str(h,4),open=size===0;
    if(size===1){limits(h.length,16,'長い箱');size=number(d.getBigUint64(8));width=16;}
    if(type==='uuid')width+=16;
    if(open)size=file.size-p;
    if(size<width||size>file.size-p)fail('MOVの箱の大きさが正しくありません。');
    result.push({type,p,e:p+size,size,h:width,open});p+=size;
  }
  return result;
}
/** Read only the timescale/duration. Track matrix and codec metadata remain raw. */
function clock(b,x){
  const data=body(b,x),d=view(data),v=data[0];
  if(v!==0&&v!==1)fail('未対応の時刻情報です。');
  const p=(v?20:12)+(x.type==='tkhd'?4:0);
  limits(data.length,p+(x.type==='tkhd'?0:4)+(v?8:4),x.type);
  const durationO=p+4;
  limits(data.length,durationO+(v?8:4),x.type);
  const scale=x.type==='tkhd'?undefined:d.getUint32(p);
  if(scale!==undefined&&!scale)fail('MOVの時間単位が正しくありません。');
  const duration=v?number(d.getBigUint64(durationO)):d.getUint32(durationO);
  return {scale,duration,durationO,v};
}
function durationBox(b,x,duration){
  const c=clock(b,x),d=body(b,x).slice(),v=view(d);
  if(c.v)v.setBigUint64(c.durationO,BigInt(duration));
  else if(duration<=0xffffffff)v.setUint32(c.durationO,duration);
  else fail('書き出しの長さがMOVの範囲を超えています。');
  return box(x.type,d);
}
function origEdits(b,edts,defaultDuration){
  if(!edts)return [{duration:defaultDuration,media:0}];
  const el=one(boxes(b,edts.q,edts.e),'elst');
  const data=body(b,el),d=view(data),v=data[0];
  limits(data.length,8,'編集リスト');if(v!==0&&v!==1)fail('未対応の編集リストです。');
  const n=d.getUint32(4),width=v?20:12,els=[];
  if(!n||n>50_000||data.length!==8+n*width)fail('編集リストが正しくありません。');
  for(let i=0,p=8;i<n;i++,p+=width){
    const duration=v?number(d.getBigUint64(p)):d.getUint32(p);
    const media=v?number(d.getBigInt64(p+8)):d.getInt32(p+4);
    const rate=d.getInt32(p+(v?16:8));
    if(rate!==0x10000||media< -1)fail('速度を変更したMOVには対応していません。');
    if(duration)els.push({duration,media});
  }
  return els;
}
function rescale(t,from,to){
  const f=BigInt(from),n=BigInt(t)*BigInt(to);
  return number(n>=0?(n+f/2n)/f:-((-n+f/2n)/f));
}
function scanTrack(b,x,movie){
  const children=boxes(b,x.q,x.e),tk=one(children,'tkhd'),mdia=one(children,'mdia'),ed=one(children,'edts',false);
  const md=boxes(b,mdia.q,mdia.e),h=one(md,'hdlr'),m=one(md,'mdhd'),minf=one(md,'minf');
  limits(h.e-h.q,12,'トラック種類');
  const handler=str(b,h.q+8);
  if(!['vide','soun','meta','tmcd'].includes(handler))fail('未対応のトラックを含みます：'+handler);
  const tc=clock(b,tk),mc=clock(b,m);
  const edits=origEdits(b,ed,tc.duration||movie.duration);
  const mi=boxes(b,minf.q,minf.e),di=one(mi,'dinf'),dr=one(boxes(b,di.q,di.e),'dref');
  const refs=boxes(b,dr.q+8,dr.e);
  if(!refs.length||refs.some(z=>z.e-z.q<4||!(view(b).getUint32(z.q)&1)))fail('外部メディアを参照するMOVには対応していません。');
  const sb=one(mi,'stbl'),tables=boxes(b,sb.q,sb.e),sd=one(tables,'stsd');
  const entries=boxes(b,sd.q+8,sd.e);
  if(!entries.length||entries.some(y=>['encv','enca','drms','drmi'].includes(y.type)))fail('暗号化または未対応のトラックです。');
  return {x,children,tk,ed,edits,handler,mc,tables,codecs:entries.map(x=>x.type)};
}
function table(b,x,what){
  const content=body(b,x),d=view(content);limits(content.length,8,what);
  const n=d.getUint32(4);if(!n||content.length!==8+n*8)fail('フレーム情報が正しくありません。');
  return {n,d,v:content[0]};
}
function videoFrames(b,t,movie){
  const base=table(b,one(t.tables,'stts'),'表示時刻');
  const cx=one(t.tables,'ctts',false),ct=cx&&table(b,cx,'表示順');
  const stsz=one(t.tables,'stsz',false);
  if(!stsz)fail('圧縮サンプルサイズ表には対応していません。');
  const size=body(b,stsz);limits(size.length,12,'フレーム数');
  const frameCount=view(size).getUint32(8);
  if(!frameCount||frameCount>MAX_FRAMES)fail('フレーム数が未対応の範囲です。');
  const duration=movie.duration;
  const stss=one(t.tables,'stss',false);
  let syncTable=null;
  if(stss){
    const {d,n}=singleBoxTable(b,stss,4);syncTable=new Set();let prev=0;
    for(let i=0;i<n;i++){
      const n=d.getUint32(8+4*i);
      if(n<=prev||n>frameCount)fail('キーフレーム表が正しくありません。');
      syncTable.add(n);prev=n;
    }
  }
  const sync=new Set();
  const spans=[];let elapsed=0;
  for(const x of t.edits){
    if(x.media>=0)spans.push({start:elapsed,end:elapsed+x.duration,media:x.media,mediaEnd:x.media+rescale(x.duration,movie.scale,t.mc.scale)});
    elapsed+=x.duration;
  }
  if(!spans.length||spans.length>1000)fail('映像の編集リストが未対応です。');
  const timestamps=new Float64Array(frameCount+2);let len=0,ci=0,offset=0,remain=0,df=0,count=0;
  for(let j=0;j<base.n;j++){
    const k=base.d.getUint32(8+j*8),delta=base.d.getUint32(12+j*8);
    if(!delta||count+k>frameCount)fail('フレームの長さが正しくありません。');
    for(let i=0;i<k;i++){
      if(ct&&remain===0){
        if(ci===ct.n)fail('フレームの表示順が正しくありません。');
        remain=ct.d.getUint32(8+ci*8);
        // Legacy QuickTime HEVC can mark ctts v0 but store signed deltas.
        offset=ct.d.getInt32(12+ci*8);ci++;
        if(!remain)fail('空のフレーム情報です。');
      }
      const pts=df+offset;df+=delta;count++;if(ct)remain--;
      for(const s of spans)
        if(pts>=s.media&&pts<s.mediaEnd){
          const x=s.start+rescale(pts-s.media,t.mc.scale,movie.scale);
          if(x>=0&&x<=duration){
            if(len>=timestamps.length-1)fail('繰り返しの編集リスト付き映像は未対応です。');
            timestamps[len++]=x;if(!syncTable||syncTable.has(count))sync.add(x);
          }
        }
    }
  }
  if(count!==frameCount||ct&&(ci!==ct.n||remain!==0)||!len)fail('入力のフレーム表が一致しません。');
  timestamps[len++]=0;timestamps[len++]=duration;
  const ordered=timestamps.subarray(0,len).sort();let out=1;
  for(let i=1;i<len;i++)if(ordered[i]!==ordered[out-1])ordered[out++]=ordered[i];
  return {frames:ordered.subarray(0,out),frameCount,syncFrames:[...sync].sort((a,b)=>a-b)};
}
async function inspect(file,signal,audioOnly=false){
  if(!file||!Number.isSafeInteger(file.size)||file.size<32)fail('MOVかMP4を選んでください。');
  const top=await tops(file,signal),moov=one(top,'moov'),ftyp=one(top,'ftyp');
  if(!top.some(x=>x.type==='mdat')||top.some(x=>['moof','mfra','sidx','styp'].includes(x.type)))fail('分割されたMOVには対応していません。');
  if(moov.size>MAX_MOOV)fail('MOVの管理情報が大きすぎます。');
  const b=await load(file,moov.p,moov.e);
  // Size-zero moov is not safe to freeze and append.
  if(moov.open)fail('サイズを持たないMOV管理情報には対応していません。');
  const atoms=boxes(b,moov.h,b.length);
  if(atoms.some(x=>x.type==='mvex'||x.type==='cmov'))fail('分割または圧縮されたMOVには対応していません。');
  const mvhd=one(atoms,'mvhd'),movie=clock(b,mvhd);
  if(!movie.duration)fail('長さのない動画です。');
  const tracks=atoms.filter(x=>x.type==='trak').map(x=>scanTrack(b,x,movie));
  const vids=tracks.filter(t=>t.handler==='vide');if(vids.length!==1)fail('映像トラックが1本の動画を選んでください。');
  if(tracks.filter(t=>t.handler==='soun').length>1)fail('音声トラックが複数ある動画には対応していません。');
  if(audioOnly)return {top,b,movie,tracks};
  const {frames,frameCount,syncFrames}=videoFrames(b,vids[0],movie);
  const brand=str(await load(file,ftyp.p+ftyp.h,ftyp.p+ftyp.h+4),0);
  return {top,moov,b,atoms,mvhd,movie,tracks,frames,frameCount,syncFrames,brand};
}
function describe(x){
  const seconds=x.movie.duration/x.movie.scale;
  return {durationSeconds:seconds,frameCount:x.frameCount,syncSampleCount:x.syncFrames.length,fps:x.frameCount/seconds,
    movieTimescale:x.movie.scale,majorBrand:x.brand,tracks:x.tracks.map(t=>({type:t.handler,codecs:t.codecs,timescale:t.mc.scale})),
    flags:{packetCopy:true,editListOnly:true,sourceMediaRetained:true}};
}
export async function inspectMov(file,{signal}={}){return describe(await inspect(file,signal));}
function snap(frames,value){
  let lo=0,hi=frames.length-1;
  while(lo<hi){const m=(lo+hi)>>1;if(frames[m]<value)lo=m+1;else hi=m;}
  if(lo&&Math.abs(frames[lo-1]-value)<=Math.abs(frames[lo]-value))lo--;
  return frames[lo];
}
function normalized(keep,x,editMode){
  if(!Array.isArray(keep)||!keep.length||keep.length>20_000)fail('残す範囲がありません。');
  if(editMode!=='exact'&&editMode!=='sync')fail('未対応の編集モードです。');
  const result=[];
  const sync=x.syncFrames;
  if(editMode==='sync'&&!sync.length)fail('キーフレーム表がありません。');
  const ends=editMode==='sync'&&sync.at(-1)!==x.movie.duration?[...sync,x.movie.duration]:sync;
  for(const r of keep){
    if(!Array.isArray(r)||r.length!==2||!r.every(Number.isFinite)||r[0]<-0.000001||r[1]<=r[0]||
      r[1]>x.movie.duration/x.movie.scale+.001)fail('残す範囲が正しくありません。');
    const p=snap(editMode==='sync'?sync:x.frames,r[0]*x.movie.scale),
      e=snap(editMode==='sync'?ends:x.frames,r[1]*x.movie.scale);
    if(p>=e)fail('残す範囲が1コマより短すぎます。');
    const before=result[result.length-1];
    if(before&&before[1]>p)fail('残す範囲が重複しています。');
    if(before&&before[1]===p)before[1]=e;
    else result.push([p,e]);
  }
  return result;
}
/** Intersect new retained intervals with existing track edits (e.g. AAC priming). */
function trackEdits(t,keep,movie){
  const spans=[];let at=0;
  for(const r of t.edits){spans.push({p:at,e:at+r.duration,media:r.media});at+=r.duration;}
  const out=[];
  const add=(duration,media)=>{
    if(duration<=0)return;
    if(media===-1&&out.length&&out[out.length-1].media===-1)out[out.length-1].duration+=duration;
    else out.push({duration,media});
  };
  for(const [p,e] of keep){
    let cur=p;
    for(const s of spans){
      if(s.e<=cur||s.p>=e)continue;
      const lo=Math.max(cur,s.p),hi=Math.min(e,s.e);
      add(lo-cur,-1);
      add(hi-lo,s.media===-1?-1:s.media+rescale(lo-s.p,movie.scale,t.mc.scale));cur=hi;
    }
    add(e-cur,-1);
  }
  return out;
}
function makeEdts(edits,previous){
  const large=edits.some(e=>e.duration>0xffffffff||e.media>0x7fffffff);
  const width=large?20:12;
  const d=new Uint8Array(8+edits.length*width),v=view(d);d[0]=large?1:0;v.setUint32(4,edits.length);
  for(let i=0,p=8;i<edits.length;i++,p+=width){
    const e=edits[i];
    if(large){v.setBigUint64(p,BigInt(e.duration));v.setBigInt64(p+8,BigInt(e.media));v.setUint32(p+16,0x10000);}
    else {v.setUint32(p,e.duration);v.setInt32(p+4,e.media);v.setUint32(p+8,0x10000);}
  }
  const elst=box('elst',d);
  return box('edts',join([elst,...previous]));
}
function replacement(x,keep,duration){
  const {b}=x;
  const tr=new Map();
  for(const t of x.tracks){
    const previous=t.ed?boxes(b,t.ed.q,t.ed.e).filter(a=>a.type!=='elst').map(a=>from(b,a)):[];
    const keepEdit=makeEdts(trackEdits(t,keep,x.movie),previous);
    let exists=false;const xs=[];
    for(const n of t.children){
      if(n.type==='tkhd'){xs.push(durationBox(b,n,duration));if(!t.ed){xs.push(keepEdit);exists=true;}}
      else if(n.type==='edts'){xs.push(keepEdit);exists=true;}
      else xs.push(from(b,n));
    }
    if(!exists)fail('トラックの編集リストを作れませんでした。');
    tr.set(t.x.p,box('trak',join(xs)));
  }
  return box('moov',join(x.atoms.map(a=>a.type==='mvhd'?durationBox(b,a,duration):tr.get(a.p)||from(b,a))));
}
async function writeChunks(file,start,end,writable,progress,signal){
  for(let at=start;at<end;at+=COPY_BYTES){
    done(signal);const buf=await load(file,at,Math.min(at+COPY_BYTES,end));await writable.write(buf);progress(buf.length);
  }
}
/** Output must be a different file. Bytes marked "removed" remain in the MOV.
 * To physically destroy them, do not use this function. */
export async function trimMov(file,keepSeconds,writable,{signal,onProgress=()=>{},editMode='exact'}={}){
  const x=await inspect(file,signal),ticks=normalized(keepSeconds,x,editMode);
  const duration=ticks.reduce((n,r)=>n+r[1]-r[0],0);
  const patched=replacement(x,ticks,duration);
  const terminal=x.moov.e===file.size;
  // If the original moov was at the end, keeping the prefix preserves all
  // chunk offsets. Otherwise replace the old moov by equally sized free.
  const total=file.size+(terminal?-x.moov.size:0)+patched.length;
  let written=0;
  const report=(n)=>{written+=n;onProgress(written/total,{written,total});};
  try{
    await writeChunks(file,0,x.moov.p,writable,report,signal);
    if(!terminal){
      const free=new Uint8Array(x.moov.size);view(free).setUint32(0,free.length);
      free.set([102,114,101,101],4);
      for(let p=0;p<free.length;p+=COPY_BYTES){done(signal);const q=free.subarray(p,p+COPY_BYTES);await writable.write(q);report(q.length);}
      const last=x.top[x.top.length-1];
      if(last.open){
        if(last.type!=='mdat'||last.size>0xffffffff)fail('末尾のメディア箱は書き出せません。');
        await writeChunks(file,x.moov.e,last.p,writable,report,signal);
        const h=await load(file,last.p,last.p+8);view(h).setUint32(0,last.size);
        await writable.write(h);report(h.length);
        await writeChunks(file,last.p+8,last.e,writable,report,signal);
      }else await writeChunks(file,x.moov.e,file.size,writable,report,signal);
    }
    done(signal);await writable.write(patched);report(patched.length);await writable.close();
  }catch(error){if(writable.abort)try{await writable.abort();}catch(_){}throw error;}
  return {...describe(x),editMode,outputBytes:total,outputDurationSeconds:duration/x.movie.scale,
    keepRanges:ticks.map(r=>r.map(t=>t/x.movie.scale))};
}

function descriptors(b,p,e){
  const entries=[];
  while(p<e){
    const tag=b[p++];let n=0,next=false;
    for(let i=0;i<4;i++){
      if(p>=e)fail('AACの説明が途中で切れています。');
      const q=b[p++];n=n*128+(q&127);next=!!(q&128);if(!next)break;
    }
    if(next||p+n>e)fail('AACの説明が正しくありません。');
    entries.push({tag,p,e:p+n});p+=n;
  }
  return entries;
}
export function aacDescription(b,entry){
  const d=view(b);
  if(entry.e-entry.q<28)fail('AACの説明が見つかりません。');
  const v=d.getUint16(entry.q+8);
  if(v!==0&&v!==1)fail('未対応のAAC形式です。');
  const channels=d.getUint16(entry.q+16),sampleRate=d.getUint32(entry.q+24)/65536;
  if(!Number.isInteger(sampleRate)||sampleRate<8000||sampleRate>96000||channels<1||channels>2)fail('未対応のAACサンプルレートです。');
  const subs=boxes(b,entry.q+(v===1?44:28),entry.e);
  const wave=one(subs,'wave',false);
  const esds=one(subs,'esds',false)||(wave&&one(boxes(b,wave.q,wave.e),'esds',false));
  if(!esds||esds.e-esds.q<8)fail('AACの初期化情報が見つかりません。');
  const es=descriptors(b,esds.q+4,esds.e).find(x=>x.tag===3);
  if(!es||es.e-es.p<3)fail('AACの説明が正しくありません。');
  const flags=b[es.p+2];let p=es.p+3;
  if(flags&128)p+=2;
  if(flags&64)p+=1+b[p];
  if(flags&32)p+=2;
  const config=descriptors(b,p,es.e).find(x=>x.tag===4);
  if(!config||config.e-config.p<13||b[config.p]!==0x40)fail('AAC-LC以外の音声は未対応です。');
  const info=descriptors(b,config.p+13,config.e).find(x=>x.tag===5);
  if(!info||info.e-info.p<2||b[info.p]>>3!==2)fail('AAC-LC以外の音声は未対応です。');
  return {description:b.slice(info.p,info.e),channels,sampleRate};
}
function singleBoxTable(b,x,width){
  const data=body(b,x),d=view(data);limits(data.length,8,x.type);
  const n=d.getUint32(4);
  if(!n||data.length!==8+width*n)fail('表のサイズが正しくありません：'+x.type);
  return {d,n};
}
/** Access only AAC-LC packets; consumers read packet slices, not whole audio.
 * startSeconds is on the original movie timeline (can be negative for priming).
 * decodeStartSeconds is the track's monotonic decode clock.
 */
export async function getAudioTrack(file,{signal}={}){
  const x=await inspect(file,signal,true),t=x.tracks.find(k=>k.handler==='soun');
  if(!t)fail('音声トラックがありません。');
  const sd=one(t.tables,'stsd'),entries=boxes(x.b,sd.q+8,sd.e);
  if(entries.length!==1||entries[0].type!=='mp4a')fail('AAC-LC以外の音声は未対応です。');
  const config=aacDescription(x.b,entries[0]);
  const ss=one(t.tables,'stsz'),sz=view(body(x.b,ss));
  limits(sz.byteLength,12,'音声サンプル数');
  const uniform=sz.getUint32(4),n=sz.getUint32(8);
  if(n<1||n>MAX_FRAMES||(!uniform&&sz.byteLength!==12+4*n))fail('音声サンプル数が未対応の範囲です。');
  const chunk64=one(t.tables,'co64',false);
  const chunks=singleBoxTable(x.b,chunk64??one(t.tables,'stco'),chunk64?8:4);
  const layout=singleBoxTable(x.b,one(t.tables,'stsc'),12),timing=table(x.b,one(t.tables,'stts'),'音声時刻');
  const media=t.edits.filter(q=>q.media>=0);
  if(media.length!==1)fail('複数の編集を含む音声の聞き取りは未対応です。');
  const mediaIndex=t.edits.indexOf(media[0]);
  const shift=t.edits.slice(0,mediaIndex).reduce((z,e)=>z+e.duration,0)/x.movie.scale-media[0].media/t.mc.scale;
  const mdats=x.top.filter(z=>z.type==='mdat'),packets=[];
  let sample=0,ci=0,ti=0,remain=0,delta=0,clockTick=0;
  if(layout.d.getUint32(8)!==1)fail('最初の音声チャンクが正しくありません。');
  for(let k=1;k<=chunks.n;k++){
    done(signal);
    while(ci+1<layout.n&&layout.d.getUint32(8+(ci+1)*12)<=k)ci++;
    const perChunk=layout.d.getUint32(12+ci*12);
    if(!perChunk||layout.d.getUint32(16+ci*12)!==1)fail('音声チャンクの形式が正しくありません。');
    let at=chunk64?number(chunks.d.getBigUint64(8+(k-1)*8)):chunks.d.getUint32(8+(k-1)*4);
    const mdat=mdats.find(x=>x.p+x.h<=at&&at<x.e);
    if(!mdat)fail('音声チャンクがメディア範囲の外にあります。');
    for(let j=0;j<perChunk;j++){
      if(sample>=n)fail('音声チャンクのサンプル数が正しくありません。');
      const size=uniform||sz.getUint32(12+sample*4);
      if(!size||size>4*1024*1024||at+size>mdat.e)fail('音声サンプルの範囲が正しくありません。');
      if(!remain){
        if(ti>=timing.n)fail('音声サンプルの時刻が不足しています。');
        remain=timing.d.getUint32(8+ti*8);delta=timing.d.getUint32(12+ti*8);ti++;
        if(!remain||!delta)fail('音声の時刻が正しくありません。');
      }
      const decodeStartSeconds=clockTick/t.mc.scale;
      packets.push({offset:at,size,startSeconds:decodeStartSeconds+shift,decodeStartSeconds,durationSeconds:delta/t.mc.scale});
      at+=size;sample++;clockTick+=delta;remain--;
    }
  }
  if(sample!==n||remain||ti!==timing.n||ci!==layout.n-1)fail('音声のサンプル表が一致しません。');
  return {...config,codec:'mp4a.40.2',packets,startOffsetSeconds:shift,durationSeconds:x.movie.duration/x.movie.scale};
}
