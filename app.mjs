import {inspectMov} from './mov.mjs';
import {inspectAudio,decodeWindow,waveform,mono16,readMono16} from './audio.mjs';
import {read,save,fingerprint,localFolder,writer} from './persistence.mjs';
import {pcmStore} from './pcmstore.mjs';
import {createJournal} from './diagnostic.mjs';
import {makeAudioCheck,bracketOnly,repeatedBrackets} from './audio-check.mjs';

const $=id=>document.getElementById(id);
const nodes=Object.fromEntries(['cap','file','current','preview','model','modelType','transcribe','cancel','job','progress','find','full','fullText','suggestions','lines','from','to','cut','undo','cuts','export','share','download','offline','measure','measurement','interrupted','previewLoad','backend','memory','audioCheck','extracted','audioStats','speechWarn','segmentBox','segmentCount','segments','redo','exportListen','exportAudio','exportAudioInfo'].map(id=>[id,$(id)]));
let input=null, key='', info=null, df=null, state=null, active=null, playback=null, output=null, downloadable=null, undo=[], offlineReady=false;
let rows=[],audioURL=null,exportAudioSeconds=0;
function clearOutput(){
 output=null;exportAudioSeconds=0;
 nodes.exportAudio.pause();nodes.exportAudio.removeAttribute('src');nodes.exportAudio.load();
 nodes.exportAudio.hidden=true;nodes.exportAudioInfo.hidden=true;
 if(downloadable){URL.revokeObjectURL(downloadable);downloadable=null;}
 nodes.download.hidden=true;nodes.download.removeAttribute('href');
}

function clearAudioCheck(){
 nodes.extracted.pause();nodes.extracted.removeAttribute('src');nodes.extracted.load();
 if(audioURL){URL.revokeObjectURL(audioURL);audioURL=null;}
 nodes.extracted.hidden=true;nodes.audioStats.hidden=true;
}
function paintSegmentStatus(){
 nodes.segmentBox.hidden=!rows.length;
 nodes.segmentCount.textContent='区間ごとの文字起こし（'+rows.length+'区間）';
 nodes.speechWarn.hidden=!(repeatedBrackets(rows.filter(x=>x.pass!==2))||repeatedBrackets(rows.filter(x=>x.pass===2)));
 nodes.speechWarn.textContent='括弧だけの文字が続きました。音声が正しく読めていない可能性があります。「取り出した音声を聞く」で確認してください。音声が聞こえる場合は、モデルが声を読み違えた可能性もあります。';
}
function segmentLine(row){
 const t=document.createElement('li');
 t.textContent=row.label+' '+fmt(row.start)+'〜'+fmt(row.end)+'：'+(row.text?.trim()||'（文字なし）');
 return t;
}
function loadSegments(showSaved){
 rows=showSaved&&state?[...state.base.map(q=>({start:q.start,end:q.end,text:q.text,label:'1回目',pass:1})),
  ...(state.secondary||[]).map(q=>({start:q.s,end:q.z,text:q.text,label:'2回目',pass:2}))]:[];
 nodes.segments.replaceChildren(...rows.map(segmentLine));
 nodes.segmentBox.open=!!rows.length;paintSegmentStatus();
}
function addSegment(row){
 rows.push(row);nodes.segments.append(segmentLine(row));nodes.segmentBox.open=true;paintSegmentStatus();
}
const journal=createJournal();
try{const old=localStorage.getItem('silencecut-ipad-backend-v3');if(['webgpu','wasm'].includes(old))nodes.backend.value=old;else if(!navigator.gpu)nodes.backend.value='wasm';}catch{}
const backendLabel=b=>b==='wasm'?'CPU（WASM）':'GPU（WebGPU）';
const modelBytes={tiny:98514970,base:145200000,small:302134610,kotoba:537587006};
const sizeText=n=>!Number.isFinite(n)?'不明':n>=1e9?(n/1e9).toFixed(2)+' GB':(n/1e6).toFixed(2)+' MB';
const videoMeta=()=>({name:input?.name,size:input?.size,duration:info?.durationSeconds});
function memoryText(e,history=[]){
 const mib=n=>(n/1048576).toFixed(1)+' MiB';
 const last=e?.wasmBytes==null?history.findLast(x=>x.wasmBytes!=null):null;
 return 'WASM確保枠：'+(e?.wasmBytes==null?(last?'この段階は未取得（直前 '+mib(last.wasmBytes)+'）':'未取得'):mib(e.wasmBytes))+
  (e?.jsHeapBytes==null?'':'。JSヒープ：'+mib(e.jsHeapBytes))+'。';
}
function showInterrupted(entry){
 if(!entry)return;
 const {video,phase,events}=entry,e=events.at(-1);
 nodes.interrupted.hidden=false;
 nodes.interrupted.textContent='前回は「'+(phase||'開始処理')+'」の途中で止まりました。原因は未確定です。'+
  (video.name?' 同じ動画を選び直してください：'+video.name+' ／ '+sizeText(video.size)+' ／ '+(video.duration==null?'長さ不明':fmt(video.duration))+'。':'')+
  (e?.chunk?' 区間 '+e.chunk+(e.totalChunks?'／'+e.totalChunks:'')+'。':'')+
  (e?.estimatedBytes==null?'':' その段階の目安：'+sizeText(e.estimatedBytes)+'。')+
  (e?.detail?' '+e.detail:'')+' '+memoryText(e,events)+' Safari全体・GPUの使用量ではありません。';
}
showInterrupted(journal.interrupted());
async function logTask(signal,work){
 if(!journal.begin(videoMeta())){nodes.interrupted.hidden=false;nodes.interrupted.textContent='このSafariでは中断の記録を保存できません。';}
 try{await work();journal.finish('done');nodes.interrupted.hidden=true;}
 catch(e){journal.finish(signal.aborted?'cancelled':'error',msg(e));throw e;}
}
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
  typeof AudioDecoder!=='function'?'音声を開く機能が見つかりません。iPadOS 26以降のSafariで開いてください。':
  navigator.gpu?'処理方法を選べます。GPUで落ちる場合はCPUを試してください。':'このブラウザではGPUの機能が見つかりません。CPUで試せます。';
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
 const busy=!!active;nodes.file.disabled=busy;nodes.modelType.disabled=busy;nodes.model.disabled=busy||!isSecureContext;nodes.backend.disabled=busy;
 nodes.transcribe.disabled=nodes.measure.disabled=busy||!info||(nodes.backend.value==='webgpu'&&!navigator.gpu)||typeof AudioDecoder!=='function';
 nodes.previewLoad.disabled=busy||!input;
 nodes.audioCheck.disabled=busy||!input||typeof AudioDecoder!=='function';
 nodes.redo.disabled=busy||!state?.base?.length;
 nodes.find.disabled=busy||!state?.groups?.length;nodes.export.disabled=busy||!info||!state?.cuts?.length;
 nodes.cut.disabled=busy||!info;nodes.undo.disabled=busy||!undo.length;nodes.cancel.disabled=!busy;
 nodes.share.disabled=busy||!output||typeof navigator.share!=='function';
 nodes.exportListen.disabled=busy||!output||!exportAudioSeconds;
}
refresh();
nodes.backend.onchange=()=>{try{localStorage.setItem('silencecut-ipad-backend-v3',nodes.backend.value)}catch{}refresh();};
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
function releasePreview(){
 nodes.preview.pause();nodes.preview.removeAttribute('src');nodes.preview.load();nodes.preview.hidden=true;
 if(playback){URL.revokeObjectURL(playback);playback=null;}
}
function openPreview(){
 if(!input||active)return false;
 if(!playback){playback=URL.createObjectURL(input);nodes.preview.src=playback;nodes.preview.hidden=false;}
 return true;
}
nodes.previewLoad.onclick=()=>{if(openPreview())void nodes.preview.play().catch(()=>{});};
function peek(t){
 if(!openPreview())return;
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
function invalidateOutput(){clearOutput();}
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
 releasePreview();clearAudioCheck();nodes.measurement.hidden=true;loadSegments(true);
 clearOutput();
 nodes.current.textContent=file.name+' ／ '+sizeText(file.size)+' ／ '+fmt(info.durationSeconds)+(found?' ／ 続きの作業を復元':'');
 note(found?'続きから作業できます。':'元の動画は変更しません。');
 paint();
});
async function getAsr(model,backend=nodes.backend.value,report){
 return (await import('./asr.mjs')).createASR({onProgress:p=>{
  if(report){report(p);return;}
  if(p?.phase==='prepare'&&(p.status==='runtime'||p.status==='session')){
   const phase=p.status==='runtime'?'文字起こしエンジンを開く '+backendLabel(backend):'モデル読込 '+backendLabel(backend);
   journal.record(phase,{estimatedBytes:modelBytes[model],detail:'モデルの保存サイズの目安。GPU使用量ではありません。'});
   note(phase+'…');
  }
  const x=Number(p?.progress??p?.ratio);
  if(Number.isFinite(x))progress(x>1?x/100:x);
 }});
}
nodes.model.onclick=()=>void task(async signal=>logTask(signal,async()=>{
 if(!supported())throw Error('端末に保存できません。iPadOS 26以降のSafariで開いてください。');
 note('無料の文字起こしモデルを端末に保存しています…');
 const model=nodes.modelType.value;releasePreview();
 journal.record('モデルの取得と保存',{estimatedBytes:modelBytes[model],detail:'モデルの保存サイズの目安です。'});
 const asr=await getAsr(model);const stop=()=>asr.close();signal.addEventListener('abort',stop,{once:true});
 try{
  try{await navigator.storage.persist?.();}catch{}
  await asr.init({model,allowDownload:true,prepareOnly:true});safeSignal();
  note('文字起こしモデルを準備しました。');
 }finally{signal.removeEventListener('abort',stop);asr.close();}
}));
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
const soundSize=6;
function audioFolder(){return 'sc13-'+key.slice(0,32);}
async function decodeToDisk(signal){
 // Legacy 48 kHz stereo is used only when searching for candidates.
 const h=await df.getFileHandle('voice.pcm',{create:true});
 if((await h.getFile()).size<Math.round(state.decoded*48000)*4)state.decoded=0;
 if(state.decoded>=info.durationSeconds-.00001)return h.getFile();
 note('候補探し用の音声を準備しています。');
 const track=await inspectAudio(input,{signal}),pcm=pcmStore();
 try{
  await pcm.open(audioFolder(),Math.round(state.decoded*48000)*4);
  for(let a=state.decoded;a<info.durationSeconds-.00001;){
   safeSignal();const b=Math.min(info.durationSeconds,a+soundSize);
   const buf=await decodeWindow(input,track,a,b,{signal});
   await pcm.write(Math.round(a*48000)*4,buf.buffer);
   state.decoded=b;a=b;await store();progress(.24*b/info.durationSeconds);
  }
 }finally{await pcm.close();}
 return h.getFile();
}
async function monoOnDisk(limit,signal){
 const monoName='mono16-v5.pcm';
 const h=await df.getFileHandle(monoName,{create:true});
 if(state.monoFormat!==monoName||!(state.monoAt>0)||(await h.getFile()).size<Math.round(state.monoAt*16000)*2){
  state.monoFormat=monoName;state.monoAt=0;state.rms=[];state.peaks=[];await store();
 }
 if(state.monoAt>=limit-.00001)return h.getFile();
 journal.record('音声トラックの情報を読む',{estimatedBytes:48*1024**2,detail:'管理情報の読み込み上限。動画データは全体を読みません。'});
 note('動画から音声だけを取り出しています。');
 const track=await inspectAudio(input,{signal}),pcm=pcmStore();
 try{
  await pcm.open(audioFolder(),Math.round(state.monoAt*16000)*2,monoName);
  for(let a=state.monoAt;a<limit-.00001;){
   safeSignal();const b=Math.min(limit,a+soundSize);
   journal.record('音声の取り出し',{chunk:Math.floor(a/soundSize)+1,totalChunks:Math.ceil(limit/soundSize),estimatedBytes:3*1024**2,detail:'音声データ用の作業領域の目安。Safari全体の使用量ではありません。'});
   const buf=await decodeWindow(input,track,a,b,{signal}),w=waveform(buf),mono=mono16(buf,Math.round(b*16000)-Math.round(a*16000));
   await pcm.write(Math.round(a*16000)*2,mono.buffer);
   state.rms.push(...w.rms);state.peaks.push(...w.peaks);state.monoAt=b;a=b;
   await store();progress(.24*b/limit);
  }
 }finally{await pcm.close();}
 return h.getFile();
}
async function transcribe(signal,measure=false){
 if(!input||!info)return;
 releasePreview();nodes.extracted.pause();nodes.measurement.hidden=true;nodes.memory.hidden=true;
 const model=nodes.modelType.value,backend=nodes.backend.value;
 if(backend==='wasm'&&model==='kotoba')throw Error('CPUでは Whisper Tiny・Base・Small のいずれかを選んでください。');
 if(!measure&&state.model&&state.model!==model){
  if(!window.confirm('別のモデルで文字起こしをやり直します。保存したカットは残りますが、前の文字起こしと未採用の候補を消します。続けますか？'))return;
  Object.assign(state,{model:null,firstAt:0,secondAt:0,base:[],groups:[],secondary:[],suggestions:[],plan:null,detectInfo:null});
  await store();paint();
 }
 loadSegments(!measure);
 const started=performance.now(),end=measure?Math.min(30,info.durationSeconds):info.durationSeconds;
 const firstSize=5;
 let asr=null,capped=0;
 const stop=()=>asr?.close();
 signal.addEventListener('abort',stop,{once:true});
 const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
 const closeAsr=async()=>{
  const w=asr;if(!w)return;
  if(!signal.aborted&&w.dispose){
   let timer;
   try{await Promise.race([w.dispose(),new Promise(resolve=>{timer=setTimeout(resolve,750);})]);}
   catch{}finally{clearTimeout(timer);}
  }
  w.close();asr=null;
  if(!signal.aborted)await delay(160);
 };
 async function one(pcm,{phase,chunk,totalChunks,a,b,pad=0,pass=1}){
  safeSignal();
  let memory={wasmBytes:null,jsHeapBytes:null},stage='モデル読込',lastRecord='';
  const record=()=>{
   const running=stage===phase;
   const e={chunk,totalChunks,...memory,
    estimatedBytes:running?Math.round((b-a+pad*2)*16000*4):modelBytes[model],
    detail:('Whisper '+model+'。')+(running?'音声入力：':'モデルの保存サイズ。対象区間：')+fmt(a)+'〜'+fmt(b)};
   const label=stage+' '+backendLabel(backend);
   const stamp=JSON.stringify([label,e]);if(stamp===lastRecord)return;
   lastRecord=stamp;journal.record(label,e);
   nodes.memory.hidden=false;nodes.memory.textContent=memoryText(e)+' Safari全体・GPUの使用量ではありません。';
  };
  try{
   record();note('保存済みのモデルを開いています。区間 '+chunk+'／'+totalChunks);
   asr=await getAsr(model,backend,p=>{
    if(p?.phase==='memory'){
     memory={wasmBytes:p.wasmBytes??memory.wasmBytes,jsHeapBytes:p.jsHeapBytes??memory.jsHeapBytes};
     record();
    }else if(p?.phase==='prepare'&&(p.status==='runtime'||p.status==='session')){
     stage=p.status==='runtime'?'文字起こしエンジンを開く':'モデル読込';record();
    }
   });
   await asr.init({model,backend,allowDownload:false});safeSignal();
   stage=phase;record();
   note(phase+'　区間 '+chunk+'／'+totalChunks+'（'+fmt(a)+'〜'+fmt(b)+'）');
   const packet=await asr.infer(await readMono16(pcm,a,b,pad),{start:a-pad,pass,transfer:true,memorySafe:true});
   safeSignal();stage='モデルとメモリを解放';record();return packet;
  }finally{await closeAsr();}
 }
 async function smallSegments(pcm,opts){
  const {phase,chunk,totalChunks,a,b,pad=0,pass=1}=opts;
  const packets=[];
  const run=async(l,r,depth=0)=>{
   const q=await one(pcm,{phase,chunk,totalChunks,a:l,b:r,pad,pass});
   if(q.tokenBudgetReached&&depth<2&&r-l>=2.5){
    const m=Math.round((l+r)*8000)/16000;await run(l,m,depth+1);await run(m,r,depth+1);
   }else{
    if(q.tokenBudgetReached)capped++;
    packets.push({...q,words:rowsAt(q,l-pad,r+pad)});
   }
  };
  for(let p=a;p<b-.00001;){
   const edge=Math.min(b,p+firstSize);
   await run(p,edge);p=edge;
  }
  const text=packets.map(p=>p.text||'').join('');
  return {text,words:packets.flatMap(p=>p.words),annotationOnly:bracketOnly(text)||(packets.length>0&&packets.every(p=>p.annotationOnly))};
 }
 try{
  const pcm=await monoOnDisk(end,signal);
  if(measure){
   let preview=[],k=0;
   for(let a=0;a<end-.00001;){
    const b=Math.min(end,a+firstSize);
    const packet=await smallSegments(pcm,{phase:'30秒テストの文字起こし',chunk:++k,totalChunks:Math.ceil(end/firstSize),a,b});
    safeSignal();addSegment({label:'30秒テスト',pass:1,start:a,end:b,text:packet.text,annotationOnly:packet.annotationOnly});preview.push(String(packet.text||''));a=b;progress(.24+.76*b/end);
   }
   const elapsed=((performance.now()-started)/1000).toFixed(1);
   nodes.measurement.hidden=false;nodes.measurement.textContent='最初の'+fmt(end)+'のテスト結果：'+(preview.join(' ').trim()||'文字は検出されませんでした。');
   note('30秒テスト完了：'+elapsed+'秒。'+backendLabel(backend)+'。音声準備とモデル読込を含みます。'+(capped?' 上限に達した区間は聞き直してください。':''));return;
  }
  for(let a=state.firstAt;a<end-.00001;){
   safeSignal();const b=Math.min(end,a+firstSize);
   const packet=await smallSegments(pcm,{phase:'1回目の文字起こし',chunk:state.base.length+1,totalChunks:state.base.length+Math.ceil((end-a)/firstSize),a,b});
   safeSignal();state.model=model;state.base.push({start:a,end:b,text:packet.text,words:packet.words});
   addSegment({label:'1回目',pass:1,start:a,end:b,text:packet.text,annotationOnly:packet.annotationOnly});
   state.firstAt=b;a=b;await store();progress(.24+.37*b/end);
  }
  if(!state.plan){
   // Release GPU and its tensors before preparing the Python worker.
   await closeAsr();
   journal.record('声のまとまりを調べる');
   note('声のまとまりを調べています。');
   const det=await import('./detect.mjs');
   state.plan=await det.planSpeech({analysis:analysis(),originalWords:state.base.flatMap(g=>g.words),signal});
   state.secondary=[];state.secondAt=0;await store();
  }
  const {groups,work,voice,quiet}=state.plan;
  for(let k=state.secondAt;k<work.length;k++){
   safeSignal();
   const [i,j,s,z,a,b]=work[k],pad=.7;
   const packet=await smallSegments(pcm,{phase:'2回目の文字起こし',chunk:k+1,totalChunks:work.length,a,b,pad,pass:2});
   safeSignal();state.secondary.push({i,j,s,z,text:packet.text,words:packet.words});
   addSegment({label:'2回目',pass:2,start:s,end:z,text:packet.text,annotationOnly:packet.annotationOnly});
   state.secondAt=k+1;await store();progress(.61+.39*state.secondAt/Math.max(1,work.length));
  }
  await closeAsr();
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
  note('文字起こしが終わりました。'+(capped?'上限に達した区間は聞き直してください。':'「言い直し候補を探す」へ進めます。'));paint();
 }finally{signal.removeEventListener('abort',stop);await closeAsr();}
}
nodes.transcribe.onclick=()=>void task(signal=>logTask(signal,()=>transcribe(signal)));
nodes.measure.onclick=()=>void task(signal=>logTask(signal,()=>transcribe(signal,true)));
nodes.audioCheck.onclick=()=>void task(signal=>logTask(signal,async()=>{
 if(!input)return;
 releasePreview();clearAudioCheck();
 const pcm=await monoOnDisk(Math.min(10,info.durationSeconds),signal);
 const check=await makeAudioCheck(pcm,10);
 safeSignal();audioURL=URL.createObjectURL(check.sound);
 nodes.extracted.src=audioURL;nodes.extracted.hidden=false;
 const level=n=>n.toFixed(5)+(n>0?'（'+(20*Math.log10(n)).toFixed(1)+' dBFS）':'');
 nodes.audioStats.textContent=fmt(check.seconds)+' ／ 最大値 '+level(check.peak)+' ／ RMS '+level(check.rms)+' ／ 非ゼロ率 '+(100*check.nonzero).toFixed(1)+'%';
 nodes.audioStats.hidden=false;
 note('文字起こしに渡す音声です。自動で再生されなければ再生ボタンを押してください。');
 void nodes.extracted.play().catch(()=>{});
}));
nodes.redo.onclick=()=>void task(async signal=>{
 if(!input||!state?.base?.length||!window.confirm('この動画の文字起こしと未採用の候補をやり直します。保存したカットは残ります。続けますか？'))return;
 Object.assign(state,{model:null,firstAt:0,secondAt:0,base:[],groups:[],secondary:[],suggestions:[],plan:null,detectInfo:null});
 await store();paint();loadSegments(false);
 await logTask(signal,()=>transcribe(signal));
});
nodes.find.onclick=()=>void task(async signal=>{
 note('第12版の判定処理を端末内で実行しています…');progress(.25);
 const mod=await import('./detect.mjs');
 releasePreview();const pcm=await decodeToDisk(signal),a=analysis();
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
 releasePreview();
 const merged=ranges(state.cuts.map(cutSeconds));
 const keep=[];let a=0;
 for(const [l,h] of merged){if(l>a+.0001)keep.push([a,Math.min(l,info.durationSeconds)]);a=Math.max(a,h);}
 if(a<info.durationSeconds-.0001)keep.push([a,info.durationSeconds]);
 if(!keep.length)throw Error('残すところがありません。');
 clearOutput();
 note('残す映像と元の音声を調べています…');
 const {inspectRemuxPlan,remuxMov,inspectExportAudio}=await import('./remux.mjs');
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
 // Export does not allocate decoded audio or depend on AudioEncoder.
 if(estimate?.quota&&estimate.quota-(estimate.usage||0)<plan.videoBytes+plan.audioBytes+16_000_000)
  throw Error('空き容量が足りません。このiPadの空き容量を増やしてから試してください。');
 const title=input.name.replace(/\.[A-Za-z0-9]+$/,'').replace(/[\\/:]/g,'_').slice(0,95);
 const name=title+'_間カット_MOV再構成.mov';
 let handle, stream;
 try{
  safeSignal();
  note(plan.sourceHasAudio?'映像と元のAAC音声を、そのままコピーしています。':'元動画に音声がありません。映像だけをコピーしています。');
  ({handle,stream}=await writer(df,name));
  await remuxMov(input,keep,stream,{signal,onProgress:progress});
 }catch(e){await stream?.abort(e).catch(()=>{});throw e;}
 const written=await handle.getFile();
 const audio=await inspectExportAudio(written,{signal});
 if(audio.hasAudio!==plan.sourceHasAudio)throw Error('書き出した動画の音声トラックが元動画と一致しないため、保存ボタンを表示しません。');
 exportAudioSeconds=audio.hasAudio?Math.min(10,audio.durationSeconds):0;
 nodes.exportAudioInfo.textContent=audio.hasAudio
   ?'音声トラック：あり（AAC） ／ 再生時間：'+fmt(audio.durationSeconds)+' ／ サンプル数：'+audio.samples.toLocaleString('ja-JP')+'（AACパケット）'
   :'音声トラック：なし（元動画にもありません） ／ 再生時間：0秒 ／ サンプル数：0';
 nodes.exportAudioInfo.hidden=false;
 output=new File([written],written.name,{type:'video/quicktime'});
 downloadable=URL.createObjectURL(output);
 nodes.download.href=downloadable;nodes.download.download=name;nodes.download.hidden=false;
 note(audio.hasAudio?'書き出しました。保存する前に「書き出し結果の音声を聞く」で確認できます。':'音声のない元動画から、映像だけを書き出しました。');
});
nodes.exportListen.onclick=()=>{
 if(!downloadable||!exportAudioSeconds)return;
 releasePreview();nodes.extracted.pause();
 nodes.exportAudio.hidden=false;
 // Playback reads the actual output stored on the iPad, not input PCM.
 const player=nodes.exportAudio;
 player.src=downloadable;
 void player.play().catch(e=>{
  if(e.name==='NotAllowedError')note('音声プレーヤーの再生ボタンを押してください。');
  else if(e.name!=='AbortError')note('この画面では再生できません。「ファイル」に保存して音を確認してください。');
 });
};
nodes.exportAudio.addEventListener('timeupdate',()=>{
 const p=nodes.exportAudio;
 if(exportAudioSeconds&&p.currentTime>=exportAudioSeconds&&!p.paused)p.pause();
});
nodes.exportAudio.addEventListener('error',()=>{
 if(exportAudioSeconds)note('この画面では再生できません。「ファイル」に保存して音を確認してください。');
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
