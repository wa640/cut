const RATE=16000;
export async function makeAudioCheck(file,seconds=10){
 const n=Math.min(Math.floor(file.size/2),Math.round(seconds*RATE));
 if(n<1)throw Error('確認用の音声がありません。');
 const part=file.slice(0,n*2),raw=new DataView(await part.arrayBuffer());
 let peak=0,squares=0,nonzero=0;
 for(let i=0;i<n;i++){
  const v=Math.abs(raw.getInt16(i*2,true))/32768;
  peak=Math.max(peak,v);squares+=v*v;if(v>0)nonzero++;
 }
 const head=new ArrayBuffer(44),d=new DataView(head),s=(o,x)=>{for(let i=0;i<x.length;i++)d.setUint8(o+i,x.charCodeAt(i));};
 s(0,'RIFF');d.setUint32(4,36+n*2,true);s(8,'WAVE');s(12,'fmt ');d.setUint32(16,16,true);
 d.setUint16(20,1,true);d.setUint16(22,1,true);d.setUint32(24,RATE,true);d.setUint32(28,RATE*2,true);
 d.setUint16(32,2,true);d.setUint16(34,16,true);s(36,'data');d.setUint32(40,n*2,true);
 return {sound:new Blob([head,part],{type:'audio/wav'}),peak,rms:Math.sqrt(squares/n),nonzero:nonzero/n,seconds:n/RATE,frames:n};
}
export function bracketOnly(text){
 const s=String(text||'').trim().replace(/[。、,.!！?？\s]/g,'');
 return /^(?:(?:\([^()]+\)|\[[^\[\]]+\]|【[^【】]+】|〈[^〈〉]+〉))+$/.test(s.normalize('NFKC'));
}
export function repeatedBrackets(lines){
 let n=0;
 for(const row of lines){
  if(row.annotationOnly||bracketOnly(row.text))n++;
  else if(String(row.text||'').trim())n=0;
 }
 return n>=2;
}
