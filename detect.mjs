// Stage 12 local candidate engine bridge. No audio leaves the worker.
export const DETECTOR_ASSETS = [
  "./detect.mjs",
  "./detect-worker.mjs",
  "./vendor-detector/pyodide.mjs",
  "./vendor-detector/pyodide.asm.js",
  "./vendor-detector/pyodide.asm.wasm",
  "./vendor-detector/pyodide-lock.json",
  "./vendor-detector/python_stdlib.zip",
  "./vendor-detector/stage12-python.zip",
  "./vendor-detector/Janome-0.5.0-py2.py3-none-any.whl",
];

function invoke(kind, payload, signal, onProgress) {
  const aborted = () => new DOMException("候補探しを中止しました。", "AbortError");
  if (signal?.aborted) return Promise.reject(aborted());
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL("./detect-worker.mjs", import.meta.url), {type:"module"});
    let finished = false;
    function finish(error, result) {
      if (finished) return;
      finished = true;
      signal?.removeEventListener("abort", abort);
      worker.terminate();
      if (error) reject(error);
      else resolve(result);
    }
    const abort = () => finish(aborted());
    signal?.addEventListener("abort", abort, {once:true});
    if (signal?.aborted) return abort();
    worker.onmessage = ({data}) => {
      if (data?.progress != null) { onProgress?.(data.progress); return; }
      if (data?.error) {
        const e = new Error(data.error);
        if (data.detail) e.detail = data.detail;
        finish(e);
      } else if (data?.result) finish(null, data.result);
    };
    worker.onerror = (event) => finish(new Error(event.message || "候補探しの部品を開けません。"));
    worker.onmessageerror = () => finish(new Error("候補探しに必要なデータを渡せません。"));
    try { worker.postMessage({kind, ...payload}); }
    catch (error) { finish(error); }
  });
}

function checkAnalysis(input) {
  const a = input.analysis ?? input.a;
  if (!a?.meta || !Number.isFinite(a.meta.fps) || a.meta.fps<=0 || !Number.isFinite(a.meta.duration) ||
      a.meta.duration<=0 || !Number.isInteger(a.meta.frames) || a.meta.frames<1 ||
      !Number.isFinite(a.step) || a.step<=0 ||
      !a.rms?.length || a.rms.length !== a.peaks?.length)
    throw new Error("音量のデータや動画の長さがそろっていません。");
  // Python requires ordinary JS arrays when copying the small analysis metadata.
  return {...a,rms:Array.from(a.rms),peaks:Array.from(a.peaks)};
}

export async function detectCandidates(input) {
  const analysis = checkAnalysis(input);
  if (!(input.pcm instanceof Blob) || !input.pcm.size || input.pcm.size%4 !== 0)
    throw new Error("候補探し用の音声データが見つかりません。");
  const groups = input.groups ?? [];
  if (!Array.isArray(groups)) throw new Error("二度目の文字起こしが見つかりません。");
  const words = input.words ?? groups.flatMap(g => g.second_words ?? g.words ?? []);
  const originalWords = input.originalWords ?? words;
  return invoke("detect",{analysis,groups,words,originalWords,pcm:input.pcm,settings:input.settings,
    info:input.info,previous:input.previous},input.signal,input.onProgress);
}

export async function planSpeech(input) {
  const analysis = checkAnalysis(input);
  return invoke("plan",{analysis,originalWords:input.originalWords ?? []},input.signal,input.onProgress);
}
