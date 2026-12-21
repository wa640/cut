// Bundled version of Python; its filesystem mounts the local PCM as a Blob,
// seekable in slices. The whole video's audio is not copied into WASM.
import {loadPyodide} from "./vendor-detector/pyodide.mjs";
const D = new URL("./vendor-detector/", import.meta.url);
const stage = (progress) => postMessage({progress});
function url(name) { return new URL(name, D).href; }

const BOOT = `
import json, math, os, sys, threading, zipfile
from pathlib import Path
os.environ["SILENCECUT_RELEASE"] = "ANCHOR12"
sys.path.insert(0,"/stage12")
with zipfile.ZipFile("/packages/stage12-python.zip") as z: z.extractall("/stage12")
`;
const RUN = `
import engine, filler, blocks6, review8
options=json.loads(Path("/request.json").read_text(encoding="utf-8"))
a=options["analysis"]
settings={**engine.DEFAULT,**(options.get("settings") or {})}
values=sorted(a["rms"])
if a.get("floor") is None:
    a["floor"]=values[int((len(values)-1)*.18)]
if a.get("threshold") is None:
    noise=a["floor"]
    speech=values[int((len(values)-1)*.75)]
    a["threshold"]=round(max(-86,min(-25,noise+7,speech-8)) if speech-noise>9 else max(-86,min(-30,noise+3)),1)
base=options["originalWords"]
if options["kind"]=="plan":
    groups,work,voice,quiet=review8.speechmap(a,base)
    result={"groups":groups,"work":work,"voice":voice,"quiet":quiet}
else:
    folder=Path("/media")
    event=threading.Event()
    groups=options["groups"]
    for g in groups:
        g.setdefault("live",max(0,g["end"]-g["start"]))
        g.setdefault("cross",False)
        g.setdefault("text",g.get("second",""))
        g.setdefault("second_words",g.get("words",[]))
        g.setdefault("second", "".join(w.get("text","") for w in g["second_words"]))
    f=blocks6.useful_floor(a)
    voice=max(-72,min(-49,f+17))
    quiet=max(-93,min(voice-3,f+14))
    info={"voice":voice,"quiet":quiet,"voiceThreshold":voice,"quietThreshold":quiet,
          **(options.get("info") or {})}
    fresh=filler.detect(a,base,folder,settings,event,reduced=True,safe=True)
    repeats,audit=review8.compare(a,folder,groups,options["words"],info,event)
    for item in fresh:
        if item.get("source")=="audio" or any(w in item.get("reason","") for w in ("「こう」","「うん」")):
            item["confidence"]="review"
    fresh=[f for f in fresh if not any(max(f["a"],r["a"])<min(f["b"],r["b"]) for r in repeats)]
    fresh.extend(repeats)
    prev=options.get("previous")
    if prev is None:
        prev=engine.cut_candidates(a,settings)
    manual=[x for x in prev if x["manual"] or x.get("adjusted") or
            (x["type"]!="無音" and (x["state"]!="candidate" or x.get("mark")))]
    fresh=[r for r in fresh if not any(max(r["a"],m["a"])<min(r["b"],m["b"]) for m in manual)]
    candidates=filler.merge(prev,fresh,a)
    fps=a["meta"]["fps"]
    for item in candidates:
        item["startSeconds"]=item["a"]/fps
        item["endSeconds"]=item["b"]/fps
    # Tokenize the unedited first transcript; the detector's second pass must
    # not silently supply a different spelling or different word boundaries.
    from janome.tokenizer import Tokenizer
    morphs=list(Tokenizer(mmap=True).tokenize("".join(str(w.get("text","")) for w in base),wakati=True))
    result={"candidates":candidates,"audit":audit,"morphs":morphs}
json.dumps(result,ensure_ascii=False,allow_nan=False,separators=(",",":"))
`;
self.onmessage = async ({data}) => {
  const {pcm, ...request} = data;
  try {
    stage({phase:"候補探しの準備",fraction:0.04});
    const py=await loadPyodide({indexURL:D.href,enablePackages:[]});
    const fs=py.FS;
    fs.mkdirTree("/packages");
    fs.mkdirTree("/media");
    const names=["stage12-python.zip",...(request.kind==="detect"?["Janome-0.5.0-py2.py3-none-any.whl"]:[])];
    const blobs=await Promise.all(names.map(async(name)=>{
      const r=await fetch(url(name),{credentials:"same-origin"});
      if (!r.ok) throw new Error("必要な部品が見つかりません: "+name);
      return {name,data:await r.blob()};
    }));
    fs.mount(fs.filesystems.WORKERFS,{blobs},"/packages");
    if (request.kind==="detect") {
      fs.mount(fs.filesystems.WORKERFS,{blobs:[{name:"sound.pcm",data:pcm}]},"/media");
    }
    fs.writeFile("/request.json",JSON.stringify(request));
    py.runPython(BOOT);
    if (request.kind==="detect") {
      stage({phase:"日本語辞書を準備",fraction:0.23});
      py.runPython(`
# Janome's read-only mmap dictionary uses regular files. Only the
# small dictionary indexes and compressed lexicon enter local WASM.
with zipfile.ZipFile("/packages/Janome-0.5.0-py2.py3-none-any.whl") as z:
    for name in z.namelist():
        if name.startswith("janome/"): z.extract(name,"/stage12")
`);
    }
    stage({phase:"候補探し",fraction:0.35});
    const result=JSON.parse(py.runPython(RUN));
    if (request.kind==="detect") fs.unmount("/media");
    fs.unmount("/packages");
    stage({phase:"候補探し完了",fraction:1});
    postMessage({result});
  } catch(e) {
    console.error(e);
    postMessage({error:"端末内で候補を探せませんでした。詳しい情報を表示してください。", detail:String(e).slice(-2000)});
  }
};
