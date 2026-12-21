/** Offline dependency-aware HEVC/H.264 + AAC packet-copy QuickTime remux. */
import {aacDescription} from "./mov.mjs";
const MAX_MOOV=48*1024*1024, MAX_FRAMES=2_000_000, MAX_TOP=10_000;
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
  // Ancillary tracks won't be written. Do not interpret their codec, edits,
  // data refs or sample tables as if they were A/V tracks.
  if(!['vide','soun'].includes(handler))return {handler};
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
async function inspect(file,signal,parseVideo=true){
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
  const {frames,frameCount,syncFrames}=parseVideo?videoFrames(b,vids[0],movie):{};
  const brand=str(await load(file,ftyp.p+ftyp.h,ftyp.p+ftyp.h+4),0);
  return {top,moov,b,atoms,mvhd,movie,tracks,frames,frameCount,syncFrames,brand};
}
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
function singleBoxTable(b,x,width){
  const data=body(b,x),d=view(data);limits(data.length,8,x.type);
  const n=d.getUint32(4);
  if(!n||data.length!==8+width*n)fail('表のサイズが正しくありません：'+x.type);
  return {d,n};
}
function exactOne(t) {
  if(t.codecs.length!==1)fail('複数の映像形式を含むトラックには対応していません。');
}
function packetsFor(x,t){
  const {b}=x,ts=t.tables;
  const label=t.handler==='soun'?'音声':'映像';
  const sz=view(body(b,one(ts,'stsz')));limits(sz.byteLength,12,label+'サンプル数');
  const count=sz.getUint32(8),fixed=sz.getUint32(4);
  if(!count||count>MAX_FRAMES||(!fixed&&sz.byteLength!==12+count*4))fail(label+'サンプルサイズ表が不正です。');
  const c64=one(ts,'co64',false), chunks=singleBoxTable(b,c64??one(ts,'stco'),c64?8:4);
  const sc=singleBoxTable(b,one(ts,'stsc'),12),st=table(b,one(ts,'stts'),'復号時刻');
  const ctbox=one(ts,'ctts',false),ct=ctbox?table(b,ctbox,'表示時刻'):null;
  const tim=[],comp=[];
  for(const [src,out,sg] of [[st,tim,false],[ct,comp,true]]){
    if(!src)continue;
    for(let j=0;j<src.n;j++){
      const k=src.d.getUint32(8+8*j),v=sg?src.d.getInt32(12+8*j):src.d.getUint32(12+8*j);
      if(!k||(!sg&&!v)||out.length+k>count)fail(label+'の時刻表が不正です。');
      for(let i=0;i<k;i++)out.push(v);
    }
    if(out.length!==count)fail(label+'の時刻表が不正です。');
  }
  const sy=one(ts,'stss',false),sync=new Set();
  if(sy){const {d,n}=singleBoxTable(b,sy,4); for(let i=0;i<n;i++)sync.add(d.getUint32(8+i*4)-1);}
  const sdtp=one(ts,'sdtp',false), dep=sdtp?body(b,sdtp):null;
  if(dep&&dep.length!==4+count)fail(label+'の依存情報が不正です。');
  if(sc.d.getUint32(8)!==1)fail(label+'のチャンク表が不正です。');
  const packets=[],mdat=x.top.filter(z=>z.type==='mdat');
  let j=0,dts=0;
  for(let k=1;k<=chunks.n;k++){
    while(j+1<sc.n&&sc.d.getUint32(8+(j+1)*12)<=k)j++;
    const q=8+j*12,n=sc.d.getUint32(q+4);
    if(!n||sc.d.getUint32(q+8)!==1||packets.length+n>count)fail(label+'のチャンク表が不正です。');
    let offset=c64?number(chunks.d.getBigUint64(8+(k-1)*8)):chunks.d.getUint32(8+(k-1)*4);
    const span=mdat.find(z=>offset>=z.p+z.h&&offset<z.e);
    if(!span)fail(label+'サンプルが動画の外にあります。');
    for(let a=0;a<n;a++){
      const i=packets.length,size=fixed||sz.getUint32(12+4*i),duration=tim[i];
      if(!size||offset+size>span.e)fail(label+'サンプルが動画の外にあります。');
      packets.push({i,offset,size,duration,dts,pts:dts+(comp[i]??0),sync:!sy||sync.has(i),dep:dep?.[4+i]??0});
      offset+=size;dts+=duration;
    }
  }
  if(packets.length!==count||j!==sc.n-1)fail(label+'のサンプル数が一致しません。');
  return packets;
}
function nalSpec(x,t){
  const {b}=x,sd=one(t.tables,'stsd'),e=one(boxes(b,sd.q+8,sd.e),t.codecs[0]);
  const c=t.codecs[0],h=['hev1','hvc1','dvh1','dvhe'].includes(c);
  if(!h&&!['avc1','avc3'].includes(c))fail('HEVC / H.264 の映像を選んでください。');
  let cfg; for(let p=e.q+78;p+8<=e.e;){const z=head(b,p,e.e); if(z.type===(h?'hvcC':'avcC')){cfg=z;break;}p=z.e;} if(!cfg)fail('映像形式が不明です。');
  if(cfg.e-cfg.q<(h?23:7))fail('映像の設定データが不正です。');
  return {hevc:h,n:1+(b[cfg.q+(h?21:4)]&3)};
}
async function nalType(file,p,spec){
  const {n,hevc}=spec;
  let ix=0;
  while(ix+n+(hevc?2:1)<=p.size){
    const b=await load(file,p.offset+ix,p.offset+ix+n+(hevc?2:1));
    let size=0;for(let i=0;i<n;i++)size=size*256+b[i];
    if(size<(hevc?2:1)||ix+n+size>p.size)fail('映像のフレームが正しくありません。');
    const type=hevc?(b[n]>>1)&63:b[n]&31;
    if(hevc?type<=31:type>=1&&type<=5)return type;
    ix+=size+n;
  }
  fail('映像フレームの種類を確認できません。');
}
function lower(sorted,v){
  let a=0,b=sorted.length;
  while(a<b){const m=(a+b)>>1;if(sorted[m].pts<v)a=m+1;else b=m;}
  return a;
}
async function plan(file,keepSeconds,signal,index=null){
  const x=index??await inspect(file,signal),t=x.tracks.find(z=>z.handler==='vide');
  exactOne(t);
  if(t.edits.length!==1||t.edits[0].media<0)fail('元動画に複数の編集や空白がある場合は書き出せません。');
  const rs=normalized(keepSeconds,x,'exact'),packets=packetsFor(x,t),pts=[...packets].sort((a,b)=>a.pts-b.pts),spec=nalSpec(x,t);
  const specType=new Map(),type=async i=>{
    if(!specType.has(i)){done(signal);specType.set(i,await nalType(file,packets[i],spec));}
    return specType.get(i);
  };
  const sync=packets.filter(p=>p.sync);
  // Keep pts of frame boundaries exact in media ticks, even when source movie's clock is coarser.
  const frameEdge=(m,isEnd)=>{
    const guess=t.edits[0].media+rescale(m,x.movie.scale,t.mc.scale);
    if(m===x.movie.duration&&isEnd)return guess;
    const i=lower(pts,guess);
    const opts=[pts[i],pts[i-1]].filter(p=>p&&p.pts>=t.edits[0].media);
    opts.sort((a,b)=>Math.abs(a.pts-guess)-Math.abs(b.pts-guess));
    return opts[0]?.pts??guess;
  };
  const segments=[];
  for(const [m0,m1] of rs){
    const p0=frameEdge(m0,false),p1=frameEdge(m1,true);
    const first=lower(pts,p0),end=lower(pts,p1);
    if(end<=first)fail('残す範囲に映像がありません。');
    let firstDecode=Infinity,lastDecode=-1;
    for(let i=first;i<end;i++){firstDecode=Math.min(firstDecode,pts[i].i);lastDecode=Math.max(lastDecode,pts[i].i);}
    let a=0,b=sync.length;
    while(a<b){const i=(a+b)>>1;if(sync[i].i<=firstDecode)a=i+1;else b=i;}
    let cut=null;
    for(let sk=a-1;sk>=0;sk--){
      const key=sync[sk], nt=await type(key.i);
      if(spec.hevc?nt<16||nt>21:nt!==5)continue;
      const drop=new Set();
      // At a CRA/BLA random-access point, RASL frames may refer to discarded
      // pictures from before the access point. Exclude them, unless visible:
      // in that case resume from the preceding independently decodable point.
      if(spec.hevc&&[16,17,18,21].includes(nt)){
        for(let i=key.i+1;i<=lastDecode&&i<(sync[sk+1]?.i??Infinity);i++){
          if(packets[i].pts>=key.pts)continue;
          const n=await type(i);
          if(n===8||n===9)drop.add(i);
        }
        if([...drop].some(i=>packets[i].pts>=p0&&packets[i].pts<p1))continue;
      }
      cut={key,drop};break;
    }
    if(!cut)fail('この切れ目で必要な映像を安全に取り出せません。');
    const refs=[];
    for(let i=cut.key.i;i<=lastDecode;i++)if(!cut.drop.has(i))refs.push(packets[i]);
    const hasPost=refs.some(f=>f.pts>=p1);
    let earlierEnd=null,laterEnd=null;
    if(hasPost){
      // A neighboring endpoint is safe if all decode-order samples needed
      // before the endpoint also display before it. Never adjust automatically.
      const ahead=Math.min(32,pts.length-end);
      let maxDecode=-1,scan=cut.key.i,maxDependencyPTS=-Infinity;
      for(let k=first;k<end+ahead;k++){
        maxDecode=Math.max(maxDecode,pts[k].i);
        while(scan<=maxDecode){
          if(!cut.drop.has(scan))maxDependencyPTS=Math.max(maxDependencyPTS,packets[scan].pts);
          scan++;
        }
        const edge=pts[k+1]?.pts;
        if(edge!==undefined&&maxDependencyPTS<edge){
          if(edge<p1)earlierEnd=edge;
          else if(edge>p1){laterEnd=edge;break;}
        }
      }
    }
    segments.push({p0,p1,refs,earlierEnd,laterEnd});
  }
  const ranges=segments.map(s=>[(s.p0-t.edits[0].media)/t.mc.scale,(s.p1-t.edits[0].media)/t.mc.scale]);
  let prerollSamples=0,postrollSamples=0,videoBytes=0;
  const residual=[];
  for(let i=0;i<segments.length;i++){
    const {p0,p1,refs,earlierEnd,laterEnd}=segments[i];
    let before=0,after=0,beforeMin=p0,afterMax=p1;
    for(const f of refs){
      videoBytes+=f.size;
      if(f.pts<p0){before++;beforeMin=Math.min(beforeMin,f.pts);}
      if(f.pts>=p1){after++;afterMax=Math.max(afterMax,f.pts+f.duration);}
    }
    prerollSamples+=before;postrollSamples+=after;
    residual.push({interval:i,prerollSamples:before,postrollSamples:after,
      prerollSeconds:(p0-beforeMin)/t.mc.scale,postrollSeconds:(afterMax-p1)/t.mc.scale,
      safeEarlierEnd:earlierEnd===null?null:(earlierEnd-t.edits[0].media)/t.mc.scale,
      safeLaterEnd:laterEnd===null||laterEnd>(segments[i+1]?.p0??Infinity)?null:(laterEnd-t.edits[0].media)/t.mc.scale,
      safeFollowingEnd:laterEnd===null?null:(laterEnd-t.edits[0].media)/t.mc.scale});
  }
  return {x,t,segments,ranges,packetCount:packets.length,prerollSamples,postrollSamples,videoBytes,residual};
}
export async function exportFrameGrid(file,{signal}={}){
  const x=await inspect(file,signal);
  return Float64Array.from(x.frames,v=>v/x.movie.scale);
}
export async function inspectRemuxPlan(file,keepSeconds,{signal}={}){
  const p=await plan(file,keepSeconds,signal);
  const audio=audioPlan(p,signal);
  return {sourceHasAudio:!!audio,audioBytes:audio?.bytes??0,keepSeconds:p.ranges,durationSeconds:p.ranges.reduce((s,[a,b])=>s+b-a,0),sourceVideoSamples:p.packetCount,outputVideoSamples:p.segments.reduce((s,x)=>s+x.refs.length,0),prerollSamples:p.prerollSamples,postrollSamples:p.postrollSamples,videoBytes:p.videoBytes,residual:p.residual};
}

function tableOut(type,width,rows,fn,version=0){
  const b=new Uint8Array(8+width*rows.length),d=view(b);b[0]=version;d.setUint32(4,rows.length);
  rows.forEach((v,i)=>fn(d,8+width*i,v));return box(type,b);
}
function rle(values){
  const rows=[];
  for(const n of values){
    if(n===rows.at(-1)?.[1])rows.at(-1)[0]++;
    else rows.push([1,n]);
  }
  return rows;
}
const two=(d,p,[a,b])=>{d.setUint32(p,a);d.setUint32(p+4,b);};
function patchedTrack(x,t,stbl,mediaLength,movieLength,edits,mediaScale){
  const {b}=x,mdia=one(t.children,'mdia'),md=boxes(b,mdia.q,mdia.e),mh=one(md,'mdhd'),mf=one(md,'minf');
  let ml=durationBox(b,mh,mediaLength);
  if(mediaScale!==t.mc.scale)view(ml).setUint32(8+(t.mc.v?20:12),mediaScale);
  const media=box('mdia',join(md.map(z=>z.type==='mdhd'?ml:z.type==='minf'
    ?box('minf',join(boxes(b,mf.q,mf.e).map(k=>k.type==='stbl'?stbl:from(b,k))))
    :from(b,z))));
  const tk=durationBox(b,t.tk,movieLength);
  if(t.handler==='soun'){
    const h=head(tk,0,tk.length),d=view(tk);
    const v=tk[h.q],volumeAt=h.q+(v===1?48:36);
    limits(tk.length,volumeAt+2,'音声トラックの音量');
    tk[h.q+3] |= 3; // enabled + in movie (retain original remaining flags).
    d.setUint16(volumeAt,0x0100);
  }
  // Track references and user data can describe removed camera tracks or
  // original capture ranges. Do not copy them into the shortened timeline.
  return box('trak',join([tk,...(edits?[makeEdts(edits,[])]:[]),media]));
}
function aacPackets(x,t){
  const stsd=one(t.tables,'stsd'),entries=boxes(x.b,stsd.q+8,stsd.e);
  if(entries.length!==1||entries[0].type!=='mp4a'||one(t.tables,'ctts',false))
    fail('この書き出しは、元のAAC-LC音声をコピーできるMOV・MP4に対応しています。無音のまま書き出すことはしません。');
  const media=one(t.children,'mdia'),mi=one(boxes(x.b,media.q,media.e),'minf');
  const smhd=one(boxes(x.b,mi.q,mi.e),'smhd');
  limits(smhd.e-smhd.q,8,'音声メディア情報');
  const fmt=aacDescription(x.b,entries[0]);
  const packets=packetsFor(x,t);
  const length=packets.at(-1).dts+packets.at(-1).duration;
  return {stsd:from(x.b,stsd),packets,length,...fmt};
}
// Translate video frame-aligned keep intervals into the source audio timeline.
// Copy every intersecting AAC packet, retaining both partial edge packets;
// the audio edit list trims them without rounding each splice to 1024 frames.
function planAudio(x,at,keepTicks,scale,signal){
  const source=aacPackets(x,at),as=at.mc.scale;
  let elapsed=0,sum=0,bytes=0;
  const spans=at.edits.map(e=>{
    const start=rescale(elapsed,x.movie.scale,scale);
    elapsed+=e.duration;
    return {start,end:rescale(elapsed,x.movie.scale,scale),media:e.media};
  });
  const edits=[],packets=[];
  const gap=duration=>{
    if(duration<=0)return;
    const last=edits.at(-1);
    if(last?.media===-1)last.duration+=duration;
    else edits.push({duration,media:-1});
  };
  let n=0;
  for(const [a,b] of keepTicks){
    done(signal);
    while(n<spans.length&&spans[n].end<=a)n++;
    let pos=a;
    for(let j=n;j<spans.length&&spans[j].start<b;j++){
      const span=spans[j],l=Math.max(pos,span.start),h=Math.min(b,span.end);
      if(l>=h)continue;
      gap(l-pos);pos=h;
      if(span.media<0){gap(h-l);continue;}
      const lMedia=span.media+rescale(l-span.start,scale,as);
      const wantedEnd=span.media+rescale(h-span.start,scale,as);
      const hMedia=Math.min(source.length,wantedEnd);
      if(lMedia>=hMedia){gap(h-l);continue;}
      const ix=lower(source.packets,lMedia),prev=source.packets[ix-1];
      const first=prev&&prev.dts+prev.duration>lMedia?ix-1:ix;
      const end=lower(source.packets,hMedia);
      if(end<=first)fail('残す範囲のAACパケットが見つかりません。');
      const duration=wantedEnd===hMedia?h-l:Math.min(h-l,rescale(hMedia-lMedia,as,scale));
      if(!duration){gap(h-l);continue;}
      edits.push({duration,media:sum+lMedia-source.packets[first].dts});
      for(let i=first;i<end;i++){
        const p=source.packets[i];
        if(packets.length>=MAX_FRAMES)fail('書き出しの音声サンプルが多すぎます。');
        packets.push(p);sum+=p.duration;bytes+=p.size;
      }
      gap(h-l-duration);
    }
    gap(b-pos);
  }
  if(!packets.length)fail('残す範囲に元の音声パケットがありません。無音のまま書き出すことはしません。');
  return {...source,packets,edits,bytes,length:sum,scale:as};
}
function audioPlan(p,signal){
  const at=p.x.tracks.find(q=>q.handler==='soun');
  if(!at)return null;
  const media=p.t.edits[0].media;
  return {at,...planAudio(p.x,at,p.segments.map(({p0,p1})=>[p0-media,p1-media]),p.t.mc.scale,signal)};
}
/** Re-open the actual finished file and validate the audio track and offsets. */
export async function inspectExportAudio(file,{signal}={}){
  const x=await inspect(file,signal,false);
  const at=x.tracks.find(t=>t.handler==='soun');
  const structure={layout:x.top.map(y=>y.type).join(' / '),videoEdits:x.tracks.find(t=>t.handler==='vide')?.edits.length};
  if(!at)return {...structure,hasAudio:false,durationSeconds:0,samples:0};
  const a=aacPackets(x,at),tk=body(x.b,at.tk),d=view(tk);
  if((tk[3]&3)!==3||d.getUint16(tk[0]===1?48:36)!==0x0100||a.length!==at.mc.duration)
    fail('書き出した音声トラックの設定が正しくありません。');
  let visible=0;
  for(const e of at.edits){
    visible+=e.duration;
    if(e.media>=0&&e.media+rescale(e.duration,x.movie.scale,at.mc.scale)>a.length+1)
      fail('書き出した音声の編集時刻が正しくありません。');
  }
  if(visible!==x.movie.duration||visible!==clock(x.b,at.tk).duration)
    fail('書き出した音声と映像の長さが一致しません。');
  return {...structure,hasAudio:true,durationSeconds:visible/x.movie.scale,encodedSeconds:a.length/at.mc.scale,
    samples:a.packets.length,channels:a.channels,sampleRate:a.sampleRate,mediaTimescale:at.mc.scale,edits:at.edits.length};
}
function rebuildTable(stsd,packets,isVideo,mediaOffset=0,wideOffsets=false,signed=false){
  const chunks=[],sz=new Uint8Array(12+4*packets.length),d=view(sz);d.setUint32(8,packets.length);
  packets.forEach((p,i)=>{
    d.setUint32(12+4*i,p.size);const old=chunks.at(-1);
    if(old&&old.count<64&&p.out===old.end){old.count++;old.end+=p.size;}
    else chunks.push({offset:p.out,count:1,end:p.out+p.size});
  });
  const stsc=[];chunks.forEach((c,i)=>{if(c.count!==chunks[i-1]?.count)stsc.push([i+1,c.count]);});
  return box('stbl',join([stsd,tableOut('stts',8,rle(packets.map(p=>p.duration)),two),
    ...(isVideo?[tableOut('ctts',8,rle(packets.map(p=>p.comp)),two,signed?1:0),
      ...(signed?[compositionShift(packets)]:[]),
      tableOut('stss',4,packets.flatMap((p,i)=>p.sync?[i+1]:[]),(d,o,n)=>d.setUint32(o,n)),
      box('sdtp',join([new Uint8Array(4),Uint8Array.from(packets,p=>p.dep|| (p.sync?32:16))]))]:[]),
    tableOut('stsc',12,stsc,(d,o,[a,b])=>{two(d,o,[a,b]);d.setUint32(o+8,1);}),box('stsz',sz),
    wideOffsets?tableOut('co64',8,chunks,(d,o,p)=>d.setBigUint64(o,BigInt(p.offset)+BigInt(mediaOffset)))
      :tableOut('stco',4,chunks,(d,o,p)=>{const offset=p.offset+mediaOffset;if(offset>0xffffffff)fail('チャンク位置が32ビットの範囲を超えています。');d.setUint32(o,offset);})]));
}
// For an unedited timeline, keep B-frame display order without pasting a
// positive composition bias (which would add a black lead-in without elst).
function compositionShift(packets){
  let min=0,max=0,start=Infinity,end=-Infinity,dts=0;
  for(const p of packets){
    min=Math.min(min,p.comp);max=Math.max(max,p.comp);
    start=Math.min(start,dts+p.comp);end=Math.max(end,dts+p.comp+p.duration);dts+=p.duration;
  }
  const b=new Uint8Array(24),d=view(b);
  [-min,min,max,start,end].forEach((v,i)=>d.setInt32(4+4*i,v));
  return box('cslg',b);
}
function sampleDescription(x,t,withoutDV){
  const stsd=one(t.tables,'stsd');
  if(!withoutDV)return from(x.b,stsd);
  const [e]=boxes(x.b,stsd.q+8,stsd.e);
  if(!['hvc1','hev1','dvhe','dvh1'].includes(e.type))return from(x.b,stsd);
  const prefix=x.b.subarray(e.q,e.q+78);
  const tail=[];
  let p=e.q+78;
  while(p<e.e){
    if(e.e-p<8&&x.b.subarray(p,e.e).every(n=>n===0)){tail.push(x.b.subarray(p,e.e));break;}
    const z=head(x.b,p,e.e,false);p=z.e;
    if(!['dvcC','dvvC'].includes(z.type))tail.push(from(x.b,z));
  }
  return box('stsd',join([x.b.subarray(stsd.q,stsd.q+8),
    box(({dvh1:'hvc1',dvhe:'hev1'})[e.type]??e.type,join([prefix,...tail]))]));
}

export async function remuxMov(file,keepSeconds,writable,options={}){
  return writeMovie(file,keepSeconds,writable,options);
}
async function writeMovie(file,keepSeconds,writable,{signal,onProgress=()=>{},allowPostroll=false,
  prepared=null,plain=false,dropAudio=false,withoutDV=false,forceEdits=false}={}){
  try{
    const p=prepared??await plan(file,keepSeconds,signal);
    const {x,t,segments,ranges,packetCount,postrollSamples,prerollSamples,videoBytes,residual}=p;
    if(postrollSamples&&!allowPostroll)fail('この切り方には終点より後の映像フレームが必要です。書き出しを止めました。該当する終点：'+residual.filter(r=>r.postrollSamples).slice(0,8).map(r=>ranges[r.interval][1].toFixed(3)+'秒').join('、'));
    // Plain diagnostics make all reference pictures visible, including each
    // segment's independently decodable lead-in. Copy aligned audio too.
    const plainSpans=plain?segments.map(s=>s.refs.reduce(([a,b],f)=>[
      Math.min(a,f.pts),Math.max(b,f.pts+f.duration)], [Infinity,-Infinity])):null;
    const audioTrack=x.tracks.find(q=>q.handler==='soun');
    const audio=dropAudio?null:(plain&&audioTrack?{at:audioTrack,...planAudio(x,audioTrack,plainSpans.map(([a,b])=>[
      a-t.edits[0].media,b-t.edits[0].media]),t.mc.scale,signal)}:audioPlan(p,signal));
    // Spell out the QuickTime brand rather than inheriting MP4-only brands
    // from an input that might not itself be in a .mov container.
    const brand=box('ftyp',Uint8Array.of(0x71,0x74,0x20,0x20,0,0,0,0,0x71,0x74,0x20,0x20));
    const vp=[],ap=[],edits=[];
    // Prefer the video timescale for the movie when the source clock is coarse.
    const ms=t.mc.scale;
    const mv=from(x.b,x.mvhd).slice();view(mv).setUint32(x.mvhd.q-x.mvhd.p+(x.movie.v?20:12),ms);
    const localHeader=head(mv,0,mv.length);
    // With no hidden pictures, concatenate the presentation clocks directly.
    const continuous=!plain&&!prerollSamples&&!postrollSamples;
    let mo=16+brand.length,vdts=0,vend=0,visible=0,minComp=0;
    for(const s of segments){
      let min=Infinity,max=-Infinity;
      for(const p of s.refs){min=Math.min(min,p.pts);max=Math.max(max,p.pts+p.duration);}
      const shift=plain?visible-min:continuous?visible-s.p0:Math.max(vdts-s.refs[0].dts,vend-Math.min(min,s.p0));
      const duration=plain?max-min:s.p1-s.p0,media=shift+s.p0;
      if(duration<=0)fail('残す範囲が正しくありません。');
      edits.push({duration,media});visible+=duration;vend=shift+Math.max(max,s.p1);
      for(const p of s.refs){
        const comp=p.pts+shift-vdts;
        minComp=Math.min(minComp,comp);
        vp.push({...p,comp});vdts+=p.duration;
      }
    }
    if(!plain&&minComp<0){for(const p of vp)p.comp-=minComp;for(const e of edits)e.media-=minComp;vend-=minComp;}
    if(continuous&&!forceEdits)edits.splice(0,edits.length,{duration:visible,media:edits[0].media});
    if(vp.some(p=>p.comp<(plain?-0x80000000:0)||p.comp>0x7fffffff))fail('映像の表示時刻を安全に保存できません。');
    if(audio)for(const p of audio.packets)ap.push({...p});
    // Use time-interleaved, self-contained chunks, not one whole video run
    // followed by a whole audio run. Packet bytes are untouched.
    const ordered=[];
    let i=0,j=0,vt=0,at=0;
    while(i<vp.length||j<ap.length){
      const video=j>=ap.length||(i<vp.length&&vt/ms<=at/audio.scale);
      const list=video?vp:ap, start=video?vt:at, scale=video?ms:audio.scale;
      let pos=video?i:j, tick=start;
      do{
        const p=list[pos++];p.out=mo;ordered.push(p);mo+=p.size;tick+=p.duration;
      }while(pos<list.length&&tick-start<scale/2);
      if(video){i=pos;vt=tick;}else{j=pos;at=tick;}
    }
    const stsd=sampleDescription(x,t,withoutDV);
    const plainVideoDuration=Math.max(vdts,vend);
    const plainAudioMovie=audio?rescale(audio.length,audio.scale,ms):0;
    const movieLength=plain?Math.max(plainVideoDuration,plainAudioMovie):visible;
    function makeMoov(mediaOffset,wideOffsets){
      const tracks=[patchedTrack(x,t,rebuildTable(stsd,vp,true,mediaOffset,wideOffsets,plain&&minComp<0),
        plainVideoDuration,plain?plainVideoDuration:visible,plain?null:edits,ms)];
      if(audio)tracks.push(patchedTrack(x,audio.at,rebuildTable(audio.stsd,ap,false,mediaOffset,wideOffsets),
        audio.length,plain?plainAudioMovie:visible,plain?null:audio.edits,audio.scale));
      // Reset nextTrackID to match retained track IDs, not omitted camera tracks.
      const mvhd=durationBox(mv,localHeader,movieLength),d=view(mvhd);
      const ids=[t,...(audio?[audio.at]:[])].map(z=>view(x.b).getUint32(z.tk.q+(x.b[z.tk.q]===1?20:12)));
      const next=Math.max(...ids)+1;
      if(next<=0xffffffff)d.setUint32(mvhd.length-4,next);
      return box('moov',join([mvhd,...tracks]));
    }
    // `out` assumes 16 bytes before the media payload. That is either
    // wide + a normal mdat header (as on iPhone), or an extended mdat.
    let wideOffsets=mo>0xffffffff,moovSize=makeMoov(0,wideOffsets).length;
    if(!wideOffsets&&mo+moovSize>0xffffffff){wideOffsets=true;moovSize=makeMoov(0,true).length;}
    const moov=makeMoov(moovSize,wideOffsets);
    if(moov.length!==moovSize)fail('動画の管理情報を先頭に配置できませんでした。');
    const mdat=new Uint8Array(16),d=view(mdat);
    if(wideOffsets){
      d.setUint32(0,1);mdat.set([109,100,97,116],4);d.setBigUint64(8,BigInt(mo-brand.length));
    }else{
      d.setUint32(0,8);mdat.set([119,105,100,101],4);
      d.setUint32(8,mo-brand.length-8);mdat.set([109,100,97,116],12);
    }
    const total=mo+moov.length;
    let wrote=0; const write=async b=>{done(signal);await writable.write(b);wrote+=b.length;onProgress(wrote/total);};
    await write(brand);await write(moov);await write(mdat);
    async function savePackets(packets,source){
      for(let i=0;i<packets.length;){
        const p=packets[i++];if(p.data){await write(p.data);continue;}
        let at=p.offset,end=at+p.size;
        while(i<packets.length&&!packets[i].data&&packets[i].offset===end&&end+packets[i].size-at<=4*1024*1024)end+=packets[i++].size;
        while(at<end){const next=Math.min(end,at+4*1024*1024);await write(await load(source,at,next));at=next;}
      }
    }
    await savePackets(ordered,file);
    await writable.close();
    return {durationSeconds:movieLength/ms,keepSeconds:ranges,bytes:total,sourceVideoSamples:packetCount,outputVideoSamples:vp.length,prerollSamples,postrollSamples,videoBytes,residual};
  }catch(e){if(writable.abort)try{await writable.abort()}catch{}throw e;}
}

/** Test plans use the same origin and decode-boundary checks for A/B/C and D/E. */
export async function preparePhotoTests(file,{signal}={}){
  const x=await inspect(file,signal);
  const limit=Math.min(x.movie.duration/x.movie.scale,10);
  const frames=Float64Array.from(x.frames,v=>v/x.movie.scale);
  const safe=async (ranges)=>{
    const p=await plan(file,ranges,signal,x);
    if(!p.postrollSamples)return p;
    const adjusted=p.ranges.map(v=>v.slice());
    for(const r of p.residual){
      if(!r.postrollSamples)continue;
      const k=r.interval,[a,b]=adjusted[k];
      if(r.safeEarlierEnd!==null&&r.safeEarlierEnd-a>.16)adjusted[k][1]=r.safeEarlierEnd;
      else if(r.safeLaterEnd!==null&&r.safeLaterEnd-b<=.5)adjusted[k][1]=r.safeLaterEnd;
      else fail('この位置の前後のコマがつながりません。');
    }
    const result=await plan(file,adjusted,signal,x);
    if(result.postrollSamples||result.segments.length!==ranges.length)fail('安全な検証用の切れ目がありません。');
    return result;
  };
  const base=await safe([[0,limit]]);
  let splice=null,issue='短すぎるか、独立して再生できる2区間を作れません。';
  if(frames.length>=8&&limit>=.8){
    for(const [a,b,c] of [[.22,.43,.76],[.19,.46,.9],[.25,.55,.97],[.2,.67,.95],[.29,.6,1]]){
      try{const p=await safe([[0,limit*a],[limit*b,limit*c]]);if(p.segments.length===2){
        splice=p;if(p.prerollSamples)break;
      }}catch(e){done(signal);issue=e.message;}
    }
  }
  return {
    sourceHasAudio:x.tracks.some(t=>t.handler==='soun'),hasSplice:!!splice,issue,
    write(variant,writable,{onProgress}={}){
      const first=['A','B','C'].includes(variant), p=first?base:splice;
      if(!p||!['A','B','C','D','E'].includes(variant))fail(issue);
      return writeMovie(file,p.ranges,writable,{signal,onProgress,prepared:p,
        plain:variant!=='D',withoutDV:variant==='B',dropAudio:variant==='C',forceEdits:variant==='D'});
    }
  };
}
