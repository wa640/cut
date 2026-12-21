import {paddedRegion,ownedPrimary,sparsePrimaryRegions,repairPrimary,primaryBlocks,anchorLeading,seamOverlap,compactRepeats,corroboratedSingleton} from './primary-context.mjs';
import {morphSpans,connectorRetakes,fitMorphCut,splitMorphs,wholeExportKeeps,orphanMorphKeeps} from './morph-cuts.mjs';
import {insertTranscriptExtras} from './primary-transcript.mjs';
import {repeatedStarts} from './repeated-start.mjs';
import {coverageMarkers,boundedSecond,estimateVoice,coverageWindows,ownWindowWords,spanOverlap} from './coverage.mjs';
import {voiceSweep,fillCoverage} from './coverage-flow.mjs';
import {independentSecond} from './reazon-time.mjs';
import {repairShortKeeps,makeQuietCheck,invertRanges,mergeKeeps,isShortKeep,expandKeep,shortKeepSummary} from './short-keeps.mjs';
import {mountTextEdit} from './text-edit.mjs';
import {createCutPreview} from './cut-preview.mjs';
import {combineLayers,migrateLayers} from './auto-layers.mjs';
import {buildAutoCuts,buildSilenceCuts,quietBoundary} from './auto-plan.mjs';
import {transcriptTokens,subtractCuts,markTokens} from './edit-state.mjs';
import {inspectMov} from './mov.mjs';
import {inspectAudio,decodeWindow,waveform,mono16,readMono16} from './audio.mjs';
import {read,save,fingerprint,localFolder,writer} from './persistence.mjs';
import {pcmStore} from './pcmstore.mjs';
import {createJournal} from './diagnostic.mjs';
import {buildSpeechGate,planContextWindows,collectContextWords} from './speech-gate.mjs';
import {makeAudioCheck,bracketOnly,repeatedBrackets} from './audio-check.mjs';

const $=id=>document.getElementById(id);
const nodes=Object.fromEntries(['cap','file','current','preview','model','modelType','transcribe','cancel','job','progress','find','full','fullText','suggestions','lines','from','to','cut','undo','cuts','export','share','download','offline','measure','measurement','interrupted','previewLoad','backend','memory','audioCheck','extracted','audioStats','speechWarn','segmentBox','segmentCount','segments','redo','exportListen','exportAudio','exportAudioInfo'].map(id=>[id,$(id)]));
let input=null, key='', info=null, df=null, state=null, active=null, playback=null, output=null, downloadable=null, undo=[], offlineReady=false;
let rows=[],audioURL=null,exportAudioSeconds=0,redoStack=[],sharingOutput=null;
const autoCut=$('autoCut'),autoSummary=$('autoSummary'),keepGap=$('keepGap'),redoEdit=$('redoEdit'),clearSpeech=$('clearSpeech'),clearSilence=$('clearSilence'),silenceCut=$('silenceCut'),remainingOnly=$('remainingOnly');
let layerFrameGrid=null;
const seamPanel=$('seamPanel'),seamVideo=$('seamVideo'),seamStatus=$('seamStatus');
const keepRecordingDate=$('keepRecordingDate');
const EXPORT_DATE_PREF='silencecut-keep-recording-date';
try{keepRecordingDate.checked=localStorage.getItem(EXPORT_DATE_PREF)==='1';}catch{}
keepRecordingDate.onchange=()=>{try{localStorage.setItem(EXPORT_DATE_PREF,keepRecordingDate.checked?'1':'0');}catch{}};
const seam=createCutPreview(seamVideo,{onStatus:text=>{seamStatus.textContent=text;}});
function closeSeam(){seam.close();if(seamPanel.open)seamPanel.close();}
$('closeSeam').onclick=closeSeam;seamPanel.addEventListener('close',()=>{if(!seamPanel.open)seam.close();});
const whyDialog=$('whyDialog'),whyText=$('whyText'),voiceCoverage=$('voiceCoverage'),prepareVoiceBase=$('prepareVoiceBase');
let whyWord=null;
$('whyClose').onclick=()=>whyDialog.close();
$('whyListen').onclick=()=>{const item=whyWord;whyDialog.close();if(item)(item.untranscribed||item.reviewHint?listenOriginal:playSeam)(item);};
const editor=mountTextEdit($('touchText'),{onEdit:(items,remove)=>void task(()=>editWords(items,remove)),onPreview:playSeam,
 onHold(t){
  if(t.untranscribed||t.reviewHint){listenOriginal(t);return;}
  if(!t.reviewHint&&(!t.cut||t.level!=='review')){playSeam(t);return;}
  whyWord=t;whyText.textContent=(t.reason||t.reasons?.join('。')||'文字起こしや区切りの確かさが低い候補です。')+'。';
  if(!whyDialog.open)whyDialog.showModal();
 }});

let currentTokens=[],baseTokenRows=null,tokenCache=[];

function clearOutput(){
 closeSeam();if(whyDialog.open)whyDialog.close();
 resetExportStatus();
 output=null;exportAudioSeconds=0;$('exportCompare').replaceChildren();
 nodes.exportAudio.pause();nodes.exportAudio.removeAttribute('src');nodes.exportAudio.load();
 nodes.exportAudio.hidden=true;nodes.exportAudioInfo.hidden=true;$('exportFormat').hidden=true;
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
 const latest=rows.findLast(x=>x.annotationOnly||x.text?.trim());
 nodes.speechWarn.hidden=!latest||!repeatedBrackets(rows.filter(x=>x.pass===latest.pass));
 nodes.speechWarn.textContent='括弧だけの文字が続きました。音声が正しく読めていない可能性があります。「取り出した音声を聞く」で確認してください。音声が聞こえる場合は、モデルが声を読み違えた可能性もあります。';
}
function segmentLine(row){
 const t=document.createElement('li');
 t.textContent=row.label+' '+fmt(row.start)+'〜'+fmt(row.end)+'：'+(row.text?.trim()||'（文字なし）')+(row.needsReview?' ［要確認］':'');
 return t;
}
function loadSegments(showSaved){
 rows=showSaved&&state?[...state.base.map(q=>({start:q.start,end:q.end,text:q.text,label:'1回目',pass:1,needsReview:q.needsReview})),
  ...(state.secondaryDisplay||state.secondary||[]).map(q=>({start:q.s,end:q.z,text:q.text,label:'2回目',pass:2,needsReview:q.needsReview}))]:[];
 nodes.segments.replaceChildren(...rows.map(segmentLine));
 nodes.segmentBox.open=!!rows.length;paintSegmentStatus();
}
function addSegment(row){
 rows.push(row);nodes.segments.append(segmentLine(row));nodes.segmentBox.open=true;paintSegmentStatus();
}
const journal=createJournal();
const ASR_REVISION=8,ASR_PREF='silencecut-ipad-v8';
const priorJob=journal.interrupted();
const recovery=$('recovery'),reselect=$('reselect');
reselect.onclick=()=>nodes.file.click();
const recoveredGPU=/GPU（WebGPU）/.test(priorJob?.phase??'');
const lastAsrEvent=priorJob?.events?.at(-1);
const recoveryModel=(lastAsrEvent?.model==='reazon'||lastAsrEvent?.detail?.includes('ReazonSpeech'))?'reazon':
  (lastAsrEvent?.model==='small'||lastAsrEvent?.detail?.includes('Whisper small'))?'small':null;
const smallOrReazon=m=>m==='small'||m==='reazon';
const modelName=m=>m==='reazon'?'ReazonSpeech':m==='small'?'Small':m==='basegap'?'声の再確認用Base':'Whisper '+m;
let resumeShown=false;
function sameInterruptedFile(file,fingerprintKey,duration){
 const old=priorJob?.video;
 return recoveryModel&&!resumeShown&&!!old&&(old.fingerprint?old.fingerprint===fingerprintKey:
   old.name===file.name&&old.size===file.size&&Math.abs(duration-(old.duration??-1))<.02);
}
const backendNote=$('backendNote');
function explainBackend(text){backendNote.textContent=text;backendNote.hidden=!text;}
try{
 const backend=localStorage.getItem(ASR_PREF+'-backend');
 const model=localStorage.getItem(ASR_PREF+'-model');
 if(['tiny','base','small','kotoba','reazon'].includes(model))nodes.modelType.value=model;
 if(['webgpu','wasm'].includes(backend))nodes.backend.value=backend;
}catch{}
if(!navigator.gpu||recoveredGPU||recoveryModel)nodes.backend.value='wasm';
if(recoveryModel){nodes.modelType.value='base';explainBackend(modelName(recoveryModel)+'で処理中にページが止まったため、Base＋CPUを選びました。');}
else if(recoveredGPU)explainBackend('前回はGPUで処理中にページが止まりました。続きから始めるとCPUで再開します。');
const backendLabel=b=>b==='wasm'?'CPU（WASM）':'GPU（WebGPU）';
const modelBytes={tiny:98514970,base:145200000,small:190085487,kotoba:537587006,reazon:169180699,basegap:59707625};
const sizeText=n=>!Number.isFinite(n)?'不明':n>=1e9?(n/1e9).toFixed(2)+' GB':(n/1e6).toFixed(2)+' MB';
const videoMeta=()=>({name:input?.name,size:input?.size,duration:info?.durationSeconds,fingerprint:key});
function memoryText(e,history=[]){
 const mib=n=>(n/1048576).toFixed(1)+' MiB';
 const last=e?.wasmBytes==null?history.findLast(x=>x.wasmBytes!=null):null;
 return 'WASM確保枠：'+(e?.wasmBytes==null?(last?'この段階は未取得（直前 '+mib(last.wasmBytes)+'）':'未取得'):mib(e.wasmBytes))+
  (e?.jsHeapBytes==null?'':'。JSヒープ：'+mib(e.jsHeapBytes))+'。';
}
function showInterrupted(entry){
 if(!entry)return;
 recovery.hidden=false;
 const {video,phase,events}=entry,e=events.at(-1);
 nodes.interrupted.hidden=false;
 nodes.interrupted.textContent='前回は「'+(phase||'開始処理')+'」の途中で止まりました。原因は未確定です。'+
  (video.name?' 前回の動画：'+video.name+' ／ '+sizeText(video.size)+' ／ '+(video.duration==null?'長さ不明':fmt(video.duration))+'。':'')+
  (e?.chunk?' 区間 '+e.chunk+(e.totalChunks?'／'+e.totalChunks:'')+'。':'')+
  (e?.estimatedBytes==null?'':' その段階の目安：'+sizeText(e.estimatedBytes)+'。')+
  (e?.detail?' '+e.detail:'')+' '+memoryText(e,events)+' Safari全体・GPUの使用量ではありません。';
}
showInterrupted(priorJob);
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
  'おすすめはWhisper Base＋CPUです。モデルの準備と動画の選択を先にしてください。';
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
 const busy=!!active;prepareVoiceBase.disabled=busy||!isSecureContext;nodes.file.disabled=busy;reselect.disabled=busy;nodes.modelType.disabled=busy;nodes.model.disabled=busy||!isSecureContext;nodes.backend.disabled=busy;
 nodes.transcribe.disabled=nodes.measure.disabled=busy||!info||typeof AudioDecoder!=='function';
 nodes.previewLoad.disabled=busy||!input;
 nodes.audioCheck.disabled=busy||!input||typeof AudioDecoder!=='function';
 nodes.redo.disabled=busy||!state?.base?.length;
 nodes.find.disabled=busy||!state?.groups?.length;nodes.export.disabled=busy||!info||!(state?.cuts?.length||state?.autoReady);
 autoCut.disabled=silenceCut.disabled=busy||!info||typeof AudioDecoder!=='function';keepGap.disabled=busy;
 redoEdit.disabled=busy||!state||!redoStack.length;clearSpeech.disabled=busy||!state?.autoLayers?.speech.length;clearSilence.disabled=busy||!state?.autoLayers?.silence.length;
 remainingOnly.disabled=busy||!currentTokens.length;nodes.cancel.hidden=!busy;
 nodes.cut.disabled=busy||!info;nodes.undo.disabled=busy||!undo.length;nodes.cancel.disabled=!busy;
 nodes.share.hidden=!output;nodes.share.disabled=busy||!output||sharingOutput===output;
 nodes.exportListen.disabled=busy||!output||!exportAudioSeconds;keepRecordingDate.disabled=busy;
}
refresh();
nodes.backend.onchange=()=>{try{localStorage.setItem(ASR_PREF+'-backend',nodes.backend.value)}catch{}explainBackend('');refresh();};
nodes.modelType.onchange=()=>{try{localStorage.setItem(ASR_PREF+'-model',nodes.modelType.value)}catch{}};

async function task(f){
 if(active)return;
 closeSeam();active=new AbortController();refresh();nodes.progress.hidden=true;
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
nodes.previewLoad.onclick=()=>{closeSeam();if(openPreview())void nodes.preview.play().catch(()=>{});};
function peek(t){
 closeSeam();
 if(!openPreview())return;
 nodes.preview.currentTime=Math.max(0,t-.55);void nodes.preview.play().catch(()=>{});
 nodes.preview.scrollIntoView({block:'nearest',behavior:'smooth'});
}
function listenOriginal(t){
 if(!t||!input||!info||active)return;
 $('seamReason').textContent=t.reason||'元の声を再生します。';$('seamReason').hidden=false;
 releasePreview();nodes.extracted.pause();nodes.exportAudio.pause();
 if(!seamPanel.open)seamPanel.showModal();
 // No cut list for this audition: the voice itself must be heard even
 // if its marker was tapped and is now excluded from the export.
 seam.play(input,[],[t.start,t.end],info.durationSeconds);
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
const cutRecord=(lo,hi,reason,meta)=>[frame(lo),Math.max(frame(lo)+1,frame(hi)),reason,lo,hi,meta];
function historySnapshot(){return structuredClone({cuts:state.cuts,suggestions:state.suggestions,autoMarkers:state.autoMarkers??[],autoKeep:state.autoKeep??[],autoReady:!!state.autoReady,autoLayers:state.autoLayers,autoRuns:state.autoRuns,keepGap:state.keepGap});}
function rememberUndo(){
 if(!state)return;
 invalidateOutput();undo.push(historySnapshot());redoStack=[];
 if(undo.length>40)undo.shift();
}
async function fromHistory(older,newer){
 if(active||!state||!older.length)return;
 const entry=older.pop();newer.push(historySnapshot());
 invalidateOutput();Object.assign(state,entry);keepGap.value=String(state.keepGap??.30);await store();paint();refresh();
}
function playSeam(d){
 if(!input||!info||active||!d)return;
 $('seamReason').hidden=true;$('seamReason').textContent='';
 releasePreview();nodes.extracted.pause();nodes.exportAudio.pause();
 if(!seamPanel.open)seamPanel.showModal();
 seam.play(input,ranges(state.cuts.map(cutSeconds)),[d.start,d.end],info.durationSeconds);
}
async function editWords(items,remove){
 if(!items.length||!state||!input)return;
 const a=items[0],b=items.at(-1),duration=info.durationSeconds;
 const mid=t=>(t.start+t.end)/2;
 let l=a.start,r=b.end;
 if(!a.gap){
  const i=currentTokens.findIndex(t=>t.id===a.id);
  const prev=currentTokens.slice(0,i).findLast(t=>!t.gap);
  l=quietBoundary(audioLevels().rms,l,{min:Math.min(l,prev?mid(prev):0),max:Math.max(l,mid(a)),radius:.15});
 }
 if(!b.gap){
  const i=currentTokens.findIndex(t=>t.id===b.id);
  const next=currentTokens.slice(i+1).find(t=>!t.gap);
  r=quietBoundary(audioLevels().rms,r,{min:Math.min(r,mid(b)),max:Math.max(r,next?mid(next):duration),radius:.15});
 }
 l=Math.max(0,l);r=Math.min(duration,r);
 if(r-l<.015){l=Math.max(0,a.start);r=Math.min(duration,b.end);}
 if(r-l<.015){note('この語の時刻を特定できません。「詳細」で秒数を指定できます。');return;}
 if(remove&&l<=.001&&r>=duration-.001){note('動画全部は削れません。');return;}
 rememberUndo();
 if(remove){
  state.autoKeep=subtractCuts(state.autoKeep||[],l,r,x=>x,(x,y)=>[x,y]);
  state.cuts.push(cutRecord(l,r,'全文で編集',{level:'certain'}));
 }else{
  state.cuts=subtractCuts(state.cuts,l,r,cutSeconds,(x,y,q)=>cutRecord(x,y,q[2],q[5]));
  state.autoKeep=ranges([...(state.autoKeep||[]),[l,r]]);
 }
 await store();paint();note(remove?'選んだ範囲を削りました。':'選んだ範囲を戻しました。');
}
async function resetLayer(layer,signal){
 const next={...state.autoLayers,[layer]:[]};
 const result=await combined(next,signal);
 safeSignal();rememberUndo();
 state.autoLayers=next;state.autoRuns={...state.autoRuns,[layer]:false};
 saveLayerResult(result);await store();paint();
 note((layer==='silence'?'無音カット':'言い直し・フィラーのカット')+'を全部戻しました。他のカットは残っています。');
}
clearSpeech.onclick=()=>void task(signal=>resetLayer('speech',signal));
clearSilence.onclick=()=>void task(signal=>resetLayer('silence',signal));
remainingOnly.onchange=()=>paintEditor();
function paintEditor(){
 if(!state){editor.render([]);return;}
 if(baseTokenRows!==state.base||state.base.length!==tokenCache.baseCount){
  baseTokenRows=state.base;tokenCache=transcriptTokens(state.base,info.durationSeconds,{preserveWords:true});tokenCache.baseCount=state.base.length;
 }
 const coverage=state.voiceCoverage;
 const extra=(coverage?.recovered||[]).map((w,i)=>({...w,id:'rescued16-'+i+'-'+w.start.toFixed(3),
  reviewHint:!!w.filler,reason:w.reason}));
 const markers=coverageMarkers(coverage?.holes,coverage?.acoustic);
 for(const [i,q] of (coverage?.acoustic||[]).entries()){
  const match=markers.findIndex(t=>spanOverlap([t.start,t.end],[q.startSeconds,q.endSeconds])>=.12);
  if(match>=0&&Math.abs(markers[match].start-q.startSeconds)<.15&&Math.abs(markers[match].end-q.endSeconds)<.15)continue;
  markers.push({id:'echo15-'+i,text:'（音が似た言い直し候補）',start:q.startSeconds,end:q.endSeconds,gap:true,reviewHint:true,reason:q.reason});
 }
 currentTokens=markTokens(insertTranscriptExtras(tokenCache,[...extra,...markers]),state.autoMarkers||[],state.cuts,cutSeconds,{preserveOrder:true});
 editor.render(currentTokens,{remainingOnly:remainingOnly.checked});
 voiceCoverage.hidden=!coverage;
 if(coverage){
  const percentage=coverage.ratio==null?'声区間なし':(100*coverage.ratio).toFixed(1)+'%';
  voiceCoverage.textContent='声のうち文字になった割合（推定） '+percentage+' ／ 文字なしの声 '+coverage.holes.length+'か所'
    +(coverage.scanMode==='音量のみ'?' ／ 音量だけで推定':'')
    +(coverage.budget?.timedOut?' ／ 時間上限で読み直しを終了。未確認の声は残す':'')
    +(coverage.budget?.baseNeedsDownload?' ／ Base未準備。必要なら「詳細」から準備できます':'')
    +(coverage.errors?.length?' ／ 一部の読み直しは未完了':'');
 }
 const speech=state.cuts.filter(q=>q[5]?.layer==='speech'),yellow=speech.filter(q=>q[5].level==='review').length;
 const silence=state.cuts.filter(q=>q[5]?.layer==='silence');
 autoSummary.hidden=!state.autoReady;
 autoSummary.textContent='無音：'+silence.length+'区間 ／ 言い直し・フィラー：'+speech.length+'区間（赤 '+(speech.length-yellow)+'・黄色 '+yellow+'）。黄色も削る状態です。';
}
async function addCut(a,b,reason){
 if(!info||!state||active)return;
 const lo=Math.max(0,a),hi=Math.min(info.durationSeconds,b);
 if(!Number.isFinite(lo)||!Number.isFinite(hi)||hi<=lo){note('終了は開始より後にしてください。');return;}
 if(lo<=0&&hi>=info.durationSeconds){note('動画全部を削ることはできません。');return;}
 a=frame(lo);b=Math.max(a+1,frame(hi));
 rememberUndo();state.cuts.push(reason==='手動'?[a,b,reason,lo,hi]:[a,b,reason]);await store();paint();refresh();
}
nodes.cut.onclick=()=>{if(!nodes.from.value||!nodes.to.value){note('開始と終了の秒数を入れてください。');return;}void addCut(Number(nodes.from.value),Number(nodes.to.value),'手動');};
nodes.undo.onclick=()=>void fromHistory(undo,redoStack);
redoEdit.onclick=()=>void fromHistory(redoStack,undo);
function lineView(){
 const groups=state?.base?.filter(x=>x.words?.length||x.text?.trim());
 return groups||[];
}
function paint(){
 if(!state)return;
 paintEditor();
 const cs=ranges(state.cuts);
 nodes.cuts.replaceChildren();
 for(let i=0;i<state.cuts.length;i++){
  const q=state.cuts[i],t=q[2],[lo,hi]=cutSeconds(q);
  const pane=element('div');pane.className='card';
  pane.append(element('span',lo.toFixed(3)+'〜'+hi.toFixed(3)+'秒　'+t));
  const row=element('div');row.className='row';
  row.append(button('前後を聴く',()=>peek(lo)),button('このカットを戻す',async()=>{
   if(active)return;
   rememberUndo();state.cuts.splice(i,1);
   if(q[5]?.auto)state.autoKeep=ranges([...(state.autoKeep||[]),[lo,hi]]);
   await store();paint();refresh();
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
   rememberUndo();s.done='cut';state.cuts.push(cutRecord(s.startSeconds??seconds(s.a),s.endSeconds??seconds(s.b),s.removeText||s.type));await store();paint();refresh();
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
  line.append(element('p',g.words?.map(w=>w.text).join('')||g.text),element('small',fmt(g.start)+(hit?'　カットを含む':'')));
  const row=element('div');row.className='row';
  row.append(button('聴く',()=>peek(g.start)));
  row.append(button('この行を削る',()=>void addCut(g.start,g.end,'文章')));
  line.append(row);nodes.lines.append(line);
 }
 const remaining=currentTokens.filter(t=>!t.cut&&(!t.gap||t.untranscribed)).map(t=>t.text).join('');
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
 info=next;input=file;key=fingerprintKey;state=found?.version===1?found:initState();migrateLayers(state);layerFrameGrid=null;df=await localFolder(key);undo=[];redoStack=[];remainingOnly.checked=false;keepGap.value=String(state.keepGap??.30);
 const hasOldRetries=state.voiceCoverage&&state.voiceCoverage.version!==coverageVersion;
 const hasOldOverlappingText=state.voiceWindowMode==='overlap-v15';
 if(hasOldRetries||hasOldOverlappingText||state.voiceFix&&state.voiceFix.schema!==coverageVersion){
  state.voiceFix={schema:coverageVersion};state.voiceCoverage=null;
  if([3,16,17].includes(state.voiceScan?.version))state.voiceScan.version=coverageVersion;
 }
 if(hasOldRetries||hasOldOverlappingText){
  // Discard v15-generated speech cuts and merged second-pass output. Keep
  // explicit manual choices, legacy native results, and the silence layer.
  state.autoLayers.speech=[];state.autoRuns.speech=false;
  state.cuts=state.cuts.filter(q=>!q[5]?.auto||q[5]?.layer==='silence');
  state.autoMarkers=(state.autoMarkers||[]).filter(x=>x.layer==='silence');
  state.autoReady=!!state.autoRuns.silence;
  state.groups=[];state.suggestions=(state.suggestions||[]).filter(x=>x.done);
  if(hasOldOverlappingText){
   Object.assign(state,{firstAt:0,secondAt:0,base:[],secondary:[],secondaryDisplay:[],plan:null,
    detectInfo:null,voiceWindowMode:null});
  }
  await store();
 }
 const oldVideo=priorJob?.video, sameFingerprint=!!oldVideo?.fingerprint&&oldVideo.fingerprint===fingerprintKey;
 const interruptedCoverage=sameFingerprint&&lastAsrEvent?.phase?.startsWith('取りこぼしを');
 const resumeBase=!interruptedCoverage&&sameInterruptedFile(file,fingerprintKey,next.durationSeconds);
 if(sameFingerprint&&lastAsrEvent?.model==='basegap')state.voiceFix={...state.voiceFix,skipBase:true};
 if(interruptedCoverage&&lastAsrEvent?.model==='reazon')state.voiceFix={...state.voiceFix,skipReazon:true};
 if(sameFingerprint&&lastAsrEvent?.model==='vad')state.voiceForceEnergy=true;
 if(interruptedCoverage){
  resumeShown=true;nodes.modelType.value=state.model||'reazon';await store();
  explainBackend('文字起こし済みの部分は残しました。中断した再確認を飛ばして続けられます。');
 }else if(resumeBase){
  resumeShown=true;
  nodes.modelType.value='base';nodes.backend.value='wasm';
  if(state.asrRevision===ASR_REVISION&&state.model===recoveryModel&&(state.firstAt<next.durationSeconds||!state.groups?.length)){
   state.model='base';state.asrOrigin=recoveryModel;await store();
  }
  explainBackend(modelName(recoveryModel)+'でページが止まりました。「言い直し・フィラーをカット」で保存済みの続きからBase＋CPUで処理します。');
 }else if(state.asrRevision===ASR_REVISION&&state.model&&(state.firstAt<info.durationSeconds||!state.groups?.length))nodes.modelType.value=state.model;
 await save('last',key);
 recovery.hidden=true;
 releasePreview();clearAudioCheck();nodes.measurement.hidden=true;loadSegments(true);
 clearOutput();
 nodes.current.textContent=file.name+' ／ '+sizeText(file.size)+' ／ '+fmt(info.durationSeconds)+(found?' ／ 続きの作業を復元':'');
 note(hasOldRetries||hasOldOverlappingText?'旧版の読み直しと自動の言い直しカットを解除しました。手動と無音カットは残っています。「言い直し・フィラーをカット」で最初の文字起こしからやり直せます。':found?'続きから作業できます。':'元の動画は変更しません。');
 paint();
});
async function getAsr(model,backend=nodes.backend.value,report){
 return (await import('./asr.mjs')).createASR({onProgress:p=>{
  if(report){report(p);return;}
  if(p?.phase==='prepare'&&(p.status==='runtime'||p.status==='session')){
   const phase=p.status==='runtime'?'文字起こしエンジンを開く '+backendLabel(backend):'モデル読込 '+backendLabel(backend);
   journal.record(phase,{estimatedBytes:modelBytes[model],model,detail:modelName(model)+'。モデルの保存サイズの目安。'});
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
 journal.record('モデルの取得と保存',{estimatedBytes:modelBytes[model],model,detail:modelName(model)+'。モデルの保存サイズの目安です。'});
 const asr=await getAsr(model);const stop=()=>asr.close();signal.addEventListener('abort',stop,{once:true});
 try{
  try{await navigator.storage.persist?.();}catch{}
  await asr.init({model,allowDownload:true,prepareOnly:true});safeSignal();
  note('文字起こしモデルを準備しました。');
 }finally{signal.removeEventListener('abort',stop);asr.close();}
}));
prepareVoiceBase.onclick=()=>void task(signal=>logTask(signal,async()=>{
 await readyForAuto(signal,'basegap');
 if(state){if(state.voiceFix)state.voiceFix.skipBase=false;if(state.voiceCoverage?.errors?.length||state.voiceCoverage?.baseSkipped)state.voiceCoverage=null;await store();paint();}
 note('声の再確認用Baseを準備しました。');
}));
const coverageVersion=18;
const PRIMARY_MODE='padded-v18';
function primaryWords(){return state.base.flatMap(g=>g.words||[]);}
// Read-back insertions are for the transcript and hand editing only. The
// ANCHOR12 candidate engine must not use them as evidence for an auto cut.
function combinedWords(){return primaryWords();}
async function scanSpeechCoverage(pcm,end,signal,{ephemeral=false}={}){
 const saved=!ephemeral&&state.voiceScan;
 if(saved?.version===coverageVersion&&Math.abs(saved.end-end)<.00001)return saved;
 const options={pcm,end,rms:state.rms,peaks:state.peaks,signal,onProgress:r=>{
  progress(.24+.07*r.at/r.total);
  if(Number.isFinite(r.wasmBytes))journal.record('声の範囲を調べる',{model:'vad',chunk:Math.ceil(r.at/8),totalChunks:Math.ceil(r.total/8),wasmBytes:r.wasmBytes});
 }};
 note('音量とVADで声の範囲を調べています…');
 journal.record('声の範囲を調べる',{model:'vad',estimatedBytes:3*1024**2});
 let result;
 if(!ephemeral&&state.voiceForceEnergy){
  const voice=estimateVoice({rms:state.rms,peaks:state.peaks,duration:end});
  result={voice,windows:coverageWindows(voice,state.rms,end),mode:'音量のみ'};
 }else result=await voiceSweep(options);
 const scan={version:coverageVersion,end,...result};
 if(!ephemeral){state.voiceScan=scan;await store();}
 return scan;
}
async function finishCoverage(pcm,scan,end,signal,skipReazon,mainMs){
 if(state.voiceCoverage?.version===coverageVersion)return;
 const checkpoint=state.voiceFix??(state.voiceFix={schema:coverageVersion});
 note('声があるのに文字にならなかった区間を調べています…');
 journal.record('声と文字の時刻を照合');
 const results=await fillCoverage({pcm,voice:scan.voice,words:primaryWords(),duration:end,signal,checkpoint,
  scanMode:scan.mode,mainMs,skipBase:!!checkpoint.skipBase,skipReazon:!!skipReazon||!!checkpoint.skipReazon,persist:async()=>{await store();},
  onProgress(e){
   if(e.phase==='download'){note('取りこぼし確認用の無料モデルを端末に保存しています…');return;}
   const detail=modelName(e.model)+'。'+fmt(e.span.l)+'〜'+fmt(e.span.r);
   const phase=e.model==='basegap'?'取りこぼしをBaseで確認':'取りこぼしをReazonSpeechで読み直す';
   journal.record(phase,{model:e.model,chunk:e.at+1,totalChunks:e.total,detail,wasmBytes:e.wasmBytes});
   if(Number.isFinite(e.wasmBytes)){nodes.memory.hidden=false;nodes.memory.textContent=memoryText({wasmBytes:e.wasmBytes});}
   note(phase+' '+(e.at+1)+'／'+e.total);progress(.91+.08*(e.at/Math.max(1,e.total)));
  }});
 safeSignal();
 let acoustic=[],acousticError=false;
 if(results.holes.length&&scan.voice.length>1){
  try{
   journal.record('音の似かたを調べる');note('隣り合う声の似かたを調べています…');
   const {detectAcousticRetakes}=await import('./acoustic-retake.mjs');
   acoustic=await detectAcousticRetakes({
    voice:scan.voice,words:[...primaryWords(),...results.recovered],signal,
    readPcm:(a,b)=>readMono16(pcm,Math.max(0,a),Math.min(end,b))
   });
  }catch(e){if(signal.aborted)throw e;acousticError=true;}
 }
 safeSignal();
 state.voiceCoverage={...results,version:coverageVersion,acoustic,acousticError};
 const protectedHoles=results.initial.holes;
 if(protectedHoles.length&&state.cuts.some(q=>q[5]?.auto&&protectedHoles.some(h=>spanOverlap(cutSeconds(q),[h.start,h.end])>.012))){
  const adjusted=await combined(state.autoLayers,signal);
  safeSignal();invalidateOutput();saveLayerResult(adjusted);
 }
 await store();paint();
}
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
 let model=nodes.modelType.value;
 let backend=smallOrReazon(model)?'wasm':navigator.gpu?nodes.backend.value:'wasm',cpuFallback=false,failedModel=null;
 const useIsolated=()=>model==='reazon'||state.asrOrigin==='reazon'||failedModel==='reazon';
 if(smallOrReazon(model)){
  nodes.backend.value='wasm';
  explainBackend(modelName(model)+'はCPUで実行します。止まった区間からBaseに切り替えます。');
 }
 if(backend==='wasm'&&model==='kotoba')throw Error('CPUでは ReazonSpeechまたはWhisper Tiny・Base・Smallを選んでください。');
 const started=performance.now(),end=measure?Math.min(30,info.durationSeconds):info.durationSeconds;
 let asr=null,capped=0,flagged=0,gate=[],preparedWith=null,doneInWorker=0,asrProgress=null,lastMemory={wasmBytes:null,jsHeapBytes:null};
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
  w.close();asr=null;preparedWith=null;doneInWorker=0;lastMemory={wasmBytes:null,jsHeapBytes:null};
  if(!signal.aborted)await delay(160);
 };
 async function one(pcm,{phase,chunk,totalChunks,a,b,voiced=b-a,pad=0,pass=1}){
  safeSignal();
  let stage=asr?phase:'モデル読込',lastRecord='';
  const record=()=>{
   const running=stage===phase;
   const e={chunk,totalChunks,model,...lastMemory,
    estimatedBytes:running?Math.round((b-a+pad*2)*16000*4):modelBytes[model],
    detail:(modelName(model)+'。')+(running?'音声入力：':'モデルの保存サイズ。対象区間：')+fmt(a)+'〜'+fmt(b)};
   const label=stage+' '+backendLabel(backend);
   const stamp=JSON.stringify([label,e]);if(stamp===lastRecord)return;
   lastRecord=stamp;journal.record(label,e);
   nodes.memory.hidden=false;nodes.memory.textContent=memoryText(e)+' Safari全体・GPUの使用量ではありません。';
  };
  let timer;
  const withTimeout=work=>backend==='webgpu'||smallOrReazon(model)
    ?Promise.race([work,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Object.assign(new Error('文字起こし処理の応答がありませんでした。'),
      {code:backend==='webgpu'?'GPU_TIMEOUT':'ASR_LOCAL_TIMEOUT'})),model==='small'?240000:120000);})]).finally(()=>clearTimeout(timer))
    :work;
  try{
   if(!asr||preparedWith!==model){
    if(asr)await closeAsr();
    record();note('保存済みのモデルを開いています。区間 '+chunk+'／'+totalChunks);
    asr=await getAsr(model,backend,p=>asrProgress?.(p));
    asrProgress=p=>{
     if(p?.phase==='memory'){
      lastMemory={wasmBytes:p.wasmBytes??lastMemory.wasmBytes,jsHeapBytes:p.jsHeapBytes??lastMemory.jsHeapBytes};record();
     }else if(p?.phase==='prepare'&&(p.status==='runtime'||p.status==='session')){
      stage=p.status==='runtime'?'文字起こしエンジンを開く':'モデル読込';record();
     }
    };
    await withTimeout(asr.init({model,backend,allowDownload:false}));safeSignal();preparedWith=model;
   }
   asrProgress=p=>{if(p?.phase==='memory'){
     lastMemory={wasmBytes:p.wasmBytes??lastMemory.wasmBytes,jsHeapBytes:p.jsHeapBytes??lastMemory.jsHeapBytes};record();
   }};
   stage=phase;record();
   note(phase+'　区間 '+chunk+'／'+totalChunks+'（'+fmt(a)+'〜'+fmt(b)+'）');
   const audio=await readMono16(pcm,a,b,pad);
   const packet=await withTimeout(asr.infer(audio,{start:a-pad,pass,transfer:true,memorySafe:true,speechSeconds:voiced}));
   safeSignal();doneInWorker++;
   stage=model==='reazon'?'区間を保存':'モデルとメモリを解放';record();return packet;
  }catch(e){
   if(!signal.aborted&&smallOrReazon(model)&&['ASR_REAZON','ASR_SMALL_LIMIT','ASR_LOCAL_TIMEOUT','ASR_WORKER','ASR_SESSION'].includes(e.code)){
    failedModel=model;
    asr?.close();asr=null;preparedWith=null;doneInWorker=0;lastMemory={wasmBytes:null,jsHeapBytes:null};await delay(250);safeSignal();
    model='base';backend='wasm';
    nodes.modelType.value='base';nodes.backend.value='wasm';
    if(!measure){
     if(state.asrRevision===ASR_REVISION&&state.model===failedModel)state.model='base';
     state.asrOrigin=failedModel;await store();
    }
    explainBackend(modelName(failedModel)+'を続けられなかったため、止まった区間からBase＋CPUに切り替えます。');
    try{await readyForAuto(signal,'base');}
    catch(err){
     if(signal.aborted)throw err;
     throw Error('Baseを準備できませんでした。保存済みの区間は残っています。ネットにつないでBaseを準備して再開してください。詳細：'+msg(err));
    }
    return await one(pcm,{phase,chunk,totalChunks,a,b,voiced,pad,pass});
   }
   if(signal.aborted||backend!=='webgpu'||model==='kotoba'||['MODEL_NEEDED','ASR_SMALL_LIMIT','ASR_JA_PROMPT','NotReadableError','QuotaExceededError','NotFoundError'].includes(e.code||e.name))throw e;
   // Release the failed GPU worker before starting a fresh CPU worker.
   asr?.close();asr=null;await delay(250);safeSignal();
   backend='wasm';cpuFallback=true;nodes.backend.value='wasm';
   explainBackend('GPUで処理できなかったため、止まった区間からCPUで続けています。');
   return await one(pcm,{phase,chunk,totalChunks,a,b,voiced,pad,pass});
  }finally{
   // Sherpa reuses one recognizer across small independent speech blocks.
   // Bound lifetime on Safari; use a new stream for every ASR call.
   if(signal.aborted||model!=='reazon'||doneInWorker>=32||(lastMemory.wasmBytes??0)>=910*1048576)await closeAsr();
  }
 }
 async function contextSegment(pcm,opts){
  const {a,b,pad=0,independent=false}=opts;
  const expansion=model==='reazon'&&(opts.pass??1)===1?paddedRegion(a,b,end):{a,b};
  const q=await one(pcm,{...opts,...expansion});
  if(q.tokenBudgetReached)capped++;
  const review=!!(q.needsReview||q.tokenBudgetReached);
  const isMain=(opts.pass??1)===1&&model==='reazon'&&!opts.repair;
  const source=isMain?anchorLeading(rowsAt(q,expansion.a,expansion.b),expansion.a,opts.ownL??a,opts.tail?.at(-1)):null;
  const owned=isMain
    ?ownedPrimary(source,opts.ownL??a,opts.ownR??b,[],(opts.ownR??b)>=end-.00001)
    :rowsAt(q,independent?a-pad:a,independent?b+pad:b);
  const overlap=isMain?seamOverlap(opts.tail??[],owned,opts.ownL??a):0;
  return {...q,overlap,text:(opts.pass??1)===1&&model==='reazon'&&!opts.repair?owned.map(w=>w.text).join(''):q.text,
   needsReview:review,words:owned.map(w=>review?{...w,needsReview:true,timed:false}:w)};
 }
 try{
  const pcm=await monoOnDisk(end,signal);
  const scan=await scanSpeechCoverage(pcm,end,signal,{ephemeral:measure});
  gate=buildSpeechGate(state.rms,state.peaks,end);

  if(!gate.length){
   const message='声のある区間を見つけられませんでした。「取り出した音声を聞く」で元の音を確認してください。';
   if(measure){nodes.measurement.hidden=false;nodes.measurement.textContent=message;}
   note(message);return false;
  }
  if(!await (await import('./asr.mjs')).cachedASR(model))
   throw Error('このモデルはまだ端末にありません。「初回：無料モデルを準備する」を押してください。');
  if(!measure&&state.base?.length&&(state.model!==model||state.asrRevision!==ASR_REVISION)){
   if(!window.confirm('新しい設定で文字起こしをやり直します。保存したカットは残ります。前の文字起こしと未採用の候補は置き換わります。続けますか？'))return false;
   Object.assign(state,{model:null,firstAt:0,secondAt:0,base:[],groups:[],secondary:[],secondaryDisplay:[],suggestions:[],plan:null,detectInfo:null,asrOrigin:null,primaryRefined18:false,morphSpans18:null,voiceCoverage:null,voiceFix:null,voiceWindowMode:null});
   await store();paint();
  }
  if(!measure&&state.voiceWindowMode!==PRIMARY_MODE){
   // Old saved text may have come from v15 overlap or a fallback engine.
   // Rebuild previously saved ASR once with the owned, padded main path.
   Object.assign(state,{firstAt:0,secondAt:0,base:[],secondary:[],secondaryDisplay:[],groups:[],
    voiceCoverage:null,voiceFix:state.voiceFix?.schema===coverageVersion?state.voiceFix:null,asrOrigin:null,primaryRefined18:false,morphSpans18:null,plan:null,detectInfo:null,voiceWindowMode:PRIMARY_MODE});
   await store();
  }
  loadSegments(!measure);
  const layout=planContextWindows(gate,state.rms,end);
  const windows=layout.map((w,i)=>({...w,ownL:i?(layout[i-1].b+w.a)/2:0,
    ownR:i+1<layout.length?(w.b+layout[i+1].a)/2:end}));
  let tail=primaryWords().slice(-12);
  if(measure){
   const preview=[];
   for(const [k,w] of windows.entries()){
    const packet=await contextSegment(pcm,{...w,phase:'30秒テストの文字起こし',chunk:k+1,totalChunks:windows.length});
    safeSignal();addSegment({label:'30秒テスト',pass:1,start:w.a,end:w.b,text:packet.text,needsReview:packet.needsReview,annotationOnly:packet.annotationOnly});preview.push(packet.text||'');progress(.24+.76*w.b/end);
   }
   const elapsed=((performance.now()-started)/1000).toFixed(1);
   nodes.measurement.hidden=false;nodes.measurement.textContent='最初の'+fmt(end)+'のテスト結果：'+(preview.join(' ').trim()||'文字は検出されませんでした。');
   note('30秒テスト完了：'+elapsed+'秒。'+backendLabel(backend)+'。音声準備とモデル読込を含みます。'+(capped||flagged?' 不安定な区間は聞き直してください。':''));
   if(failedModel)explainBackend(modelName(failedModel)+'が止まった区間から、Base＋CPUで続けて完了しました。');
   else if(cpuFallback)explainBackend('GPUからCPUに切り替えて完了しました。');return;
  }
  for(const [k,w] of windows.entries()){
   safeSignal();if(w.b<=state.firstAt+.00001)continue;
   const packet=await contextSegment(pcm,{...w,tail,phase:'1回目の文字起こし',chunk:k+1,totalChunks:windows.length});
   safeSignal();state.model=model;state.asrRevision=ASR_REVISION;
   if(packet.overlap&&state.base.at(-1)?.words?.length>=packet.overlap){
    const left=state.base.at(-1);left.words=left.words.slice(0,-packet.overlap);left.text=left.words.map(w=>w.text).join('');
    tail=tail.slice(0,-packet.overlap);
   }
   tail=[...tail,...packet.words].slice(-12);
   state.base.push({start:w.a,end:w.b,text:packet.text,words:packet.words,needsReview:packet.needsReview});
   addSegment({label:'1回目',pass:1,start:w.a,end:w.b,text:packet.text,needsReview:packet.needsReview,annotationOnly:packet.annotationOnly});
   state.firstAt=w.b;await store();progress(.31+.30*w.b/end);
  }
  state.firstAt=end;
  if(model==='reazon'&&!state.primaryRefined18&&!measure){
   const initialWords=primaryWords();
   const missing=sparsePrimaryRegions(scan.voice,initialWords,end).map(([a,b])=>{
    const lead=scan.voice.findLast(v=>v[1]<=a+.006&&v[0]<a-.13);
    if(lead&&lead[1]-lead[0]<.43&&a-lead[1]<=.26&&
       !initialWords.some(w=>(w.start+w.end)*.5>=lead[0]-.08&&(w.start+w.end)*.5<=lead[1]+.08))a=lead[0];
    return {span:[a,b],head:false};
   });
   const edges=windows.flatMap((w,i)=>{
    if(!i||w.a-windows[i-1].b<.45)return [];
    const first=scan.voice.find(v=>v[1]>w.a&&v[0]>=w.a-.16&&v[0]<=w.a+.55);
    if(!first||first[1]-first[0]<.72)return [];
    return [{span:first,head:true}];
   });
   const briefHeads=scan.voice.flatMap(([a,b],i)=>{
    const prior=scan.voice[i-1],next=scan.voice[i+1];
    if(!prior||!next||b-a<.14||b-a>.34||a-prior[1]<.62||next[0]-b>.85||
       initialWords.some(w=>(w.start+w.end)*.5>=a-.14&&(w.start+w.end)*.5<=b+.12))return [];
    if(!initialWords.some(w=>(w.start+w.end)*.5>=next[0]-.19&&(w.start+w.end)*.5<=next[0]+.45))return [];
    if(missing.some(x=>x.span[0]<=b&&x.span[1]>=a))return [];
    return [{span:[a,next[1]],head:true,briefStart:Math.max(0,prior[0]-.12)}];
   }).slice(0,Math.max(1,Math.ceil(end/86)));
   const islands=[...edges,...missing,...briefHeads];
   let full=primaryWords();
   for(const [i,{span,head,briefStart}] of islands.entries()){
    const [a,b]=span,previous=scan.voice.findLast(v=>v[1]<=a+.006&&v[0]<a-.2);
    const weakLead=!previous||a-previous[1]>.19;
    const shadow={a:briefStart??Math.max(0,a-(head?.72:1.16)),b:Math.min(end,b+(briefStart!=null?.28:head?.10:3.18))};
    const q=await contextSegment(pcm,{...shadow,phase:'最初の文字起こしの抜けを照合',chunk:i+1,totalChunks:islands.length,repair:true});
    safeSignal();if(!q.needsReview&&model==='reazon')full=repairPrimary(full,q.words,span,{head,weakLead});
   }
   const compact=compactRepeats(full).slice(0,Math.max(1,Math.ceil(end/90)));
   for(const [i,hit] of compact.entries()){
    const opts={phase:'文字のつなぎを照合',chunk:i+1,totalChunks:compact.length,repair:true};
    let single=0;
    for(const [lo,hi] of [[1.80,1.85],[.80,1.95],[1.18,1.91]]){
     const probe=await contextSegment(pcm,{...opts,a:Math.max(0,hit.start-lo),b:Math.min(end,hit.end+hi)});
     safeSignal();
     if(!probe.needsReview&&corroboratedSingleton(hit,probe))single++;
     if(single>=2){hit.proven=true;break;}
    }
   }
   for(const hit of compact.toReversed())if(hit.proven)full.splice(hit.i,hit.n);
   if(full.length)state.base=primaryBlocks(state.base,full,end);
   state.primaryRefined18=true;await store();loadSegments(true);
  }
  if(!state.plan){
   await closeAsr();
   journal.record('声のまとまりを調べる');
   note('声のまとまりを調べています。');
   const det=await import('./detect.mjs');
   state.plan={...await det.planSpeech({analysis:analysis(),originalWords:combinedWords().filter(w=>!w.needsReview),signal}),
    method:useIsolated()?'blocks-v15':'context-v8'};
   state.secondary=[];state.secondaryDisplay=[];state.secondAt=0;await store();
  }
  const {groups,work,voice,quiet}=state.plan;
  const bounded=state.plan.method==='blocks-v15',isolated=bounded||state.plan.method==='blocks-v1';
  const second=isolated?(bounded?boundedSecond(independentSecond(work,end),end,state.rms):independentSecond(work,end)):work.length?planContextWindows(gate,state.rms,end,{target:12}):[];
  for(let k=state.secondAt;k<second.length;k++){
   safeSignal();
   const w=second[k];
   const packet=await contextSegment(pcm,{...w,phase:'2回目の文字起こし',chunk:k+1,totalChunks:second.length,
    pad:isolated?w.pad:Math.min(.35,Math.max(0,(25-w.b+w.a)/2)),pass:2,independent:isolated});
   safeSignal();
   if(isolated){
    const picked=Number.isFinite(w.l)?ownWindowWords(packet.words,w,state.secondary.at(-1)?.words?.slice(-12)??[]):packet.words;
    state.secondary.push({i:w.i,j:w.j,inner:w.inner,s:w.s,z:w.z,words:picked,text:Number.isFinite(w.l)?picked.map(x=>x.text).join(''):packet.text,needsReview:packet.needsReview});
   }
   else state.secondary.push(...collectContextWords(work,packet.words,w.a,w.b,packet.needsReview));
   state.secondaryDisplay.push({s:w.a,z:w.b,text:packet.text,needsReview:packet.needsReview});
   addSegment({label:'2回目',pass:2,start:w.a,end:w.b,text:packet.text,needsReview:packet.needsReview,annotationOnly:packet.annotationOnly});
   state.secondAt=k+1;await store();progress(.61+.39*state.secondAt/Math.max(1,second.length));
  }
  await closeAsr();
  const offsets=[];
  for(const q of state.secondary){
   if(q.needsReview||q.j!==0||q.inner>0||q.z-q.s<=.25||q.z-q.s>=8)continue;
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
  await finishCoverage(pcm,scan,end,signal,failedModel==='reazon'||state.asrOrigin==='reazon',performance.now()-started);
  note('文字起こしが終わりました。'+(capped||flagged?'不安定な区間は聞き直してください。':'「言い直し候補を探す」へ進めます。'));
 if(failedModel)explainBackend(modelName(failedModel)+'が止まった区間から、Base＋CPUで続けて完了しました。');
   else if(cpuFallback)explainBackend('GPUからCPUに切り替えて完了しました。');paint();return true;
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
 if(!input||!state?.base?.length)return;
 if(!await (await import('./asr.mjs')).cachedASR(nodes.modelType.value))throw Error('先に「初回：無料モデルを準備する」を押してください。');
 if(!window.confirm('この動画の文字起こしと未採用の候補をやり直します。保存したカットは残ります。続けますか？'))return;
 Object.assign(state,{model:null,firstAt:0,secondAt:0,base:[],groups:[],secondary:[],secondaryDisplay:[],suggestions:[],plan:null,detectInfo:null,asrOrigin:null,primaryRefined18:false,morphSpans18:null,voiceCoverage:null,voiceFix:null,voiceWindowMode:null});
 await store();paint();loadSegments(false);
 await logTask(signal,()=>transcribe(signal));
});
function audioLevels(){
 const duration=info?.durationSeconds??Infinity;
 if(state?.monoAt>=duration-.00001&&state.rms?.length>=Math.floor(duration/.02))return state;
 return state?.volumeScan??state??{rms:[],peaks:[]};
}
function remainingAudio(){
 const {rms,peaks}=audioLevels();
 const quiet=makeQuietCheck(rms,peaks||[],{noAudio:!info.tracks?.some(t=>t.type==='soun')});
 return span=>!(state.voiceCoverage?.holes||[]).some(q=>spanOverlap(span,[q.start,q.end])>.012)&&quiet(span);
}
async function scanVolume(signal){
 const duration=info.durationSeconds,existing=audioLevels();
 if(existing.rms?.length>=Math.floor(duration/.02)&&
    (existing===state?state.monoAt>=duration-.00001:existing.duration===duration))return existing;
 if(!info.tracks?.some(t=>t.type==='soun'))return {rms:[],peaks:[]};
 const track=await inspectAudio(input,{signal}),rms=[],peaks=[],step=12;
 for(let a=0;a<duration-.000001;a+=step){
  safeSignal();const b=Math.min(duration,a+step);
  const levels=waveform(await decodeWindow(input,track,a,b,{signal}));
  rms.push(...levels.rms);peaks.push(...levels.peaks);
  progress(.91*b/duration);
 }
 state.volumeScan={duration,rms,peaks};
 return state.volumeScan;
}
async function combined(layers,signal,skipRepair=false){
 const duration=info.durationSeconds;
 const manual=state.cuts.filter(q=>!q[5]?.auto);
 if(!skipRepair&&!layerFrameGrid&&(layers.speech.length||layers.silence.length)){
  try{layerFrameGrid=await (await import('./remux.mjs')).exportFrameGrid(input,{signal});}
  catch(e){
   if(signal.aborted||e?.name==='AbortError')throw e;
   const fps=info.fps||30,count=Math.ceil(duration*fps);
   if(count<2_000_000)layerFrameGrid=Float64Array.from({length:count+1},(_,i)=>Math.min(duration,i/fps));
  }
 }
 const voiceHoles=(state.voiceCoverage?.initial?.holes||state.voiceCoverage?.holes||[]).map(q=>[q.start,q.end]);
 const overrides=[...(state.autoKeep||[]),...(state.suggestions||[]).filter(q=>q.done==='keep').map(q=>[seconds(q.a),seconds(q.b)])];
 const result=combineLayers({manual,layers,overrides,voiceHoles,duration,grid:skipRepair?null:layerFrameGrid,
  isQuiet:remainingAudio(),decode:cutSeconds,encode:cutRecord});
 if(state.morphSpans18?.length){
  result.cuts=result.cuts.flatMap(q=>{
   if(!q[5]?.auto||q[5]?.layer!=='speech'||!splitMorphs([cutSeconds(q)],state.morphSpans18).length)return [q];
   const [start,end]=cutSeconds(q),fix=fitMorphCut({start,end},state.morphSpans18,state.rms,skipRepair?null:layerFrameGrid);
   // Do not grow into an explicit keep. Unsafe clipped pieces stay untouched.
   return fix&&fix.start>=start-1e-6&&fix.end<=end+1e-6?[cutRecord(fix.start,fix.end,q[2],q[5])]:[];
  });
  const speech=result.cuts.filter(q=>q[5]?.auto&&q[5]?.layer==='speech');
  for(const [a,b] of orphanMorphKeeps(speech.map(cutSeconds),state.morphSpans18)){
   const adjacent=speech.filter(q=>Math.abs(cutSeconds(q)[0]-b)<.003||Math.abs(cutSeconds(q)[1]-a)<.003);
   const restore=adjacent.sort((x,y)=>Math.abs(cutSeconds(x)[1]-cutSeconds(x)[0])-Math.abs(cutSeconds(y)[1]-cutSeconds(y)[0]))[0];
   if(restore)result.cuts=result.cuts.filter(q=>q!==restore);
  }
 }
 return result;
}
function saveLayerResult(result){
 state.cuts=result.cuts;state.autoMarkers=result.markers;
 state.autoReady=Object.values(state.autoRuns).some(Boolean);
}
async function applyLayer(layer,auto,signal,gap){
 const duration=info.durationSeconds;
 const entry=auto.filter(q=>Number.isFinite(q.start)&&Number.isFinite(q.end)&&q.start>=0&&q.end<=duration+.00001&&q.end-q.start>=.012)
  .map(q=>cutRecord(q.start,Math.min(q.end,duration),q.label,{auto:true,layer,level:q.level,reason:q.reason,repeatedStart:!!q.repeatedStart}));
 const next={...state.autoLayers,[layer]:entry};
 const result=await combined(next,signal);
 safeSignal();
 const removed=ranges(result.cuts.map(cutSeconds)).reduce((n,[l,r])=>n+r-l,0);
 if(removed>duration-.05&&removed>0)throw Error('ほぼ全体が削られる結果になったため、このカットは追加しませんでした。');
 rememberUndo();
 state.autoLayers=next;state.autoRuns={...state.autoRuns,[layer]:true};
 if(gap!==undefined)state.keepGap=gap;
 saveLayerResult(result);await store();paint();progress(1);
 return result.events.length?' '+shortKeepSummary(result.events)+'。':'';
}
silenceCut.onclick=()=>void task(async signal=>{
 if(!input||!info)return;
 const gap=keepGap.valueAsNumber;
 if(!Number.isFinite(gap)||gap<0||gap>3)throw Error('間を残す長さは0〜3秒で入力してください。');
 if(!info.tracks?.some(t=>t.type==='soun')){note('元動画に音声がないので、映像を削らず残しました。');return;}
 releasePreview();nodes.extracted.pause();note('音量だけを調べています。文字起こしはしません。');
 const {rms,peaks}=await scanVolume(signal);
 const auto=buildSilenceCuts({duration:info.durationSeconds,rms,peaks,fps:info.fps||30,keepGap:gap});
 const result=await applyLayer('silence',auto,signal,gap);
 note((auto.length?'無音カットを適用しました。「（間）」を押すと戻せます。':'短くできる無音は見つかりませんでした。')+result);
});
async function readyForAuto(signal,model=nodes.modelType.value){
 const mod=await import('./asr.mjs');
 if(await mod.cachedASR(model))return;
 note('初回だけ、無料の文字起こしモデルを端末に保存しています…');
 journal.record('モデルの取得と保存',{estimatedBytes:modelBytes[model],model,detail:modelName(model)+'。'});
 const asr=await getAsr(model),stop=()=>asr.close();
 signal.addEventListener('abort',stop,{once:true});
 try{await asr.init({model,prepareOnly:true,allowDownload:true});safeSignal();}
 finally{signal.removeEventListener('abort',stop);asr.close();}
}
autoCut.onclick=()=>void task(signal=>logTask(signal,async()=>{
 if(!input||!info)return;
 const model=nodes.modelType.value;
 const done=state.voiceWindowMode===PRIMARY_MODE&&state.asrRevision===ASR_REVISION&&state.model===model&&state.detectInfo&&state.base?.length&&state.firstAt>=info.durationSeconds-.001&&state.voiceCoverage?.version===coverageVersion;
 if(!done){
  await readyForAuto(signal);
  if(!await transcribe(signal))return;
 }else loadSegments(true);
 safeSignal();
 note('フィラー・言い直し・重複を調べています…');
 journal.record('自動カットの候補を調べる');
 let candidates=[],limited=false,morphs=null;
 if(state.groups?.length){
  try{
   const mod=await import('./detect.mjs'),pcm=await decodeToDisk(signal);
   const found=await mod.detectCandidates({analysis:analysis(),groups:state.groups,
    words:state.groups.flatMap(g=>g.second_words||[]),originalWords:combinedWords(),pcm,signal,info:state.detectInfo,
    onProgress:p=>{if(Number.isFinite(p?.fraction))progress(p.fraction);}});
   candidates=found.candidates||[];
   morphs=morphSpans(primaryWords(),found.morphs);
  }catch(e){
   if(signal.aborted||e.name==='AbortError')throw e;
   limited=true;
  }
 }
 safeSignal();
 // A short Base finding appears as a yellow, kept word for hand review.
 // Do not emit it as an automatic deletion candidate.
 const uncertain=(state.secondary||[]).filter(q=>q.needsReview).map(q=>[frame(q.s),frame(q.z)]);
 const seen=new Map((state.suggestions||[]).filter(q=>q.done==='keep').map(q=>[q.id,q]));
 candidates=candidates.filter(q=>!seen.has(q.id)).map(q=>uncertain.some(r=>intersect(r,[q.a,q.b]))?{
   ...q,confidence:'review',reason:[q.reason,'2回目の文字起こしが不安定だった区間です'].filter(Boolean).join('。')
 }:q);
 const added=repeatCandidates().filter(q=>!seen.has(q.id));
 candidates.push(...added);
 state.morphSpans18=morphs;
 const grid=await (await import('./remux.mjs')).exportFrameGrid(input,{signal});
 layerFrameGrid=grid;
 const complete=connectorRetakes(morphs,state.rms,grid).filter(q=>!(state.autoKeep||[]).some(keep=>intersect(keep,[q.start,q.end])));
 const auto=buildAutoCuts({duration:info.durationSeconds,rms:state.rms,peaks:state.peaks,words:combinedWords(),
   groups:state.groups,candidates,fps:info.fps||30,includeSilence:false});
 const safe=auto.filter(q=>!complete.some(x=>q.end>x.start-.16&&q.start<x.keepThrough+.025))
   .map(q=>fitMorphCut(q,morphs,state.rms,grid)).filter(Boolean);
 const result=await applyLayer('speech',[...safe,...complete],signal);
 note((limited||!morphs?'語の境目を確認できなかったため、言い直し・フィラーのカットは適用しませんでした。':'言い直し・フィラーのカットを適用しました。')+'全文で削る・戻すを調整できます。'+result);
}));
function repeatCandidates(){
 return repeatedStarts(primaryWords(),state.groups||[],state.rms,{duration:info.durationSeconds,fps:info.fps||30});
}
nodes.find.onclick=()=>void task(async signal=>{
 note('第12版の判定処理を端末内で実行しています…');progress(.25);
 const mod=await import('./detect.mjs');
 releasePreview();const pcm=await decodeToDisk(signal),a=analysis();
 const unreliable=(state.secondary||[]).filter(q=>q.needsReview).map(q=>[frame(q.s),frame(q.z)]);
 const safeGroups=state.groups.map(g=>{
  const second_words=g.second_words.filter(w=>!w.needsReview);
  return g.second_words.some(w=>w.needsReview)?{...g,second_words,second:second_words.map(w=>w.text).join('')}:g;
 });
 const {candidates,morphs:surfaces}=await mod.detectCandidates({analysis:a,groups:safeGroups,
   words:safeGroups.flatMap(g=>g.second_words),originalWords:combinedWords().filter(w=>!w.needsReview),pcm,signal,info:state.detectInfo,
   onProgress:p=>{if(Number.isFinite(p?.fraction))progress(p.fraction);}});
 safeSignal();
 rememberUndo();
 const decided=new Map(state.suggestions.filter(x=>x.done).map(q=>[q.id,q]));
 const lexical=morphSpans(primaryWords().filter(w=>!w.needsReview),surfaces);
 const grid=await (await import('./remux.mjs')).exportFrameGrid(input,{signal});
 const choices=[...candidates,...repeatCandidates()].flatMap(q=>{
  if(q.type==='無音'||decided.has(q.id))return [q];
  const fit=fitMorphCut({start:q.startSeconds??seconds(q.a),end:q.endSeconds??seconds(q.b)},lexical,state.rms,grid);
  return fit?[{...q,a:frame(fit.start),b:frame(fit.end),startSeconds:fit.start,endSeconds:fit.end}]:[];
 });
 state.suggestions=choices.filter(x=>!unreliable.some(q=>intersect(q,[x.a,x.b]))||decided.has(x.id)).map(x=>decided.get(x.id)||x).filter(x=>!state.cuts.some(q=>intersect(q,[x.a,x.b]))||!!x.done);
 await store();note('候補 '+state.suggestions.filter(s=>!s.done).length+'件。聴いてから選んでください。');paint();
});
const exportStatus=$('exportStatus'),exportCancel=$('exportCancel'),exportBar=$('exportBar'),shareStatus=$('shareStatus');
function resetExportStatus(){
 exportStatus.hidden=true;exportBar.hidden=true;shareStatus.hidden=true;shareStatus.textContent='';
}
function reportExport(message,kind='working'){
 exportStatus.hidden=false;exportStatus.dataset.kind=kind;exportStatus.textContent=message;
}
function proposeAtSafeEnds(plan,keep,cuts,total,grid,isQuiet,protectedSpans){
 const affected=plan.residual.filter(r=>r.postrollSamples),shift=[],labels=[],events=[];
 const next=keep.map(v=>v.slice());
 const sameShape=keep.length===plan.keepSeconds.length;
 const f=t=>t.toFixed(3)+'秒';
 if(!sameShape)return {keep:null,labels:['フレームに合わせた区間が重なったため調整できません。'],maxShift:0,events};
 for(const r of affected){
  const [from,to]=plan.keepSeconds[r.interval],raw=keep[r.interval],labelAt=raw[1];
  const matching=cuts.map((c,i)=>({c,i,t:cutSeconds(c)[0]})).filter(q=>Math.abs(q.t-labelAt)<.00001);
  const names=matching.map(({c,i})=>'カット '+(i+1)+'「'+String(c[2]||'手動').slice(0,60)+'」');
  const label=names.join('・')||(to>=total-.04?'動画の終わり':'残す区間 '+(r.interval+1)+' の終わり');
  const e=r.safeEarlierEnd;
  const earlier=Number.isFinite(e)&&e<labelAt-.00001&&to>e&&Math.max(labelAt,to)-e<=.5;
  const protectedHere=protectedSpans.filter(([a,b])=>b>raw[0]+.00001&&a<raw[1]-.00001);
  const losesProtected=earlier&&protectedHere.some(([,b])=>b>e+.00001);
  const short=earlier&&(e<=raw[0]||isShortKeep([raw[0],e],grid));
  if(earlier&&!short&&!losesProtected){
   next[r.interval][1]=e;shift.push(labelAt-e);labels.push(label+'（'+f(to)+'） → '+f(e));continue;
  }
  // If the old path cannot run because the remaining interval would vanish,
  // only merge measured silence. Keep the original sound span otherwise.
  const couldCollapse=short||losesProtected||protectedHere.length>0||isShortKeep(raw,grid);
  if(couldCollapse){
   if(!protectedHere.length&&isQuiet(raw)&&next.filter(Boolean).length>1){
    next[r.interval]=null;shift.push(0);
    events.push({mode:'quiet',span:raw});labels.push(label+'：短い無音を結合');continue;
   }
   const goal=Math.max(raw[1],...protectedHere.map(q=>q[1]));
   let later=r.safeFollowingEnd??r.safeLaterEnd;
   if(!Number.isFinite(later)&&total-goal<=.5)later=total;
   if(Number.isFinite(later)&&later>goal+.00001&&later-Math.min(to,labelAt)<=.5){
    // Grow backwards if necessary but keep the independently-decodable end.
    const grown=expandKeep([raw[0],later],grid);
    const originalRaw=raw.slice();
    next[r.interval]=[grown[1]>later+.00001?Math.max(0,Math.min(grown[0],later-.2)):grown[0],later];
    if(isShortKeep(next[r.interval],grid))next[r.interval]=expandKeep(next[r.interval],grid);
    shift.push(later-labelAt);
    protectedSpans.push(originalRaw);
    events.push({mode:'voice',span:raw,expanded:next[r.interval]});
    labels.push(label+'（'+f(to)+'） → '+f(later)+'、音を保持');continue;
   }
  }
  labels.push(label+'（'+f(to)+'）：安全な調整先なし');
 }
 const ok=affected.length>0&&shift.length===affected.length;
 return {keep:ok?mergeKeeps(next.filter(Boolean)):null,labels,maxShift:ok?Math.max(...shift):0,events};
}
function beginExport(){
 if(active||!input||!info||!(state?.cuts?.length||state?.autoReady))return;
 clearOutput();reportExport('書き出し中… 残す映像と元の音声を調べています。');
 exportBar.hidden=false;exportBar.removeAttribute('value');exportCancel.hidden=false;
 void task(async signal=>{
 try{
  await exportMovie(signal);
 }catch(e){
  const cancelled=signal.aborted||e?.name==='AbortError';
  reportExport(cancelled?'書き出しを中止しました。':'書き出せませんでした。\n'+msg(e),cancelled?'done':'error');
 }finally{exportCancel.hidden=true;exportBar.hidden=true;}
 });
}
nodes.export.onclick=beginExport;
exportCancel.onclick=()=>active?.abort();
async function exportMovie(signal){
 releasePreview();
 let keep=invertRanges(state.cuts.map(cutSeconds),info.durationSeconds);
 if(!keep.length)throw Error('残すところがありません。');
 const {inspectRemuxPlan,remuxMov,inspectExportAudio,exportFrameGrid}=await import('./remux.mjs');
 const grid=await exportFrameGrid(input,{signal}),quiet=remainingAudio();
 const speechEdges=state.cuts.filter(q=>q[5]?.auto&&q[5]?.layer==='speech').map(cutSeconds);
 const lexical=spans=>mergeKeeps(wholeExportKeeps(spans,state.morphSpans18,grid,speechEdges));
 const first=repairShortKeeps(keep,grid,quiet);keep=lexical(first.keep);
 const repairs=first.events.slice(),protect=repairs.filter(x=>x.mode==='voice').map(x=>x.span);
 let plan=await inspectRemuxPlan(input,keep,{signal}),adjustment=null;safeSignal();
 const returnedLabels=[];
 function returnUnsafeWordCuts(current){
  const gaps=current.residual.filter(x=>x.postrollSamples).flatMap(r=>{
   const align=current.keepSeconds,from=align[r.interval]?.[1],to=align[r.interval+1]?.[0]??info.durationSeconds;
   if(!(to>from+.0001))return [];
   const hit=state.cuts.filter(q=>spanOverlap(cutSeconds(q),[from,to])>.002);
   if(!hit.length||hit.some(q=>!q[5]?.auto||q[5].layer!=='speech'))return [];
   returnedLabels.push(...hit.map(q=>q[2]+'（'+fmt(cutSeconds(q)[0])+'）'));
   return [[from,to]];
  });
  return gaps.length?lexical([...current.keepSeconds,...gaps]):null;
 }
 for(let attempt=0;plan.postrollSamples&&attempt<7;attempt++){
  const aligned=plan.keepSeconds.length===keep.length?keep:plan.keepSeconds;
  const choice=proposeAtSafeEnds(plan,aligned,state.cuts,info.durationSeconds,grid,quiet,protect);
  let fix=null;
  if(choice.keep){
   const fixed=repairShortKeeps(choice.keep,grid,span=>!protect.some(p=>intersect(p,span))&&quiet(span));
   fix=lexical(fixed.keep);
   const same=fix.length===keep.length&&fix.every(([a,b],i)=>Math.abs(a-keep[i][0])<.0001&&Math.abs(b-keep[i][1])<.0001);
   if(same)fix=null;
   else{
    repairs.push(...choice.events,...fixed.events);
    protect.push(...fixed.events.filter(x=>x.mode==='voice').map(x=>x.span));
    adjustment={maxShift:Math.max(adjustment?.maxShift??0,choice.maxShift),labels:[...(adjustment?.labels??[]),...choice.labels]};
   }
  }
  if(!fix)fix=returnUnsafeWordCuts(plan);
  if(!fix)throw Error('削るはずの後ろのコマが必要で、安全な調整先がありません。\n'+choice.labels.join('\n')+'\n「2. 自動カットして全文で直す」でカット位置を調整してください。');
  reportExport('書き出し中… カット位置と短い区間を調整しています。');
  keep=fix;plan=await inspectRemuxPlan(input,keep,{signal});safeSignal();
 }
 if(plan.postrollSamples)throw Error('書き出しに必要な前後のコマを安全に確保できませんでした。保存済みの編集は変更していません。');
 const safeAligned=lexical(plan.keepSeconds);
 if(safeAligned.length!==plan.keepSeconds.length||safeAligned.some(([a,b],i)=>Math.abs(a-plan.keepSeconds[i][0])>1e-5||Math.abs(b-plan.keepSeconds[i][1])>1e-5))
  throw Error('コマを合わせると語の途中で切れる箇所があるため、書き出しを止めました。黄色の区間を確認してください。');
 const estimate=await navigator.storage.estimate?.();
 // Export does not allocate decoded audio or depend on AudioEncoder.
 if(estimate?.quota&&estimate.quota-(estimate.usage||0)<plan.videoBytes+plan.audioBytes+16_000_000)
  throw Error('空き容量が足りません。このiPadの空き容量を増やしてから試してください。');
 const title=input.name.replace(/\.[A-Za-z0-9]+$/,'').replace(/[\\/:]/g,'_').slice(0,95);
 const name=title+'_間カット_MOV再構成.mov';
 let handle, stream, dateInfo;
 try{
  safeSignal();
  reportExport(plan.sourceHasAudio?'書き出し中… 映像と元のAAC音声を、そのままコピーしています。':'書き出し中… 元動画に音声がないため、映像だけをコピーしています。');
  ({handle,stream}=await writer(df,name));
  dateInfo=await remuxMov(input,keep,stream,{signal,keepRecordingDate:keepRecordingDate.checked,onProgress:p=>{exportBar.value=p;}});
 }catch(e){await stream?.abort(e).catch(()=>{});throw e;}
 const written=await handle.getFile();
 const audio=await inspectExportAudio(written,{signal});
 if(audio.hasAudio!==plan.sourceHasAudio)throw Error('書き出した動画の音声トラックが元動画と一致しないため、保存ボタンを表示しません。');
 exportAudioSeconds=audio.hasAudio?Math.min(10,audio.durationSeconds):0;
 nodes.exportAudioInfo.textContent=audio.hasAudio
   ?'音声トラック：あり（AAC） ／ 再生時間：'+fmt(audio.durationSeconds)+' ／ サンプル数：'+audio.samples.toLocaleString('ja-JP')+'（AACパケット）'
   :'音声トラック：なし（元動画にもありません） ／ 再生時間：0秒 ／ サンプル数：0';
 nodes.exportAudioInfo.hidden=false;
 $('exportFormat').hidden=false;
 $('exportFormatText').textContent='MOV / video/quicktime。'+(audio.layout||'')+'。映像の編集区間 '+(audio.videoEdits??'不明')+'件、音声の編集区間 '+(audio.edits??0)+'件。 '+(dateInfo.exportDate?'動画の日時：'+dateInfo.exportDate:'動画の日時：元の撮影日時');
 output=new File([written],written.name,{type:'video/quicktime'});
 downloadable=URL.createObjectURL(output);
 nodes.download.href=downloadable;nodes.download.download=name;nodes.download.hidden=false;
 const short=shortKeepSummary(repairs);
 const details=(short?'\n'+short+'。保存した編集はそのままです。':'')+(adjustment?'\n'+(adjustment.maxShift>0?'書き出し時だけ位置を調整（最大 '+adjustment.maxShift.toFixed(3)+'秒）。保存した編集はそのままです。':'書き出し時の結合：')+'\n'+adjustment.labels.join('\n'):'');
 reportExport('書き出しました。'+(audio.hasAudio?'「書き出し結果の音声を聞く」で確認できます。':'元動画に音声がないため、映像のみです。')+details+
  (returnedLabels.length?'\n語を途中で切らないため、書き出しだけ次の自動カットを戻しました。 '+[...new Set(returnedLabels)].join('、'):''),'done');
 void shareOutput(true);
 const before=input,after=output;
 void (async()=>{
   try{
     const {inspectMov,renderMovComparison}=await import('./mov-compare.mjs');
     const src=await inspectMov(before),dst=await inspectMov(after);
     if(input===before&&output===after)renderMovComparison($('exportCompare'),[{label:'元の動画',info:src},{label:'通常出力',info:dst}]);
   }catch(e){
     if(input===before&&output===after)$('exportCompare').textContent='構造比較を表示できません：'+msg(e);
   }
 })();
}
nodes.exportListen.onclick=()=>{
 if(!downloadable||!exportAudioSeconds)return;
 releasePreview();nodes.extracted.pause();
 nodes.exportAudio.hidden=false;
 // Playback reads the actual output stored on the iPad, not input PCM.
 const player=nodes.exportAudio;
 player.src=downloadable;
 void player.play().catch(e=>{
  if(e.name==='NotAllowedError')reportExport('音声プレーヤーの再生ボタンを押してください。');
  else if(e.name!=='AbortError')reportExport('この画面では再生できません。「ファイル」に保存して音を確認してください。');
 });
};
nodes.exportAudio.addEventListener('timeupdate',()=>{
 const p=nodes.exportAudio;
 if(exportAudioSeconds&&p.currentTime>=exportAudioSeconds&&!p.paused)p.pause();
});
nodes.exportAudio.addEventListener('error',()=>{
 if(exportAudioSeconds)reportExport('この画面では再生できません。「ファイル」に保存して音を確認してください。');
});
function showShare(text){shareStatus.hidden=!text;shareStatus.textContent=text;}
async function shareOutput(automatic){
 const current=output;
 if(!current||sharingOutput===current)return;
 const notify=text=>{if(current===output)showShare(text);};
 const fallback='このブラウザでは動画の共有シートを開けません。「ファイル」に保存し、ファイルアプリで開いて共有してください。';
 try{
  // Keep file sharing tied to the current local MOV. Do not read it into RAM.
  const name=current.name.replace(/\.[^.]+$/,'')+'.mov';
  const file=current.type==='video/quicktime'&&current.name===name?current:new File([current],name,{type:'video/quicktime'});
  const data={files:[file]};
  if(typeof navigator.share!=='function'||!navigator.canShare?.(data)){
   notify(fallback);return;
  }
  if(automatic&&navigator.userActivation?.isActive===false){
   notify('「写真に保存」を押すと共有シートが開きます。');return;
  }
  sharingOutput=current;refresh();
  await navigator.share(data);
  notify('「ビデオを保存」を選んだら、「写真」で確認してください。');
 }catch(e){
  if(e?.name==='AbortError'||e?.name==='NotAllowedError'){
   notify(automatic?'「写真に保存」を押すと共有シートを開き直せます。':'共有シートで保存できませんでした。開き直すか、「ファイル」に保存してください。');
  }else notify(fallback);
 }finally{
  if(sharingOutput===current){sharingOutput=null;refresh();}
 }
}
nodes.share.onclick=()=>void shareOutput(false);

editor.render([]);
