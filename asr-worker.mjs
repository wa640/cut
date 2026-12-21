import {withWasmProbe} from './asr-probe.mjs';
import { MODELS, MODEL_CACHE, modelURL } from './asr-models.mjs';
let runtimePromise,runtimeMemoryPages,compact,reazon,activeReazon=false;

let active = null, activeBackend = null, recognizer = null;
let taskQueue=Promise.resolve();
let cancel = new AbortController();
const progress=(id,p)=>postMessage({id,progress:p});

// Mark entire non-speech outputs, never erase text such as 「（音楽）を聴く」.
export function isNonSpeechAnnotation(text){
  let rest=String(text||'').normalize('NFKC').trim();
  const before=rest;
  rest=rest.replace(/[([]\s*(?:音楽|BGM|無音|環境音|効果音|拍手|雑音|music|silence|applause|noise)\s*[)\]]|【\s*(?:音楽|BGM|無音|環境音|効果音|拍手|雑音|music|silence|applause|noise)\s*】|[♪♫♬🎵🎶]/giu,'');
  return rest!==before && /^[\s。.!！?？、,、…〜～-]*$/u.test(rest);
}

export function isDigitalSilence(pcm){
  // The source is s16 PCM; only numerical zero / one quantization step qualifies.
  for(const x of pcm) if(!Number.isFinite(x)||Math.abs(x)>1/32768)return false;
  return true;
}

export function japaneseWhisperPrompt(c){
  const prompt=[c?.decoder_start_token_id,c?.lang_to_id?.['<|ja|>'],c?.task_to_id?.transcribe];
  if(c?.is_multilingual!==true||!prompt.every(x=>Number.isInteger(x)&&x>=0)||new Set(prompt).size!==3||prompt.includes(c.no_timestamps_token_id))
    throw Object.assign(new Error('このモデルの日本語・文字起こし設定を確認できませんでした。'),{code:'ASR_JA_PROMPT'});
  return prompt;
}


// Token budget follows voiced time, not Whisper's internal padding.
export const speechTokenLimit=(seconds,safe=true)=>Math.min(safe?130:160,Math.max(12,Math.ceil(seconds*9)+10));
export function collapseWhisperLoops(text){
  const chars=Array.from(text),drop=new Uint8Array(chars.length);
  let loops=0;
  for(let i=0;i<chars.length;i++){
    if(!/[\p{L}\p{N}]/u.test(chars[i]))continue;
    for(let k=1;k<=Math.min(24,Math.floor((chars.length-i)/4));k++){
      const min=k===1?5:4;
      let j=i+k;
      while(j<chars.length&&chars[j]===chars[i+(j-i)%k])j++;
      const n=Math.floor((j-i)/k);
      if(n<min)continue;
      const end=i+n*k;
      drop.fill(1,i+k,end);i=end-1;loops++;break;
    }
  }
  return {text:chars.filter((_,i)=>!drop[i]).join(''),loops};
}
export async function whisperCompression(text){
  if(typeof CompressionStream!=='function')return null;
  const raw=new TextEncoder().encode(text);
  if(!raw.length)return 0;
  try{
    const compressed=await new Response(new Blob([raw]).stream().pipeThrough(new CompressionStream('deflate'))).arrayBuffer();
    return raw.length/compressed.byteLength;
  }catch{return null;}
}
// The pinned runtime does not return output_scores. Measure the selected
// text token without retaining per-token vocabulary tensors in memory.
export function selectedLogprob(data,id,temperature=1){
  const value=data?.[id];if(!Number.isFinite(value))return null;
  let max=-Infinity;
  for(const x of data)if(x>max)max=x;
  let sum=0;
  for(const x of data)if(Number.isFinite(x))sum+=Math.exp((x-max)*temperature);
  return sum>0?(value-max)*temperature-Math.log(sum):null;
}


const transcribe = async (data, id) => {
  const {action,options}=data;
  if(action==='init'){
    const {model='base',allowDownload=false,prepareOnly=false,backend='webgpu'}=options||{};
    const spec=MODELS[model];
    if(!spec || !Object.hasOwn(MODELS,model)) throw new Error('文字起こしモデルの指定が不明です。');
    if(backend!=='webgpu'&&backend!=='wasm') throw new Error('文字起こし方式の指定が不明です。');
    if(!prepareOnly&&backend==='wasm'&&spec.dtype?.endsWith('f16')) throw new Error('このモデルはCPU版では開けません。Whisper BaseかSmallを選んでください。');
    if(!prepareOnly&&(recognizer||compact||reazon)&&active===model&&activeBackend===backend) return {model, bytes:spec.bytes, cached:true};
    if(!globalThis.caches) throw new Error('Safariでモデルを保存できません。プライベートブラウズではない画面で開いてください。');
    const keyset = new Map(Object.entries(spec.files).map(([f,n])=>[modelURL(spec,f),{file:f,size:n}]));
    const cache = await caches.open(MODEL_CACHE);
    const missing=[];
    let stored=0;
    for(const [url,meta] of keyset) {
      if(await cache.match(url)) stored+=meta.size;
      else missing.push([url,meta]);
    }
    if(missing.length && !allowDownload) throw Object.assign(new Error('モデルがまだiPadにありません。一度だけ「初回：無料モデルを準備する」を押してください。'),{code:'MODEL_NEEDED'});
    if(missing.length && !navigator.onLine) throw new Error('初回のモデル取得にはインターネット接続が必要です。');
    for(const [url,meta] of missing) {
      progress(id,{phase:'download',status:'start',file:meta.file,loaded:stored,total:spec.bytes,ratio:stored/spec.bytes});
      const response=await fetch(url,{credentials:'omit',referrerPolicy:'no-referrer',cache:'no-store',signal:cancel.signal});
      if(!response.ok||response.type==='opaque') throw new Error('モデルを取得できませんでした：'+meta.file+' (HTTP '+response.status+')');
      if(!response.body) throw new Error('モデルの受信を続けられませんでした。');
      let completed=0, reportedAt=0;
      const incoming = response.body.pipeThrough(new TransformStream({
        transform(part, controller) {
          completed+=part.byteLength;
          if(completed>meta.size)throw new Error('想定より大きなモデルは保存しません：'+meta.file);
          if(completed-reportedAt>=1024*1024) {
            reportedAt=completed;
            progress(id,{phase:'download',status:'progress',file:meta.file,loaded:stored+completed,total:spec.bytes,ratio:(stored+completed)/spec.bytes});
          }
          controller.enqueue(part);
        },
        flush() {if(completed!==meta.size)throw new Error('モデルの受信が途中で止まりました：'+meta.file);},
      }));
      // Cache the exact byte stream, and avoid comparing the potentially
      // compressed HTTP Content-Length with the decoded file size.
      try {await cache.put(url,new Response(incoming,{headers:{
        'Content-Type':response.headers.get('content-type')||'application/octet-stream','Content-Length':String(meta.size),
      }}));} catch(error){
        if(error?.name==='QuotaExceededError')throw new Error('iPadに十分な空き容量がありません。');
        throw error;
      }
      stored+=meta.size;
      progress(id,{phase:'download',status:'saved',file:meta.file,loaded:stored,total:spec.bytes,ratio:stored/spec.bytes});
    }
    if(prepareOnly) return {model,bytes:spec.bytes,cached:!missing.length,prepareOnly:true};
    if(!globalThis.isSecureContext) throw new Error('文字起こしはHTTPSで開いてください。');
    if(model==='reazon'){
      if(recognizer||compact||reazon)throw Error('別のモデルを開く前に処理を終了してください。');
      activeReazon=true;
      const opts={spec,response:file=>cache.match(modelURL(spec,file)),progress:(p)=>progress(id,{model,...p})};
      progress(id,{phase:'prepare',status:'runtime',model,backend:'wasm'});
      const {openReazon}=await import('./reazon-cpu.mjs');
      reazon=await openReazon(opts);
      active=model;activeBackend='wasm';
      return {model,backend:'wasm',bytes:spec.bytes,cached:!missing.length};
    }
    if(model==='small'||model==='basegap'){
      if(recognizer||compact)throw Error('別のモデルを開く前に処理を終了してください。');
      runtimeMemoryPages=15000;
      progress(id,{phase:'prepare',status:'runtime',model,backend:'wasm'});
      const {openSmall}=await import('./small-cpu.mjs');
      const file=model==='basegap'?'ggml-base-q5_1.bin':'ggml-small-q5_1.bin';
      progress(id,{phase:'prepare',status:'session',model,backend:'wasm'});
      compact=await openSmall(await cache.match(modelURL(spec,file)),spec.files[file],
        wasmBytes=>progress(id,{phase:'memory',wasmBytes,jsHeapBytes:null}));
      active=model;activeBackend='wasm';
      return {model,backend:'wasm',bytes:spec.bytes,cached:!missing.length};
    }
    if(backend==='webgpu'){
    if(!navigator.gpu) throw new Error('WebGPUがありません。iPadOS 26以降のSafariで開いてください。');
    const adapter = await navigator.gpu.requestAdapter();
    if(!adapter) throw new Error('WebGPUの準備ができません。Safariを閉じ直してください。');
    if(spec.dtype.endsWith('f16')&&!adapter.features.has('shader-f16')) {
      throw new Error('この端末ではWebGPUの16ビット計算を使えません。「Whisper Small」を試してください。');
    }
    }
    if (recognizer) throw Error('別のモデルを開く前に、文字起こしを終了してください。');
    progress(id,{phase:'prepare',status:'runtime',model,backend});
    const pages=65536; // ONNX runtime for the other models.
    if(runtimeMemoryPages!==undefined&&runtimeMemoryPages!==pages)throw Error('別のモデルには新しい処理ワーカーが必要です。');
    runtimeMemoryPages=pages;
    globalThis.__silencecutMaxWasmPages=pages;
    const {pipeline,env}=await (runtimePromise??=import('./vendor-asr/transformers.min.mjs'));
    env.localModelPath="/silencecut-internal-asr/";
    env.allowLocalModels=true;
    env.allowRemoteModels=false;
    env.useBrowserCache=false;
    env.useFSCache=false;
    env.useCustomCache=true;
    env.customCache={
      async match(request) {
        const url=typeof request==='string'?request:request.url;
        // Strict allowlist. Optional non-cached files get a private synthetic
        // miss; library fallback never makes a network lookup on our behalf.
        const prefix=env.localModelPath+spec.id+'/';
        const resolved=url.startsWith(prefix)?modelURL(spec,url.slice(prefix.length)):url;
        if(!keyset.has(resolved)) return new Response(null,{status:404});
        return (await cache.match(resolved)) || new Response(null,{status:404});
      },
      async put(){throw new Error('推論中にモデルを追加取得することはできません。');},
    };
    env.backends.onnx.wasm.numThreads=1;
    env.backends.onnx.wasm.proxy=false;
    env.backends.onnx.wasm.wasmPaths=new URL('./vendor-asr/',import.meta.url).href;
    progress(id,{phase:'prepare',status:'session',model,backend});
    try {
      recognizer=await pipeline('automatic-speech-recognition',spec.id,{
        revision:spec.revision,device:backend,dtype:spec.dtype,local_files_only:true,
        session_options:{executionMode:'sequential',enableMemPattern:false,enableCpuMemArena:false},
        progress_callback:p=>progress(id,{phase:'prepare',...p}),
      });
    } catch(error) {
      throw Object.assign(new Error((backend==='wasm'?'CPU':'WebGPU')+'でモデルを開けませんでした。Whisper Baseで試せます。詳細: '+error.message),{code:'ASR_SESSION'});
    }
    active=model;activeBackend=backend;
    return {model,backend,bytes:spec.bytes,cached:!missing.length};
  }
  if(action==='dispose'){
    const previous=recognizer;
    await reazon?.dispose();reazon=null;activeReazon=false;
    compact?.dispose();compact=null;
    recognizer=null;active=null;activeBackend=null;
    await previous?.dispose();
    return {disposed:true};
  }
  if(action==='infer') {
    if(!recognizer&&!compact&&!reazon) throw new Error('先にモデルを準備してください。');
    const pcm=data.pcm;
    if(!(pcm instanceof Float32Array) || !pcm.length || pcm.length>480000) throw new Error('音声は16 kHz・30秒以下のまとまりで渡してください。');
    const start=Number.isFinite(options?.start)?Number(options.start):0;
    const secs=pcm.length/16000;
    if(isDigitalSilence(pcm)){
      progress(id,{phase:'inference',status:'skipped',reason:'digital-silence',model:active,backend:activeBackend,audioSeconds:secs,pass:options?.pass});
      return {text:'',words:[],noActivity:true,annotationOnly:false,language:'ja',task:'transcribe',languagePromptVerified:false,elapsedMs:0,audioSeconds:secs,timestampMode:'none',tokenBudgetReached:false,generatedTokens:0,model:active,backend:activeBackend};
    }
    const mark=performance.now();
    progress(id,{phase:'inference',status:'start',model:active,backend:activeBackend,audioSeconds:secs,pass:options?.pass});
    const speechSeconds=Number.isFinite(options?.speechSeconds)?Math.max(.1,Math.min(secs,options.speechSeconds)):secs;
    if(reazon){
      const started=performance.now();
      const {text,words}=await reazon.infer(pcm,start,p=>progress(id,{model:active,...p}));
      progress(id,{phase:'inference',status:'done',model:active,backend:activeBackend,audioSeconds:secs,pass:options?.pass});
      return {text,words,language:'ja',task:'transcribe',timestampMode:words.some(w=>w.timed)?'token':'none',
        annotationOnly:isNonSpeechAnnotation(text),needsReview:speechSeconds>=.50&&!text.trim(),audioSeconds:secs,
        elapsedMs:performance.now()-started,model:active,backend:activeBackend};
    }
    if(compact){
      const tokenLimit=speechTokenLimit(speechSeconds,true);
      const result=compact.infer(pcm,tokenLimit,start);
      const clean=collapseWhisperLoops(result.text);
      const annotationOnly=isNonSpeechAnnotation(clean.text);
      const words=clean.loops?(clean.text?[{text:clean.text,start,end:start+secs,timed:false,p:0}]:[]):result.words;
      const ratio=await whisperCompression(clean.text);
      const needsReview=clean.loops>0||ratio>2.4||(speechSeconds>=.5&&(!clean.text.trim()||annotationOnly));
      progress(id,{phase:'inference',status:'done',model:active,backend:activeBackend,audioSeconds:secs,pass:options?.pass});
      return {text:clean.text,words,annotationOnly,language:'ja',task:'transcribe',languagePromptVerified:true,
        elapsedMs:performance.now()-mark,audioSeconds:secs,timestampMode:clean.loops?'none':'word',needsReview,
        hallucinationTrimmed:!!clean.loops,compressionRatio:ratio,maxNewTokens:tokenLimit,model:active,backend:activeBackend};
    }
    const japanesePrompt=japaneseWhisperPrompt(recognizer.model.generation_config);
    const settings={language:'ja',task:'transcribe',decoder_input_ids:japanesePrompt,condition_on_prev_tokens:false,use_cache:true,num_beams:1,num_return_sequences:1,no_repeat_ngram_size:4,repetition_penalty:1.07,max_new_tokens:speechTokenLimit(speechSeconds,options?.memorySafe!==false)};
    let mode=options?.lightTimings?'segment':'word';
    const gc=recognizer.model.generation_config;
    const eos=gc?.eos_token_id??recognizer.model.config.eos_token_id;
    const stopIDs=Array.isArray(eos)?eos:[eos];
    const textLimit=stopIDs[0]??50257;
    const run=async (timestamps,temperature=0)=>{
      let first=true,last=null,generatedTokens=0,scoreSum=0,scored=0,logits=null;
      const streamer={put(batch){
        if(first){
          first=false;
          const prompt=(batch[0]||[]).map(Number);
          if(prompt.length!==japanesePrompt.length||!japanesePrompt.every((id,i)=>id===prompt[i]))
            throw Object.assign(new Error('実際の日本語・文字起こし設定が一致しませんでした。'),{code:'ASR_JA_PROMPT'});
          return;
        }
        const tokens=batch[0]||[];generatedTokens+=tokens.length;
        if(tokens.length)last=Number(tokens.at(-1));
        if(logits&&last!==null&&last<textLimit){
          const lp=selectedLogprob(logits,last);
          if(lp!==null){scoreSum+=lp;scored++;}
        }
        logits=null;
      },end(){}};
      const logits_processor=[(_ids,values)=>{logits=values[0].data;return values;}];
      const result=await recognizer(pcm,{...settings,streamer,logits_processor,return_timestamps:timestamps,do_sample:temperature>0,temperature:temperature||1,top_k:temperature>0?12:50});
      if(first)throw Object.assign(new Error('実際の文字起こし設定を確認できませんでした。'),{code:'ASR_JA_PROMPT'});
      const text=String(result.text||'');
      const collapsed=collapseWhisperLoops(text),ratio=await whisperCompression(text);
      const avgLogprob=scored>=3?scoreSum/scored:null;
      const tokenBudgetReached=generatedTokens>=settings.max_new_tokens&&!stopIDs.includes(last);
      const missingSpeech=speechSeconds>=.5&&(!text.trim()||isNonSpeechAnnotation(text));
      const suspect=collapsed.loops>0||ratio>2.4||(avgLogprob!==null&&avgLogprob< -1)||tokenBudgetReached||missingSpeech;
      return {result,text,collapsed,ratio,avgLogprob,tokenBudgetReached,generatedTokens,suspect,missingSpeech};
    };
    let best;
    try {best=await run(mode==='segment'?true:'word');}
    catch (error) {
      if(mode==='segment'||!/attention|alignment|timestamp/i.test(String(error?.message||error))) throw error;
      mode='segment';best=await run(true);
    }
    if(best.suspect){
      progress(id,{phase:'inference',status:'retry',reason:'asr-confidence',model:active,backend:activeBackend,audioSeconds:secs,pass:options?.pass});
      // One bounded retry; do not allocate another word-alignment trace.
      const retry=await run(true,.4);
      const rank=m=>(m.collapsed.loops?8:0)+(m.missingSpeech?6:0)+(m.ratio>2.4?4:0)+(m.tokenBudgetReached?2:0)+(m.avgLogprob!==null&&m.avgLogprob< -1?1:0);
      if(retry.text.trim()&&(!best.text.trim()||rank(retry)<rank(best))){best=retry;mode='segment';}
    }
    const {result,collapsed,tokenBudgetReached,generatedTokens}=best;
    const text=collapsed.text;
    const words=(result.chunks||[]).map(w=>{
      const [a,z]=w.timestamp||[];
      const s=typeof a==='number'&&Number.isFinite(a)?Math.min(secs,Math.max(0,a)):0;
      const e=typeof z==='number'&&Number.isFinite(z)?Math.min(secs,Math.max(s,z)):null;
      return {text:String(w.text||''),start:start+s,end:e===null?null:start+e,timed:mode==='word'&&e>s,p:0};
    }).filter(x=>x.text);
    if(collapsed.loops)words.length=0; // Discard bogus per-word timing after trimming.
    if(!words.length&&text) words.push({text,start,end:null,timed:false,p:0});
    progress(id,{phase:'inference',status:'done',model:active,backend:activeBackend,audioSeconds:secs,pass:options?.pass});
    return {text,words,annotationOnly:isNonSpeechAnnotation(text),language:'ja',task:'transcribe',languagePromptVerified:true,elapsedMs:performance.now()-mark,audioSeconds:secs,timestampMode:collapsed.loops?'none':mode,needsReview:best.suspect,hallucinationTrimmed:!!collapsed.loops,compressionRatio:best.ratio,avgLogprob:best.avgLogprob,tokenBudgetReached,generatedTokens,maxNewTokens:settings.max_new_tokens,model:active,backend:activeBackend};
  }
  throw new Error('文字起こし操作を認識できませんでした。');
};

self.addEventListener('message',({data})=>{
  if(data?.action==='abort'){cancel.abort();cancel=new AbortController();return;}
  const id=data?.id;
  if(!Number.isInteger(id))return;
  taskQueue=taskQueue.then(async()=>{
    try {postMessage({id,value:await withWasmProbe(bytes=>progress(id,{phase:'memory',...bytes}),()=>transcribe(data,id))});}
    catch (e){
      const smallRun=runtimeMemoryPages===15000&&(data.action==='init'||data.action==='infer')&&e?.code!=='ASR_JA_PROMPT';
      if(activeReazon&&(data.action==='init'||data.action==='infer'))postMessage({id,
        error:'ReazonSpeechで処理を続けられませんでした。詳細：'+String(e?.message||e).slice(0,450),code:'ASR_REAZON'});
      else if(smallRun)postMessage({id,error:(active==='basegap'||data.options?.model==='basegap'?'声の再確認用Base':'Small')+'で処理を続けられませんでした（WASM上限：937.5 MiB）。詳細：'+String(e?.message||e).slice(0,500),code:'ASR_SMALL_LIMIT'});
      else postMessage({id,error:e?.message||String(e),code:e?.code||''});
    }
  });
});
