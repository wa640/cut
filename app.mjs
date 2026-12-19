import {inspectMov} from './mov.mjs';
import {inspectAudio,decodeWindow,waveform,signal16} from './audio.mjs';
import {read,save,fingerprint,localFolder,writer} from './persistence.mjs';
import {pcmStore} from './pcmstore.mjs';

const $=id=>document.getElementById(id);
const nodes=Object.fromEntries(['cap','file','current','preview','model','modelType','transcribe','cancel','job','progress','find','full','fullText','suggestions','lines','from','to','cut','undo','cuts','export','share','download','offline'].map(id=>[id,$(id)]));
let input=null, key='', info=null, df=null, state=null, active=null, playback=null, output=null, downloadable=null, undo=[], offlineReady=false;
function note(s){nodes.job.textContent=s;}
function progress(p){nodes.progress.hidden=false;nodes.progress.value=Math.max(0,Math.min(1,p));}
function frame(v){return Math.round(v*(info?.fps||30));}
function seconds(f){return f/(info?.fps||30);}
function initState(){return {version:1,rms:[],peaks:[],decoded:0,firstAt:0,secondAt:0,base:[],groups:[],cuts:[],suggestions:[]};}
function fmt(t){return Math.max(0,t).toFixed(2)+'秒';}
function msg(e){return e?.message||String(e);}
function error(e){note(e?.name==='AbortError'?'中止しました。保存した所から再開できます。':msg(e));}
async function store(){if(key&&state)await save('p:'+key,state);}
function safeSignal(){if(active?.signal.aborted)throw new DOMException('中止しました','AbortError');return active?.signal;}
function supported(){
 const ok=isSecureContext&&!!navigator.storage?.getDirectory;
 nodes.cap.textContent=!isSecureContext?'HTTPSで開いてください。ZIP内のHTMLを直接開く方法は使えません。':
  !navigator.storage?.getDirectory?'このブラウザでは端末内のファイル保存が使えません。iPadOS 26以降の普通のSafariタブで試してください。':
  navigator.gpu&&typeof AudioDecoder==='function'?'端末内処理に必要な機能が見つかりました。':'WebGPUか音声を開く機能が見つかりません。文字起こしはiPadOS 26以降のSafariで試してください。';
 return ok;
}
supported();
async function setupOffline(){
 if(!isSecureContext||!navigator.serviceWorker){nodes.offline.textContent='HTTPSのSafariで初回だけ開いてください。';return;}
 try{
  const reg=await navigator.serviceWorker.register('./sw.js',{scope:'./'});
  const r=await navigator.serviceWorker.ready;offlineReady=!!r.active;
  nodes.offline.textContent='アプリのファイルはオフライン用に保存済み。文字起こし用モデルは別に初回準備が必要です。';
  if(reg.installing)reg.installing.addEventListener('statechange',e=>{
    if(e.target.state==='redundant'&&!e.target.active&&!offlineReady)
      nodes.offline.textContent='オフライン保存が中断されました。ネットにつないで開き直してください。';
  });
 }catch(e){nodes.offline.textContent='オフライン保存を始められません：'+msg(e);}
}
void setupOffline();
function refresh(){
 const busy=!!active;nodes.file.disabled=busy;nodes.modelType.disabled=busy||!!state?.model;nodes.model.disabled=busy||!navigator.gpu||!isSecureContext;
 nodes.transcribe.disabled=busy||!info||!navigator.gpu||typeof AudioDecoder!=='function';
 nodes.find.disabled=busy||!state?.groups?.length;nodes.export.disabled=busy||!info||!state?.cuts?.length;
 nodes.cut.disabled=busy||!info;nodes.undo.disabled=busy||!undo.length;nodes.cancel.disabled=!busy;
 nodes.share.disabled=busy||!output||typeof navigator.share!=='function';
}
refresh();
async function task(f){
 if(active)return;
 active=new AbortController();refresh();nodes.progress.hidden=true;
 try{await f(active.signal);}
 catch(e){error(e);}
 finally{active=null;nodes.progress.hidden=true;refresh();}
}
nodes.cancel.onclick=()=>active?.abort();
function element(tag,value){
 const e=document.createElement(tag);if(value!==undefined)e.textContent=value;return e;
}
function button(text,fn){
 const b=element('button',text);b.type='button';b.onclick=fn;return b;
}
function peek(t){
 if(!input)return;
 nodes.preview.currentTime=Math.max(0,t-.55);void nodes.preview.play().catch(()=>{});
 nodes.preview.scrollIntoView({block:'nearest',behavior:'smooth'});
}
function cutSeconds([a,b,,lo,hi]){return [lo??seconds(a),hi??seconds(b)];}
function intersect(x,y){return Math.max(x[0],y[0])<Math.min(x[1],y[1]);}
function ranges(list){
 const o=[];
 for(const q of [...list].sort((x,y)=>x[0]-y[0])){
  if(o.length&&q[0]<=o.at(-1)[1])o.at(-1)[1]=Math.max(o.at(-1)[1],q[1]);else o.push(q.slice(0,2));
 }
 return o;
}
function invalidateOutput(){output=null;nodes.download.hidden=true;if(downloadable){URL.revokeObjectURL(downloadable);downloadable=null;}}
function rememberUndo(){if(state){invalidateOutput();undo.push({cuts:structuredClone(state.cuts),suggestions:structuredClone(state.suggestions)});if(undo.length>40)undo.shift();}}
async function addCut(a,b,reason){
 if(!info||!state||active)return;
 const lo=Math.max(0,a),hi=Math.min(info.durationSeconds,b);
 if(!Number.isFinite(lo)||!Number.isFinite(hi)||hi<=lo){note('終了は開始より後にしてください。');return;}
 if(lo<=0&&hi>=info.durationSeconds){note('動画全部を削ることはできません。');return;}
 a=frame(lo);b=Math.max(a+1,frame(hi));
 rememberUndo();state.cuts.push(reason==='手動'?[a,b,reason,lo,hi]:[a,b,reason]);await store();paint();refresh();
}
nodes.cut.onclick=()=>{if(!nodes.from.value||!nodes.to.value){note('開始と終了の秒数を入れてください。');return;}void addCut(Number(nodes.from.value),Number(nodes.to.value),'手動');};
nodes.undo.onclick=async()=>{
 const u=undo.pop();if(!u||!state)return;invalidateOutput();Object.assign(state,u);await store();paint();refresh();
};
function lineView(){
 const groups=state?.groups?.filter(g=>g.second?.trim()).length?state.groups:state?.base?.filter(x=>x.text?.trim()).map(x=>({start:x.start,end:x.end,second:x.text,second_words:x.words}));
 return groups||[];
}
function paint(){
 if(!state)return;
 const cs=ranges(state.cuts);
 nodes.cuts.replaceChildren();
 for(let i=0;i<state.cuts.length;i++){
  const q=state.cuts[i],t=q[2],[lo,hi]=cutSeconds(q);
  const pane=element('div');pane.className='card';
  pane.append(element('span',lo.toFixed(3)+'〜'+hi.toFixed(3)+'秒　'+t));
  const row=element('div');row.className='row';
  row.append(button('前後を聴く',()=>peek(lo)),button('このカットを戻す',async()=>{
   if(active)return;rememberUndo();state.cuts.splice(i,1);await store();paint();refresh();
  }));
  pane.append(row);nodes.cuts.append(pane);
 }
 nodes.suggestions.replaceChildren();
 const unknown=state.suggestions.filter(q=>!q.done);
 if(state.suggestions.length){nodes.suggestions.append(element('h3','要確認 '+unknown.length+'件'));}
 for(const s of unknown.slice(0,300)){
  const box=element('div');box.className='card';
  box.append(element('strong',s.removeText||s.type||'要確認'),element('small',fmt(seconds(s.a))+'〜'+fmt(seconds(s.b))+'　'+s.reason));
  if(s.keepText)box.append(element('p','残す方：'+s.keepText));
  const row=element('div');row.className='row';
  row.append(button('前後を聴く',()=>peek(seconds(s.a))),button('この候補を削る',async()=>{
   if(active)return;
   rememberUndo();s.done='cut';state.cuts.push([s.a,s.b,s.removeText||s.type]);await store();paint();refresh();
  }),button('残す',async()=>{
   if(active)return;
   rememberUndo();s.done='keep';await store();paint();refresh();
  }));
  box.append(row);nodes.suggestions.append(box);
 }
 const gl=lineView();nodes.lines.replaceChildren();
 if(gl.length)nodes.lines.append(element('h3','文章で編集'));
 for(const g of gl){
  const hit=cs.some(x=>intersect(x,[frame(g.start),frame(g.end)]));
  const line=element('div');line.className='card';
  line.append(element('p',g.second||g.text),element('small',fmt(g.start)+(hit?'　カットを含む':'')));
  const row=element('div');row.className='row';
  row.append(button('聴く',()=>peek(g.start)));
  row.append(button('この行を削る',()=>void addCut(g.start,g.end,'文章')));
  line.append(row);nodes.lines.append(line);
 }
 const remaining=gl.map(g=>{
  const rows=g.second_words||g.words;
  if(!rows?.length)return cs.some(p=>p[0]<=frame(g.start)&&p[1]>=frame(g.end))?'':g.second||g.text;
  return rows.filter(w=>!cs.some(p=>frame((w.start+w.end)*.5)>=p[0]&&frame((w.start+w.end)*.5)<p[1])).map(w=>w.text).join('');
 }).filter(Boolean).join('\n');
 nodes.fullText.textContent=remaining||'表示できる文章はまだありません。';
}
nodes.full.onclick=()=>{nodes.fullText.hidden=!nodes.fullText.hidden;nodes.full.textContent=nodes.fullText.hidden?'削った後の全文を読む':'全文を閉じる';};
nodes.file.onchange=()=>void task(async signal=>{
 if(!nodes.file.files.length)return;
 if(!supported())throw Error(nodes.cap.textContent);
 const file=nodes.file.files[0];note('元の形式と動画の時間を調べています…');nodes.file.value='';
 const next=await inspectMov(file,{signal});
 if(!Number.isFinite(next.durationSeconds)||next.durationSeconds<=0)throw Error('動画の長さを確認できません。');
 const fingerprintKey=await fingerprint(file);
 const found=await read('p:'+fingerprintKey);
 info=next;input=file;key=fingerprintKey;state=found?.version===1?found:initState();df=await localFolder(key);undo=[];
 if(state.model)nodes.modelType.value=state.model;
 await save('last',key);
 if(playback)URL.revokeObjectURL(playback);
 playback=URL.createObjectURL(file);nodes.preview.src=playback;nodes.preview.hidden=false;
 output=null;if(downloadable)URL.revokeObjectURL(downloadable);
 nodes.download.hidden=true;
 nodes.current.textContent=file.name+' ／ '+fmt(info.durationSeconds)+(found?' ／ 続きの作業を復元':'');
 note(found?'続きから作業できます。':'元の動画は変更しません。');
 paint();
});
async function getAsr(){
 return (await import('./asr.mjs')).createASR({onProgress:p=>{
  const x=Number(p?.progress??p?.ratio);
  if(Number.isFinite(x))progress(x>1?x/100:x);
 }});
}
nodes.model.onclick=()=>void task(async signal=>{
 if(!supported()||!navigator.gpu)throw Error('SafariのWebGPUが使えません。iPadOS 26以降で開いてください。');
 note('無料の文字起こしモデルを端末に保存しています…');
 const asr=await getAsr();const stop=()=>asr.close();signal.addEventListener('abort',stop,{once:true});
 try{
  try{await navigator.storage.persist?.();}catch{}
  await asr.init({model:nodes.modelType.value,allowDownload:true});safeSignal();
  note('文字起こしモデルを準備しました。');
 }finally{signal.removeEventListener('abort',stop);asr.close();}
});
function median(a){const b=[...a].sort((x,y)=>x-y);return b.length?b[Math.floor(b.length*.5)]:0;}
function analysis(){
 const ordered=[...state.rms].sort((a,b)=>a-b);
 const floor=ordered[Math.floor((ordered.length-1)*.18)]??-77;
 return {step:.02,rms:state.rms,peaks:state.peaks,floor,meta:{fps:info.fps||30,frames:frame(info.durationSeconds),duration:info.durationSeconds}};
}
function rowsAt(packet,start,end){
 const src=Array.isArray(packet?.words)?packet.words:[];
 const rows=[];let prev=start;
 for(const w of src){
  const txt=String(w.text??'');if(!txt.trim())continue;
  const a=Number.isFinite(w.start)?Math.max(prev,Math.min(end,w.start)):prev;
  const b=Number.isFinite(w.end)?Math.max(a,Math.min(end,w.end)):a;
  rows.push({text:txt,start:a,end:b,timed:!!w.timed&&b-a>=.012&&w.start>=start-.08&&w.start<=end-.01,p:Number.isFinite(w.p)?w.p:.55});prev=a;
 }
 const text=String(packet?.text??'');
 return rows.length?rows:(text.trim()?[{text,start,end,timed:false,p:.33}]:[]);
}
async function decodeToDisk(signal){
 if(state.decoded>=info.durationSeconds-.001)
  return (await df.getFileHandle('voice.pcm')).getFile();
 note('動画から音声だけを読み出しています。');
 const track=await inspectAudio(input,{signal}),pcm=pcmStore();
 await pcm.open('sc13-'+key.slice(0,32),Math.round(state.decoded*48000)*4);
 try{
  for(let a=state.decoded;a<info.durationSeconds-.00001;){
   safeSignal();const b=Math.min(info.durationSeconds,a+15);
   const buf=await decodeWindow(input,track,a,b,{signal});
   const w=waveform(buf);
   await pcm.write(Math.round(a*48000)*4,buf.buffer);
   state.rms.push(...w.rms);state.peaks.push(...w.peaks);state.decoded=b;a=b;
   await store();progress(.24*b/info.durationSeconds);
  }
 }finally{await pcm.close();}
 return (await df.getFileHandle('voice.pcm')).getFile();
}
nodes.transcribe.onclick=()=>void task(async signal=>{
 if(!input||!info)return;
 const model=state.model||nodes.modelType.value;
 let asr=null;
 const stop=()=>asr?.close();
 signal.addEventListener('abort',stop,{once:true});
 const launch=async()=>{
  note('保存済みのモデルを開いています。');
  asr=await getAsr();
  await asr.init({model,allowDownload:false});safeSignal();
 };
 try{
  if(state.firstAt<info.durationSeconds-.00001){await launch();state.model=model;await store();}
  const pcm=await decodeToDisk(signal);
  const firstSize=14.5;
  for(let a=state.firstAt;a<info.durationSeconds-.00001;){
   safeSignal();const b=Math.min(info.durationSeconds,a+firstSize);
   note('1回目の文字起こし　'+fmt(a)+'／'+fmt(info.durationSeconds));
   const packet=await asr.infer(await signal16(pcm,a,b),{start:a,pass:1});
   state.base.push({start:a,end:b,text:String(packet.text||''),words:rowsAt(packet,a,b)});
   state.firstAt=b;a=b;await store();progress(.24+.37*b/info.durationSeconds);
  }
  if(!state.plan){
   // Release GPU and its tensors before preparing the Python worker.
   asr?.close();asr=null;
   note('声のまとまりを調べています。');
   const det=await import('./detect.mjs');
   state.plan=await det.planSpeech({analysis:analysis(),originalWords:state.base.flatMap(g=>g.words),signal});
   state.secondary=[];state.secondAt=0;await store();
  }
  const {groups,work,voice,quiet}=state.plan;
  if(state.secondAt<work.length&&!asr)await launch();
  for(let k=state.secondAt;k<work.length;k++){
   safeSignal();
   const [i,j,s,z,a,b]=work[k],pad=.7;
   note('2回目の文字起こし　声のまとまり '+(k+1)+'／'+work.length);
   const packet=await asr.infer(await signal16(pcm,a,b,pad),{start:a-pad,pass:2});
   const words=rowsAt(packet,a-pad,b+pad);
   state.secondary.push({i,j,s,z,text:String(packet.text||''),words});
   state.secondAt=k+1;await store();progress(.61+.39*state.secondAt/Math.max(1,work.length));
  }
  const offsets=[];
  for(const q of state.secondary){
   if(q.j!==0||q.z-q.s<=.25||q.z-q.s>=8)continue;
   const first=q.words.find(w=>w.start>=q.s-.30);
   const delta=q.s-(first?.start??Infinity);
   if(first?.timed&&delta>=-.08&&delta<=.30)offsets.push(delta);
  }
  const offset=offsets.length>=3?Math.max(0,Math.min(.28,median(offsets))):.20;
  const ready=groups.map(g=>({...g,second:'',second_words:[]}));
  for(const q of state.secondary){
   for(const w of q.words){
    const x=w.start+offset,a=Math.max(q.s,Math.min(Math.max(q.s,q.z-.022),x)),b=Math.max(a,Math.min(q.z,w.end+offset));
    ready[q.i].second_words.push({...w,start:a,end:b,timed:!!w.timed&&q.s-.075<=x&&x<=q.z-.01&&b-a>=.018});
   }
   ready[q.i].second+=q.words.map(w=>w.text).join('')||q.text;
  }
  state.groups=ready;state.detectInfo={voice,quiet,voiceThreshold:voice,quietThreshold:quiet,offset};
  await store();
  note('文字起こしが終わりました。「言い直し候補を探す」へ進めます。');paint();
 }finally{signal.removeEventListener('abort',stop);asr?.close();}
});
nodes.find.onclick=()=>void task(async signal=>{
 note('第12版の判定処理を端末内で実行しています…');progress(.25);
 const mod=await import('./detect.mjs');
 const a=analysis(),pcm=await (await df.getFileHandle('voice.pcm')).getFile();
 const {candidates}=await mod.detectCandidates({analysis:a,groups:state.groups,
   words:state.groups.flatMap(g=>g.second_words),originalWords:state.base.flatMap(g=>g.words),pcm,signal,info:state.detectInfo,
   onProgress:p=>{if(Number.isFinite(p?.fraction))progress(p.fraction);}});
 safeSignal();
 rememberUndo();
 const decided=new Map(state.suggestions.filter(x=>x.done).map(q=>[q.id,q]));
 state.suggestions=candidates.map(x=>decided.get(x.id)||x).filter(x=>!state.cuts.some(q=>intersect(q,[x.a,x.b]))||!!x.done);
 await store();note('候補 '+state.suggestions.filter(s=>!s.done).length+'件。聴いてから選んでください。');paint();
});
nodes.export.onclick=()=>void task(async signal=>{
 if(!input||!info||!state.cuts.length)return;
 const merged=ranges(state.cuts.map(cutSeconds));
 const keep=[];let a=0;
 for(const [l,h] of merged){if(l>a+.0001)keep.push([a,Math.min(l,info.durationSeconds)]);a=Math.max(a,h);}
 if(a<info.durationSeconds-.0001)keep.push([a,info.durationSeconds]);
 if(!keep.length)throw Error('残すところがありません。');
 output=null;nodes.download.hidden=true;
 const [{inspectRemuxPlan,remuxMov},{encodeEditedAudio}]=await Promise.all([import('./remux.mjs'),import('./audio-export.mjs')]);
 const plan=await inspectRemuxPlan(input,keep,{signal});
 if(plan.postrollSamples){
  const f=t=>t.toFixed(3)+'秒';
  const details=plan.residual.filter(x=>x.postrollSamples).slice(0,5).map(r=>{
   const around=[r.safeEarlierEnd,r.safeLaterEnd].filter(Number.isFinite).map(f);
   return f(plan.keepSeconds[r.interval][1])+(around.length?'（近い候補：'+around.join('・')+'）':'');
  }).join('、');
  throw Error('この切り方では、カット後のコマまで必要です。残さないよう書き出しを止めました。「削る範囲」の開始位置を見直してください：'+details);
 }
 const estimate=await navigator.storage.estimate?.();
 const extraPcm=Math.max(0,info.durationSeconds-state.decoded)*192000;
 // Reserve room for an atomic output replacement, staged audio and container tables.
 if(estimate?.quota&&estimate.quota-(estimate.usage||0)<(plan.videoBytes??input.size)+extraPcm+2*info.durationSeconds*24000+16_000_000)
  throw Error('空き容量が足りません。このiPadの空き容量を増やしてから試してください。');
 const title=input.name.replace(/\.[A-Za-z0-9]+$/,'').replace(/[\\/:]/g,'_').slice(0,95);
 const name=title+'_間カット_MOV再構成.mov';
 let audio, handle, stream;
 const sourceHasAudio=info.tracks.some(t=>t.type==='soun');
 try{
  if(sourceHasAudio){
   const pcm=await decodeToDisk(signal);
   note('端末内で音声をつないでいます。');
   audio=await encodeEditedAudio(pcm,plan.keepSeconds,{signal,onProgress:p=>progress(.24+.31*(typeof p==='number'?p:(p?.total?p.done/p.total:0)))});
  }
  safeSignal();
  note('映像を再圧縮せず、必要なコマだけを保存しています。');
  ({handle,stream}=await writer(df,name));
  await remuxMov(input,keep,stream,{signal,audio,onProgress:p=>progress(.55+.45*p)});
 }catch(e){await stream?.abort(e).catch(()=>{});throw e;}
 finally{if(audio?.dispose)await audio.dispose().catch(console.warn);}
 output=await handle.getFile();
 if(downloadable)URL.revokeObjectURL(downloadable);downloadable=URL.createObjectURL(output);
 nodes.download.href=downloadable;nodes.download.download=name;nodes.download.hidden=false;
 note('書き出しました。まず「写真」でつなぎ・音・色を確認してください。');
});
nodes.share.onclick=()=>{
 if(!output)return;
 try{
  // Blob-backed File: this does not call arrayBuffer() on the output.
  const file=output.type?output:new File([output],output.name,{type:'video/quicktime'});
  const data={files:[file]};
  if(!navigator.canShare?.(data)){note('このサイズ・形式は共有できません。「ファイル」に保存してください。');return;}
  navigator.share(data).catch(e=>{if(e.name!=='AbortError')note('共有できませんでした。「ファイル」に保存してください。');});
 }catch(e){error(e);}
};
