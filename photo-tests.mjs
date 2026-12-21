import {writer} from './persistence.mjs';

const labels={
 A:'Dolby Vision・カットなし',
 B:'Dolby Visionの設定を外す（色設定は元のまま）',
 C:'音声なし',
 D:'編集リストで2区間をつなぐ',
 E:'編集リストなしで2区間をつなぐ（前置きも表示）',
};
const names={A:'A_baseline.mov',B:'B_without_DV_config.mov',C:'C_no_audio.mov',D:'D_edit_list.mov',E:'E_no_edit_list.mov'};
export function mountPhotoTests({source,folder,run,isBusy,message}){
 const node=id=>document.getElementById(id);
 const start=node('photoTest'),batch=node('photoBatch'),rows=node('photoFiles'),status=node('photoStatus'),compare=node('photoCompare');
 const bar=node('photoProgress'),cancel=node('photoCancel');
 let clips=[], urls=[],sharing=false,working=false;
 const update=()=>{
  start.disabled=!source()||isBusy()||sharing;
  batch.disabled=isBusy()||sharing||clips.length!==5;
  for(const button of rows.querySelectorAll('button'))button.disabled=isBusy()||sharing;
 };
 const text=(s)=>{status.textContent=s;};
 const reset=()=>{
  for(const url of urls)URL.revokeObjectURL(url);
  urls=[];clips=[];rows.replaceChildren();compare.replaceChildren();batch.hidden=true;
  bar.hidden=true;cancel.hidden=true;text('');update();
 };
 async function share(list){
  if(sharing||isBusy())return;
  if(typeof navigator.share!=='function'){
   text('このブラウザーでは共有できません。「ファイルに保存」を使ってください。');return;
  }
  const payload={files:list.map(x=>x.file)};
  try{
   if(typeof navigator.canShare==='function'&&!navigator.canShare(payload)){
    text(list.length>1?'このSafariでは5本まとめて共有できません。下のA〜Eを1本ずつ共有してください。':'このSafariではこのMOVを直接共有できません。「ファイルに保存」から試してください。');
    return;
   }
   sharing=true;update();
   await navigator.share(payload);
   text('共有シートに渡しました。写真に入ったかは、この画面には通知されません。「写真」の最近保存した項目で確認してください。');
  }catch(e){
   text(e?.name==='AbortError'?'共有を閉じました。写真に入っていなければ、A〜Eを1本ずつ試してください。':'共有できませんでした。'+message(e)+'。'+(list.length>1?'A〜Eを1本ずつ試してください。':'「ファイルに保存」から試してください。'));
  }finally{sharing=false;update();}
 }
 batch.onclick=()=>void share(clips);
 const makeRow=(label,out,error)=>{
  const li=document.createElement('li'), p=document.createElement('span');
  p.textContent=label+'：'+labels[label]+(error?' ／ 作れませんでした：'+message(error):' ／ '+out.file.name+'（'+out.duration.toFixed(2)+'秒）');
  li.append(p);
  if(out){
   const actions=document.createElement('div');actions.className='row';
   const b=document.createElement('button');b.type='button';b.textContent=label+'を共有';b.onclick=()=>void share([out]);
   const a=document.createElement('a');a.className='button';a.textContent='ファイルに保存';const url=URL.createObjectURL(out.file);urls.push(url);
   a.href=url;a.download=out.file.name;actions.append(b,a);li.append(actions);
  }
  rows.append(li);
 };
 start.onclick=()=>{
  const file=source();if(!file||isBusy()||sharing)return;
  reset();text('元の動画の先頭と、切れ目を調べています…');bar.hidden=false;bar.removeAttribute('value');cancel.hidden=false;
  void run(async signal=>{
   working=true;
   try{
    const [{preparePhotoTests},{inspectMov,renderMovComparison}]=await Promise.all([import('./remux.mjs'),import('./mov-compare.mjs')]);
    const sourceInfo=await inspectMov(file);
    const cols=[{label:'元の動画',info:sourceInfo}];
    renderMovComparison(compare,cols);
    const tests=await preparePhotoTests(file,{signal});
    const dir=await folder().getDirectoryHandle('photo-tests-v11',{create:true});
    for(const [i,key] of [...'ABCDE'].entries()){
     if(signal.aborted)throw signal.reason;
     text(key+'を作成中…（'+(i+1)+'／5）');bar.value=i/5;
     let stream;
     try{
      const opened=await writer(dir,names[key]);stream=opened.stream;
      const result=await tests.write(key,stream,{onProgress:p=>{bar.value=(i+p)/5;}});
      const written=await opened.handle.getFile();
      const info=await inspectMov(written);
      const out={file:new File([written],names[key],{type:'video/quicktime'}),duration:result.durationSeconds};
      cols.push({label:key,info});clips.push(out);makeRow(key,out);
     }catch(e){
      await stream?.abort().catch(()=>{});
      try{await dir.removeEntry(names[key]);}catch{}
      if(signal.aborted)throw signal.reason;
      cols.push({label:key,info:null});makeRow(key,null,e);
     }
    }
    renderMovComparison(compare,cols);
    batch.hidden=clips.length!==5;
    text((clips.length===5?'5本できました。「A〜Eをまとめて共有」を押してください。':'作れた動画 '+clips.length+'／5本。各行の結果を確認してください。')+
      (tests.sourceHasAudio?'':' 元動画が無音ならAとCの音声条件は同じです。'));
   }catch(e){text(signal.aborted?'テストを中止しました。':'写真保存テストを始められませんでした。'+message(e));}
   finally{working=false;bar.hidden=true;cancel.hidden=true;}
  });
 };
 return {reset,update,cancel:()=>working};
}
