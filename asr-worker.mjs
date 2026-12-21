import {withWasmProbe} from './asr-probe.mjs';
import { MODELS, MODEL_CACHE, modelURL } from './asr-models.mjs';
let runtimePromise;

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


const transcribe = async (data, id) => {
  const {action,options}=data;
  if(action==='init'){
    const {model='small',allowDownload=false,prepareOnly=false,backend='webgpu'}=options||{};
    const spec=MODELS[model];
    if(!spec || !Object.hasOwn(MODELS,model)) throw new Error('文字起こしモデルの指定が不明です。');
    if(backend!=='webgpu'&&backend!=='wasm') throw new Error('文字起こし方式の指定が不明です。');
    if(!prepareOnly&&backend==='wasm'&&spec.dtype.endsWith('f16')) throw new Error('このモデルはCPU版では開けません。Whisper BaseかSmallを選んでください。');
    if(!prepareOnly&&recognizer&&active===model&&activeBackend===backend) return {model, bytes:spec.bytes, cached:true};
    if(!globalThis.caches) throw new Error('Safariでモデルを保存できません。プライベートブラウズではない画面で開いてください。');
    const keyset = new Map(Object.entries(spec.files).map(([f,n])=>[modelURL(spec,f),{file:f,size:n}]));
    const cache = await caches.open(MODEL_CACHE);
    const missing=[];
    let stored=0;
    for(const [url,meta] of keyset) {
      if(await cache.match(url)) stored+=meta.size;
      else missing.push([url,meta]);
    }
    if(missing.length && !allowDownload) throw Object.assign(new Error('モデルがまだiPadにありません。一度だけ「モデルを取得」を押してください。'),{code:'MODEL_NEEDED'});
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
    recognizer=null;active=null;activeBackend=null;
    await previous?.dispose();
    return {disposed:true};
  }
  if(action==='infer') {
    if(!recognizer) throw new Error('先にモデルを準備してください。');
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
    const japanesePrompt=japaneseWhisperPrompt(recognizer.model.generation_config);
    const settings={language:'ja',task:'transcribe',decoder_input_ids:japanesePrompt,condition_on_prev_tokens:false,use_cache:true,num_beams:1,num_return_sequences:1,no_repeat_ngram_size:0,do_sample:false,max_new_tokens:options?.memorySafe?Math.min(96,Math.max(32,Math.ceil(secs*12))):Math.min(196,Math.max(18,Math.ceil(secs*15)))};
    let tokenBudgetReached=false,generatedTokens=0;
    const run=async timestamps=>{
      let first=true,last=null;generatedTokens=0;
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
      },end(){}};
      const output=await recognizer(pcm,{...settings,streamer,return_timestamps:timestamps});
      if(first)throw Object.assign(new Error('実際の文字起こし設定を確認できませんでした。'),{code:'ASR_JA_PROMPT'});
      const eos=recognizer.model.generation_config?.eos_token_id??recognizer.model.config.eos_token_id;
      const stopIDs=Array.isArray(eos)?eos:[eos];
      tokenBudgetReached=generatedTokens>=settings.max_new_tokens&&!stopIDs.includes(last);
      return output;
    };
    let result, mode=options?.lightTimings?'segment':'word';
    try {result=await run(mode==='segment'?true:'word');}
    catch (error) {
      // Some exports do not expose attention-based token alignment. Preserve
      // the text with segment timings, rather than inventing word times.
      if(mode==='segment'||!/attention|alignment|timestamp/i.test(String(error?.message||error))) throw error;
      result=await run(true);
      mode='segment';
    }
    const text=String(result.text||'');
    const words=(result.chunks||[]).map(w=>{
      const [a,z]=w.timestamp||[];
      const s=typeof a==='number'&&Number.isFinite(a)?Math.min(secs,Math.max(0,a)):0;
      const e=typeof z==='number'&&Number.isFinite(z)?Math.min(secs,Math.max(s,z)):null;
      return {text:String(w.text||''),start:start+s,end:e===null?null:start+e,timed:mode==='word'&&e>s,p:0};
    }).filter(x=>x.text);
    if(!words.length&&text) words.push({text,start,end:null,timed:false,p:0});
    progress(id,{phase:'inference',status:'done',model:active,backend:activeBackend,audioSeconds:secs,pass:options?.pass});
    return {text,words,annotationOnly:isNonSpeechAnnotation(text),language:'ja',task:'transcribe',languagePromptVerified:true,elapsedMs:performance.now()-mark,audioSeconds:secs,timestampMode:mode,tokenBudgetReached,generatedTokens,maxNewTokens:settings.max_new_tokens,model:active,backend:activeBackend};
  }
  throw new Error('文字起こし操作を認識できませんでした。');
};

self.addEventListener('message',({data})=>{
  if(data?.action==='abort'){cancel.abort();cancel=new AbortController();return;}
  const id=data?.id;
  if(!Number.isInteger(id))return;
  taskQueue=taskQueue.then(async()=>{
    try {postMessage({id,value:await withWasmProbe(bytes=>progress(id,{phase:'memory',...bytes}),()=>transcribe(data,id))});}
    catch (e){postMessage({id,error:e?.message||String(e),code:e?.code||''});}
  });
});
