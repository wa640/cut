const clamp=(n,a,b)=>Math.max(a,Math.min(b,n));
export function planCutPreview(cuts,target,duration,radius=3){
 if(!Number.isFinite(duration)||duration<=0||!Number.isFinite(radius)||radius<=0)return [];
 const sorted=cuts.filter(q=>Number.isFinite(q[0])&&Number.isFinite(q[1])&&q[1]>q[0]).map(([a,b])=>[clamp(a,0,duration),clamp(b,0,duration)]).filter(([a,b])=>b>a).sort((x,y)=>x[0]-y[0]);
 const merged=[];
 for(const [a,b] of sorted){const last=merged.at(-1);if(last&&a<=last[1])last[1]=Math.max(last[1],b);else merged.push([a,b]);}
 const t=clamp(Array.isArray(target)?(Number(target[0])+Number(target[1]))/2:Number(target),0,duration);
 if(!Number.isFinite(t))return [];
 const anchor=t-merged.reduce((n,[a,b])=>n+Math.max(0,Math.min(t,b)-a),0);
 const start=Math.max(0,anchor-radius),end=anchor+radius;
 const keep=[];let source=0,output=0;
 for(const [a,b] of [...merged,[duration,duration]]){
  const n=a-source;
  if(n>0){const l=Math.max(start,output),r=Math.min(end,output+n);if(r-l>1e-6)keep.push([source+l-output,source+r-output]);output+=n;}
  source=b;
 }
 return keep;
}
export function createCutPreview(video,{onStatus=()=>{},onEnd=()=>{}}={}){
 let job=null,timer=0,frame=0;
 const stop=()=>{clearTimeout(timer);timer=0;cancelAnimationFrame(frame);frame=0;};
 const destroyed=j=>job!==j||!j||j.done;
 function close(){
  const j=job;job=null;stop();
  if(!j)return;
  video.pause();video.muted=j.muted;video.removeAttribute('src');video.load();URL.revokeObjectURL(j.url);
 }
 function playMedia(j){
  void video.play()?.catch(e=>{if(!destroyed(j)&&e?.name!=='AbortError')onStatus('自動で再生できない場合は、動画の再生ボタンを押してください。');});
 }
 function finish(j){
  if(destroyed(j))return;
  j.done=true;stop();video.pause();video.muted=j.muted;
  onStatus('つなぎ目の試聴が終わりました。');onEnd();
 }
 function arrived(j){
  if(destroyed(j)||!j.seeking||video.seeking||j.index<0)return;
  const [a,b]=j.ranges[j.index];
  if(video.currentTime<a-.06||video.currentTime>b+.04){jump(j,j.index);return;}
  j.seeking=false;video.muted=j.muted;
  onStatus('カット後のつなぎ目を試聴中。');
  if(video.paused)playMedia(j);else schedule(j);
 }
 function jump(j,i){
  if(destroyed(j))return;
  stop();if(i>=j.ranges.length){finish(j);return;}
  j.index=i;j.seeking=true;video.muted=true;
  const from=j.ranges[i][0];
  try{
   if(Math.abs(video.currentTime-from)>.009||video.seeking)video.currentTime=from;
   if(!video.seeking)arrived(j);
  }catch{
   close();onStatus('この動画のつなぎ目を開けませんでした。');
  }
 }
 function schedule(j){
  stop();
  if(destroyed(j)||j.seeking||j.index<0||video.paused||video.seeking)return;
  const remaining=j.ranges[j.index][1]-video.currentTime;
  if(remaining<=.025){jump(j,j.index+1);return;}
  if(remaining<.18)frame=requestAnimationFrame(()=>schedule(j));
  else timer=setTimeout(()=>schedule(j),Math.min(140,Math.max(15,remaining*1000/(video.playbackRate||1)-38)));
 }
 video.addEventListener('loadedmetadata',()=>{
  const j=job;if(destroyed(j)||j.index>=0)return;
  const duration=Number.isFinite(video.duration)?Math.min(video.duration,j.duration):j.duration;
  j.ranges=planCutPreview(j.cuts,j.target,duration);
  if(!j.ranges.length){close();onStatus('この周辺には再生できる映像がありません。');return;}
  jump(j,0);
 });
 video.addEventListener('seeking',()=>{
  const j=job;if(destroyed(j)||j.index<0||j.seeking)return;
  video.muted=true;const t=video.currentTime;
  const i=j.ranges.findIndex(([a,b])=>a<=t&&t<b);
  if(i>=0){j.index=i;j.seeking=true;}
  else{const k=j.ranges.findIndex(([a])=>a>t);if(k>=0)jump(j,k);else finish(j);}
 });
 video.addEventListener('seeked',()=>{if(job){arrived(job);schedule(job);}});
 video.addEventListener('play',()=>{
  if(!job)return;
  if(job.done){job.done=false;jump(job,0);return;}
  schedule(job);
 });
 for(const type of ['playing','timeupdate','ratechange'])video.addEventListener(type,()=>{if(job)schedule(job);});
 video.addEventListener('pause',stop);
 video.addEventListener('ended',()=>{if(job)finish(job);});
 video.addEventListener('error',()=>{if(job){close();onStatus('このブラウザでプレビューを再生できません。');}});
 return {
  play(file,cuts,target,duration){
   close();
   if(!file||!planCutPreview(cuts,target,duration).length){onStatus('この周辺には再生できる映像がありません。');return;}
   const j=job={url:URL.createObjectURL(file),muted:video.muted,cuts,target,duration,ranges:[],index:-1,seeking:true,done:false};
   video.muted=true;video.playsInline=true;video.controls=true;video.preload='auto';
   onStatus('カット後のつなぎ目を準備しています…');video.src=j.url;
   playMedia(j);
  },close,
 };
}
