export function mountTextEdit(root,{onEdit,onPreview,onHold=onPreview}){
 const d=root.ownerDocument, make=(tag,cls,text)=>{const e=d.createElement(tag);e.className=cls;if(text)e.textContent=text;return e;};
 const toolbar=make('div','touch-tools'),mode=make('button','touch-mode','なぞって範囲を編集'),guide=make('p','touch-guide','タップ：削る・戻す ／ 長押し：黄色の理由を読む ／ ダブルタップ：つなぎ目を聞く。');
 const keys=make('p','touch-guide','キーボード：矢印で移動、Shift＋矢印で範囲、Enterで編集、Pで試聴。');
 const reader=make('div','touch-reader');reader.setAttribute('role','group');reader.setAttribute('aria-label','語ごとの全文編集');
 mode.type='button';mode.setAttribute('aria-pressed','false');toolbar.append(mode,guide,keys);root.replaceChildren(toolbar,reader);root.classList.add('touch-editor');
 let data=[],buttons=[],press=null,pending=null,highlighted=[],focusId=null,keyAnchor=null,sweep=false;
 const indexOf=e=>{const node=e?.closest?.('[data-touch-index]');return node&&reader.contains(node)?Number(node.dataset.touchIndex):-1;};
 const slot=id=>data.findIndex(t=>t.id===id);
 const point=e=>indexOf(d.elementFromPoint(e.clientX,e.clientY));
 function select(a,b){
  for(const i of highlighted)buttons[i]?.classList.remove('touch-selected');highlighted=[];
  if(a>=0&&b>=0)for(let i=Math.min(a,b);i<=Math.max(a,b);i++){buttons[i]?.classList.add('touch-selected');highlighted.push(i);}
 }
 function focus(i){
  if(!buttons[i])return;
  for(const b of buttons)if(b.tabIndex===0)b.tabIndex=-1;
  focusId=data[i].id;buttons[i].tabIndex=0;buttons[i].focus();
 }
 function edit(a,b=a){
  if(!data[a]||!data[b])return;
  const want=!data[a].cut,targets=data.slice(Math.min(a,b),Math.max(a,b)+1);
  keyAnchor=null;select(-1,-1);onEdit(targets,want);
 }
 function clearPending(commit=false){const p=pending;if(!p)return;pending=null;clearTimeout(p.timer);if(commit)edit(slot(p.id));}
 function clearPress(){if(!press)return;clearTimeout(press.timer);const id=press.pointer;press=null;if(reader.hasPointerCapture?.(id))reader.releasePointerCapture(id);}
 mode.onclick=()=>{
  sweep=!sweep;mode.setAttribute('aria-pressed',String(sweep));reader.classList.toggle('touch-sweep',sweep);
  mode.textContent=sweep?'なぞるモードを終了':'なぞって範囲を編集';
  guide.textContent=sweep?'行をまたいで範囲を選べます。スクロールするときはモードを終了。':'タップ：削る・戻す ／ 長押し：黄色の理由を読む ／ ダブルタップ：つなぎ目を聞く。';
 };
 reader.onpointerdown=e=>{
  if(press||!e.isPrimary||e.button!==0)return;
  let i=indexOf(e.target);if(i<0)return;
  const id=data[i].id,double=pending?.id===id;
  clearPending(!double);i=slot(id);if(i<0)return;
  keyAnchor=null;select(-1,-1);focusId=id;
  const p={pointer:e.pointerId,startId:id,endId:id,x:e.clientX,y:e.clientY,type:e.pointerType,double,drag:false,held:false};
  p.timer=setTimeout(()=>{const t=data[slot(p.startId)];if(press!==p||p.drag||!t)return;p.held=true;onHold(t);},550);
  press=p;try{reader.setPointerCapture(e.pointerId)}catch{}
 };
 reader.onpointermove=e=>{
  const p=press;if(!p||p.pointer!==e.pointerId||p.held)return;
  const dx=Math.abs(e.clientX-p.x),dy=Math.abs(e.clientY-p.y);
  if(!p.drag&&Math.max(dx,dy)<8)return;
  clearTimeout(p.timer);
  if(!p.drag&&p.type==='touch'&&!sweep&&dy>dx){clearPress();return;}
  p.drag=true;const i=point(e);if(i>=0)p.endId=data[i].id;
  select(slot(p.startId),slot(p.endId));
 };
 reader.onpointerup=e=>{
  const p=press;if(!p||p.pointer!==e.pointerId)return;
  clearPress();
  const a=slot(p.startId);if(a<0||p.held)return;
  if(p.drag){const i=point(e);edit(a,i>=0?i:slot(p.endId));return;}
  if(p.double){onPreview(data[a]);return;}
  pending={id:p.startId,timer:setTimeout(()=>clearPending(true),310)};
 };
 reader.onpointercancel=reader.onlostpointercapture=e=>{if(press?.pointer===e.pointerId){clearPress();select(-1,-1);}};
 reader.oncontextmenu=e=>{if(indexOf(e.target)>=0)e.preventDefault();};
 reader.onclick=e=>{if(e.detail!==0)return;const i=indexOf(e.target);if(i>=0)edit(keyAnchor??i,i);};
 reader.onkeydown=e=>{
  const i=indexOf(e.target);if(i<0)return;
  if(['ArrowLeft','ArrowRight','ArrowUp','ArrowDown','Home','End'].includes(e.key)){
   e.preventDefault();const j=e.key==='Home'?0:e.key==='End'?data.length-1:Math.max(0,Math.min(data.length-1,i+(['ArrowRight','ArrowDown'].includes(e.key)?1:-1)));
   keyAnchor=e.shiftKey?(keyAnchor??i):null;select(keyAnchor??-1,j);focus(j);
  }else if(e.key==='Enter'||e.key===' '){e.preventDefault();if(!e.repeat)edit(keyAnchor??i,i);}
  else if(e.key==='?'||e.key==='ContextMenu'){e.preventDefault();if(!e.repeat)onHold(data[i]);}
  else if(e.key.toLowerCase()==='p'){e.preventDefault();if(!e.repeat)onPreview(data[i]);}
  else if(e.key==='Escape'){keyAnchor=null;select(-1,-1);}
 };
 return {render(tokens,{remainingOnly=false}={}){
  const next=tokens.filter(t=>!remainingOnly||!t.cut);
  if(next.length&&next.length===data.length&&next.every((t,i)=>t.id===data[i].id&&t.text===data[i].text&&!!t.gap===!!data[i].gap&&!!t.reviewHint===!!data[i].reviewHint)){
   for(const [i,t] of next.entries()){
    if(t.cut===data[i].cut&&t.level===data[i].level)continue;
    const b=buttons[i],kind=t.cut?(t.level==='review'?'迷う・削る':'削る'):t.reviewHint?'候補・残す':'残す';
    b.classList.toggle('touch-cut',!!t.cut);b.classList.toggle('touch-review',t.cut&&t.level==='review');
    b.setAttribute('aria-pressed',String(!!t.cut));b.setAttribute('aria-label',(t.text||'間')+'：'+kind);
    b.title=kind+'・'+t.start.toFixed(2)+'秒';
   }
   data=next;return;
  }
  const restoreFocus=reader.contains(d.activeElement);
  highlighted=[];keyAnchor=null;data=next;buttons=[];
  if(pending&&slot(pending.id)<0)clearPending();
  if(press&&slot(press.startId)<0)clearPress();
  mode.disabled=!data.length;
  if(!data.length){reader.replaceChildren(make('p','touch-empty',tokens.length?'残る文章はありません。':'文字起こしをすると、ここに全文が表示されます。'));return;}
  const frag=d.createDocumentFragment();let iFocus=slot(focusId);if(iFocus<0)iFocus=0;
  for(const [i,t] of data.entries()){
   const b=make('button','touch-word',t.text||'（間）');b.type='button';b.dataset.touchIndex=String(i);b.tabIndex=i===iFocus?0:-1;
   const kind=t.cut?(t.level==='review'?'迷う・削る':'削る'):t.reviewHint?'候補・残す':'残す';
   b.classList.toggle('touch-gap',!!t.gap);b.classList.toggle('touch-untranscribed',!!t.untranscribed);b.classList.toggle('touch-hint',!!t.reviewHint);b.classList.toggle('touch-cut',!!t.cut);b.classList.toggle('touch-review',t.cut&&t.level==='review');
   b.setAttribute('aria-pressed',String(!!t.cut));b.setAttribute('aria-label',(t.text||'間')+'：'+kind);b.title=Number.isFinite(t.start)?kind+'・'+t.start.toFixed(2)+'秒':kind;
   frag.append(b);buttons.push(b);
  }
  reader.replaceChildren(frag);
  if(restoreFocus)buttons[iFocus]?.focus({preventScroll:true});
 }};
}
