// Lexical readings only. Callers must not turn equal sounds alone into a cut.
export async function normalizeReadings(texts, signal, onProgress=()=>{}){
 if(!Array.isArray(texts)||texts.length>20000||texts.some(x=>typeof x!=='string'||x.length>160))
  throw new TypeError('読みの確認は160文字以内の文字列を20,000件ずつ渡してください。');
 if(signal?.aborted)throw signal.reason??new DOMException('中止しました','AbortError');
 if(!texts.length)return [];
 const unique=[...new Set(texts)], indices=new Map(unique.map((s,i)=>[s,i]));
 return new Promise((resolve,reject)=>{
  const worker=new Worker(new URL('./kana-worker.mjs',import.meta.url),{type:'module'});
  let done=false;const timeout=setTimeout(()=>finish(reject,new Error('日本語辞書の処理が時間内に終わりませんでした。')),180000);
  function finish(fn,x){if(done)return;done=true;clearTimeout(timeout);signal?.removeEventListener('abort',abort);worker.terminate();fn(x);}
  const abort=()=>finish(reject,signal.reason??new DOMException('中止しました','AbortError'));
  signal?.addEventListener('abort',abort,{once:true});
  worker.onerror=e=>finish(reject,new Error(e.message||'日本語辞書を起動できません。'));
  worker.onmessage=({data})=>{
   if(data?.progress){try{onProgress(data.progress);}catch{}return;}
   if(data?.error)return finish(reject,new Error(data.error));
   if(!Array.isArray(data?.rows)||data.rows.length!==unique.length)return finish(reject,new Error('読みの確認結果が不正です。'));
   finish(resolve,texts.map(s=>data.rows[indices.get(s)]));
  };
  worker.postMessage(unique);
 });
}
