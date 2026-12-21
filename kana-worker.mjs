import {loadPyodide} from './vendor-detector/pyodide.mjs';
const D=new URL('./vendor-detector/',import.meta.url);
const NAME='Janome-0.5.0-py2.py3-none-any.whl';
const progress=(fraction,phase)=>postMessage({progress:{fraction,phase}});
const PY=String.raw`
import json, re, unicodedata as ud, zipfile, sys
sys.path.insert(0,"/dict")
with zipfile.ZipFile("/pkg/whl") as z:
    for name in z.namelist():
        if name.startswith("janome/"): z.extract(name,"/dict")
from janome.tokenizer import Tokenizer
t=Tokenizer(mmap=True)
def hira(s):
    return ''.join(chr(ord(c)-96) if 'ァ'<=c<='ヶ' else c for c in ud.normalize('NFKC',s))
def reading(text):
    code=ud.normalize('NFKC',text)
    segments=[]; unknown=False
    for q in t.tokenize(code):
        surface=q.surface
        sounds=hira(surface if q.reading=='*' else q.reading)
        raw=''.join(c for c in sounds if ud.category(c)[0] in 'LMN' or c=='ー')
        # Leave unresolved kanji and Latin fragments unmatchable, not as guesses.
        if raw and not re.fullmatch(r'[ぁ-ゖー]+',raw):
            unknown=True
        segments.append((surface,raw))
    raw=''.join(r for _,r in segments)
    # A contextual colloquial alternative, not blanket equivalence:
    # exact standalone 何か may mean なんか. Caller handles guards.
    alternates=['なんか'] if code.strip()=='何か' and raw=='なにか' else []
    return {"reading":raw if not unknown else None, "unknown":unknown or not raw, "alternates":alternates}
def run(xs): return [reading(x) for x in xs]
`;
self.onmessage=async({data})=>{
 try{
  progress(.03,'日本語辞書を準備');
  const py=await loadPyodide({indexURL:D.href,enablePackages:[]});
  const f=await fetch(new URL(NAME,D),{credentials:'same-origin'});
  if(!f.ok)throw Error('日本語辞書が見つかりません。');
  py.FS.mkdir('/pkg');py.FS.mount(py.FS.filesystems.WORKERFS,{blobs:[{name:'whl',data:await f.blob()}]},'/pkg');
  py.runPython(PY);
  const rows=[];
  for(let i=0;i<data.length;i+=128){
   py.globals.set('batch',JSON.stringify(data.slice(i,i+128)));
   rows.push(...JSON.parse(py.runPython('json.dumps(run(json.loads(batch)),ensure_ascii=False)')));
   progress(.25+.75*Math.min(1,(i+128)/data.length),'日本語の読みを確認');
  }
  postMessage({rows});
 }catch(e){postMessage({error:'日本語の読みを確認できませんでした。 '+String(e).slice(-400)});}
};
