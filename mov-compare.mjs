// Read only MOV headers and moov; never load mdat.
const dv=b=>new DataView(b.buffer,b.byteOffset,b.byteLength);
const tag=(b,i)=>String.fromCharCode(...b.subarray(i,i+4));
const rect=(b,p,e)=>{const d=dv(b);if(p+8>e)throw Error('MOVの管理情報が途切れています。');
 let n=d.getUint32(p), h=8;
 if(n===1){if(p+16>e)throw Error('MOVの管理情報が途切れています。');n=Number(d.getBigUint64(p+8));h=16;}
 if(!n)n=e-p;
 if(n<h||n>e-p)throw Error('MOVの管理情報が正しくありません。');
 return {type:tag(b,p+4),p:p+h,e:p+n};
};
function children(b,p,e){const a=[];while(p<e){if(e-p<8&&b.subarray(p,e).every(v=>v===0))break;if(a.length>=200000)throw Error('管理情報が多すぎます。');const x=rect(b,p,e);a.push(x);p=x.e;}return a;}
const get=(r,key)=>r.find(x=>x.type===key);
const sub=(b,x)=>x?children(b,x.p,x.e):[];
const time=n=>String(n);
function timing(b,x,track=false){
 if(!x)return null;const d=dv(b),p=x.p,v=b[p];
 if(v!==0&&v!==1)throw Error('未対応のMOV時刻です。');
 const wide=!!v, q=p+(wide?20:12), z=q+(track?8:4);
 if(z+(wide?8:4)>x.e)throw Error('MOV時刻が不完全です。');
 const read=o=>wide?d.getBigUint64(o):d.getUint32(o);
 return {created:time(read(p+4)),modified:time(read(p+(wide?12:8))),
 duration:time(read(z)),...(track?{id:d.getUint32(q)}:{timescale:d.getUint32(q)})};
}
const fmt=v=>v??'—';
const nestedMeta=(b,r)=>!!get(r,'meta')||sub(b,get(r,'udta')).some(x=>x.type==='meta');
export async function inspectMov(file){
 let movie, brands=null;const layout=[];
 for(let p=0, count=0;p<file.size;){
  if(++count>10000)throw Error('MOVの管理情報が多すぎます。');
  const h=new Uint8Array(await file.slice(p,p+16).arrayBuffer());
  if(h.length<8)throw Error('MOVの管理情報が途切れています。');
  const d=dv(h),t=tag(h,4);let n=d.getUint32(0),w=8;
  if(n===1){if(h.length<16)throw Error('不完全なMOVです。');n=Number(d.getBigUint64(8));w=16;}
  if(!n)n=file.size-p;
  if(!Number.isSafeInteger(n)||n<w||n>file.size-p)throw Error('不正なMOVサイズです。');
  layout.push(t);
  if(t==='ftyp'||t==='moov'){
   if(n>(t==='ftyp'?65536:48*1024*1024))throw Error('MOVの管理情報が大きすぎます。');
   const b=new Uint8Array(await file.slice(p+w,p+n).arrayBuffer());
   if(t==='moov'){if(movie)throw Error('moovが重複しています。');movie=b;}
   else if(b.length>=8){brands={major:tag(b,0),minor:dv(b).getUint32(4),compatible:[]};for(let i=8;i+4<=b.length;i+=4)brands.compatible.push(tag(b,i));}
  }
  p+=n;
 }
 if(!movie)throw Error('moovがありません。');
 const b=movie,d=dv(b),r=children(b,0,b.length),tracks=[];
 for(const t of r.filter(x=>x.type==='trak')){
  const tr=sub(b,t), md=sub(b,get(tr,'mdia')), minf=sub(b,get(md,'minf')), st=sub(b,get(minf,'stbl'));
  const h=get(md,'hdlr'),hdlr=h&&h.p+12<=h.e?tag(b,h.p+8):'';
  const s=get(st,'stsd'),entries=s&&s.p+8<=s.e?children(b,s.p+8,s.e):[];
  let dvBoxes=[],hlg=false;
  if(hdlr==='vide')for(const e of entries){
   if(e.p+78>e.e)continue;
   const vv=children(b,e.p+78,e.e);
   dvBoxes.push(...vv.filter(z=>['dvcC','dvvC','dvwC'].includes(z.type)).map(z=>({box:z.type,profile:z.p+3<=z.e?b[z.p+2]>>1:null})));
   hlg||=vv.some(z=>z.type==='colr'&&z.p+10<=z.e&&['nclx','nclc'].includes(tag(b,z.p))&&d.getUint16(z.p+6)===18);
  }
  const el=get(sub(b,get(tr,'edts')),'elst'), sz=get(st,'stsz')||get(st,'stz2');
  tracks.push({handler:hdlr,tkhd:timing(b,get(tr,'tkhd'),true),mdhd:timing(b,get(md,'mdhd')),tref:sub(b,get(tr,'tref')).map(z=>z.type),hasTref:!!get(tr,'tref'),udta:!!get(tr,'udta'),meta:nestedMeta(b,tr),samples:sz&&sz.p+12<=sz.e?d.getUint32(sz.p+8):null,edits:el&&el.p+8<=el.e?d.getUint32(el.p+4):0,entries:entries.map(z=>z.type),dvBoxes,hlg});
 }
 return {layout,brands,mvhd:timing(b,get(r,'mvhd')),udta:!!get(r,'udta'),meta:nestedMeta(b,r),trackCount:tracks.length,
  metadataTracks:tracks.filter(t=>t.handler==='meta'||t.handler==='mdta'||t.entries.includes('mebx')).length,tracks};
}
const yn=x=>x?'あり':'なし';
const stamp=(x,movie)=>!x?'—':`作成 ${x.created} / 更新 ${x.modified} / 長さ ${x.duration} / ${x.timescale===undefined?'トラック ID '+x.id+' / 時間単位 '+fmt(movie?.timescale):'時間単位 '+x.timescale}`;
export function renderMovComparison(container,columns){
 const d=container.ownerDocument, make=(tag,t)=>{const x=d.createElement(tag);if(t!==undefined)x.textContent=String(t);return x;};
 const table=make('table'), captions=make('caption','MOVの管理情報比較（作成・更新は1904年起点の秒、長さは各時間単位）');
 const header=make('thead'), top=make('tr');top.append(make('th','項目'));
 for(const c of columns){const h=make('th',c.label);h.scope='col';top.append(h);}
 header.append(top);table.append(captions,header);
 const body=make('tbody'),row=(name,fn)=>{const line=make('tr'),h=make('th',name);h.scope='row';line.append(h);for(const {info} of columns)line.append(make('td',info?fmt(fn(info)):'未確認'));body.append(line);};
 row('ftyp',x=>x.brands?`${JSON.stringify(x.brands.major)} / minor ${x.brands.minor} / ${x.brands.compatible.map(t=>JSON.stringify(t)).join(', ')}`:'なし');
 row('箱の並び',x=>x.layout.join(' / '));row('mvhd',x=>stamp(x.mvhd));row('moov の udta / meta',x=>yn(x.udta)+' / '+yn(x.meta));
 row('全トラック数',x=>x.trackCount);row('mebx / メタデータトラック数',x=>x.metadataTracks);
 for(let i=0;i<Math.max(0,...columns.map(c=>c.info?.trackCount||0));i++){
  const r=(label,fn)=>row('トラック '+(i+1)+' '+label,x=>x.tracks[i]&&fn(x.tracks[i],x));
  r('種別 / 形式',t=>t.handler+' / '+t.entries.join(', '));r('tkhd',(t,x)=>stamp(t.tkhd,x.mvhd));r('mdhd',t=>stamp(t.mdhd));
  r('tref / udta / meta',t=>(t.hasTref?'あり '+t.tref.join(', '):'なし')+' / '+yn(t.udta)+' / '+yn(t.meta));
  r('編集・サンプル数',t=>t.edits+' / '+fmt(t.samples));
  r('映像 DV / HLG (colr)',t=>t.handler==='vide'?(t.dvBoxes.map(z=>z.box+' / profile '+fmt(z.profile)).join(', ')||'DVなし')+' / '+yn(t.hlg):'—');
 }
 table.append(body);container.replaceChildren(table);
}
