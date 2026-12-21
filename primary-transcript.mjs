// Preserve primary transcript order even if inferred timestamps overlap or regress.
// Extra items never replace primary words. Place an item only between the same
// prefix and suffix of the original order; this is independent of cut status.
export function insertTranscriptExtras(primary,extras){
 const out=[],side=extras.slice().sort((a,b)=>a.start-b.start||a.end-b.end);
 let j=0;
 for(const w of primary){
  while(j<side.length&&side[j].end<=w.start+1e-6)out.push(side[j++]);
  out.push(w);
 }
 return out.concat(side.slice(j));
}
const isWord=w=>String(w?.text??'').normalize('NFKC').replace(/[\s\p{P}\p{S}▁]/gu,'').length>0;
export function emptyPrimaryHoles(holes,words){
 // A zero-length or low-confidence word is still a word. The RMS/coverage
 // estimator cannot count it as timed speech, but a retry must respect it.
 // When timing is completely unknown, do not infer a safe gap from that list.
 const spoken=words.filter(isWord);
 if(spoken.some(w=>!Number.isFinite(w.start)))return [];
 return holes.filter(h=>!spoken.some(w=>{
  const a=w.start,b=Math.max(a,Number.isFinite(w.end)?w.end:a);
  return b-a>=.012?Math.min(b,h.end)-Math.max(a,h.start)>1e-6:a>=h.start-1e-6&&a<h.end-1e-6;
 }));
}
