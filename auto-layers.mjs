import {invertRanges,mergeKeeps,repairShortKeeps} from './short-keeps.mjs';
import {subtractCuts} from './edit-state.mjs';
const near=(x,y)=>Math.abs(x-y)<1e-7;
const intersects=([a,b],[l,r])=>Math.min(b,r)-Math.max(a,l)>1e-7;
export function migrateLayers(state){
 if(state.autoLayers)return;
 state.autoLayers={silence:[],speech:[]};
 for(const q of state.cuts??[]){
  if(q[5]?.auto){const layer=q[2]==='無音'||q[2]==='短い無音'?'silence':'speech';state.autoLayers[layer].push(q);}
 }
 state.autoRuns={silence:!!state.autoLayers.silence.length,speech:!!state.autoLayers.speech.length};
}
export function combineLayers({manual,layers,overrides,voiceHoles=[],duration,grid,isQuiet,decode,encode}){
 const generated=['silence','speech'].flatMap(layer=>(layers[layer]||[]).map(q=>
   encode(...decode(q),q[2],{...q[5],auto:true,layer})));
 const retainedOverrides=mergeKeeps(overrides??[]);
 const protect=(list,spans)=>spans.reduce((all,[a,b])=>
   subtractCuts(all,a,b,decode,(l,r,q)=>encode(l,r,q[2],q[5])),list);
 const corroborated=generated.filter(q=>q[5]?.repeatedStart);
 const active=protect([...protect(generated.filter(q=>!q[5]?.repeatedStart),voiceHoles),...corroborated],retainedOverrides);
 const uncovered=invertRanges([...manual,...active].map(decode),duration);
 let repair={keep:uncovered,events:[]};
 let fitted=active;
 const adjusted=[];
 if(grid?.length>1&&active.length&&uncovered.length){
  repair=repairShortKeeps(uncovered,grid,span=>!retainedOverrides.some(x=>intersects(x,span))&&!voiceHoles.some(x=>intersects(x,span))&&isQuiet(span));
  if(repair.events.length){
   const targets=invertRanges(repair.keep,duration);
   fitted=[];
   // Only alter automatic cuts; manual decisions remain intact.
   for(const q of active){
    const [a,b]=decode(q);
    for(const [l,r] of targets){
     if(l>=b)break;if(r<=a)continue;
     const x=Math.max(a,l),y=Math.min(b,r);
     if(y-x>1e-7)fitted.push(near(a,x)&&near(b,y)?q:encode(x,y,q[2],q[5]));
    }
   }
   for(const e of repair.events){
    if(e.mode==='quiet')adjusted.push(encode(...e.span,'短い無音',{auto:true,derived:true,level:'certain'}));
   }
  }
 }
 const cuts=[...manual,...fitted,...adjusted].sort((a,b)=>decode(a)[0]-decode(b)[0]);
 const markers=[...generated,...adjusted].map(q=>{
  const [start,end]=decode(q);
  return {start,end,label:q[2],level:q[5]?.level,layer:q[5]?.layer,reason:q[5]?.reason};
 });
 return {cuts,markers,events:repair.events};
}
