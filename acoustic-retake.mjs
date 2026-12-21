const SR=16000,N=512,W=400,H=160,K=12,B=26;
const hz=m=>700*Math.expm1(m/1127);
const bands=Array.from({length:B+2},(_,i)=>hz(Math.log1p(7600/700)*1127*i/(B+1))*N/SR);
const windows=Array.from({length:W},(_,i)=>.54-.46*Math.cos(2*Math.PI*i/(W-1)));
const dct=Array.from({length:K},(_,k)=>Array.from({length:B},(_,i)=>Math.cos(Math.PI*(k+1)*(i+.5)/B)));
const rev=Array.from({length:N},(_,i)=>{let j=0;for(let b=1;b<N;b*=2){j=j*2+(i&1);i>>=1;}return j;});
const rot=Array.from({length:N/2},(_,i)=>[Math.cos(-2*Math.PI*i/N),Math.sin(-2*Math.PI*i/N)]);
const db=(x)=>20*Math.log10(Math.max(1e-9,x));
function rms(x){let v=0;for(const a of x)v+=a*a;return Math.sqrt(v/Math.max(1,x.length));}
const quant=(xs,p)=>xs[Math.floor(p*(xs.length-1))];
function mfcc(pcm){
 const re=new Float64Array(N),im=new Float64Array(N),amp=new Float64Array(N/2),f=new Float64Array(B);
 const frames=[],vol=[],flat=[];
 for(let p=0;p+W<=pcm.length;p+=H){
  const v=db(rms(pcm.subarray(p,p+W)));vol.push(v);
  for(let i=0;i<N;i++){re[rev[i]]=i<W?(pcm[p+i]-.96*(pcm[p+i-1]||0))*windows[i]:0;im[i]=0;}
  for(let len=2;len<=N;len*=2){
   const half=len/2;
   for(let a=0;a<N;a+=len)for(let k=0;k<half;k++){
    const j=a+k,h=j+half,[c,s]=rot[k*N/len],x=re[h]*c-im[h]*s,y=re[h]*s+im[h]*c;
    re[h]=re[j]-x;im[h]=im[j]-y;re[j]+=x;im[j]+=y;
   }
  }
  let sum=0,logs=0;
  for(let i=1;i<N/2;i++){amp[i]=re[i]**2+im[i]**2+1e-11;sum+=amp[i];logs+=Math.log(amp[i]);}
  flat.push(Math.exp(logs/(N/2-1))/(sum/(N/2-1)));
  for(let i=0;i<B;i++){
   const l=bands[i],c=bands[i+1],r=bands[i+2];let z=1e-10;
   for(let j=Math.max(1,Math.ceil(l));j<Math.ceil(r);j++)z+=amp[j]*(j<=c?(j-l)/(c-l):(r-j)/(r-c));
   f[i]=Math.log(z);
  }
  frames.push(dct.map(row=>row.reduce((q,x,i)=>q+x*f[i],0)/Math.sqrt(B)));
 }
 if(frames.length<20)return null;
 const sorted=vol.slice().sort((a,b)=>a-b),loud=quant(sorted,.80);
 if(loud< -47||vol.filter(x=>x>=loud-13).length<frames.length*.68||quant(flat.slice().sort((a,b)=>a-b),.50)>.52)return null;
 let lo=0,hi=frames.length;
 while(lo<hi&&vol[lo]<loud-15)lo++;
 while(hi>lo&&vol[hi-1]<loud-15)hi--;
 const a=frames.slice(lo,hi),vl=vol.slice(lo,hi).sort((a,b)=>a-b);
 if(a.length<22||quant(vl,.90)-quant(vl,.10)<3.3)return null;
 const means=Array(K).fill(0),sig=Array(K).fill(0);
 for(const row of a)for(let k=0;k<K;k++)means[k]+=row[k]/a.length;
 for(const row of a)for(let k=0;k<K;k++)sig[k]+=(row[k]-means[k])**2/a.length;
 if(Math.sqrt(sig.slice(0,7).reduce((x,y)=>x+y,0)/7)<1.1)return null;
 const norm=a.map(row=>row.map((x,k)=>(x-means[k])/Math.max(Math.sqrt(sig[k]),.7)));
 return {loud,means,sig,frames:norm.map((row,i)=>{
  const x=norm[Math.max(0,i-2)],y=norm[Math.min(norm.length-1,i+2)];
  return row.concat(row.map((_,k)=>(y[k]-x[k])*.55));
 })};
}
function dtw(a,b){
 if(Math.min(a.length,b.length)/Math.max(a.length,b.length)<.82)return Infinity;
 let prev=new Float64Array(b.length+1).fill(Infinity);prev[0]=0;
 for(let i=1;i<=a.length;i++){
  const row=new Float64Array(b.length+1).fill(Infinity),center=i*b.length/a.length,band=Math.ceil(Math.max(a.length,b.length)*.12);
  for(let j=Math.max(1,Math.floor(center-band));j<=Math.min(b.length,Math.ceil(center+band));j++){
   let sq=0;for(let k=0;k<a[i-1].length;k++)sq+=(a[i-1][k]-b[j-1][k])**2;
   row[j]=Math.sqrt(sq/a[i-1].length)+Math.min(prev[j-1],row[j-1]+.14,prev[j]+.14);
  }
  prev=row;
 }
 return prev[b.length]/Math.max(a.length,b.length);
}
const strip=x=>String(x||'').normalize('NFKC').replace(/[ァ-ヶ]/g,c=>String.fromCharCode(c.charCodeAt(0)-96)).replace(/[\p{P}\p{Z}\p{S}]/gu,'');
function evidence(words,a,b){
 const rows=words.filter(x=>Number.isFinite(x.start)&&Number.isFinite(x.end)&&x.end>x.start&&Math.min(b,x.end)-Math.max(a,x.start)>.015);
 const text=strip(rows.map(x=>x.text).join(''));
 const trusted=rows.filter(x=>x.timed!==false&&!x.needsReview&&(x.p===undefined||x.p>=.46));
 let covered=0,end=a;
 for(const q of trusted){const s=Math.max(a,q.start,end),z=Math.min(b,q.end);if(z>s){covered+=z-s;end=z;}}
 return {text,well:text.length>=3&&trusted.length>=rows.length*.75&&covered/(b-a)>=.53};
}
function incompatible(a,b){
 if(Math.min(a.length,b.length)<2)return false;
 if(a.includes(b)||b.includes(a))return false;
 const shorter=a.length<=b.length?a:b,longer=a.length<=b.length?b:a;
 return ![...shorter].some((x,i)=>i&&longer.includes(shorter.slice(i-1,i+1)));
}
export async function detectAcousticRetakes({voice=[],words=[],readPcm,signal}={}){
 if(typeof readPcm!=='function')throw new TypeError('readPcm is required');
 const check=()=>{if(signal?.aborted)throw signal.reason??new DOMException('Aborted','AbortError');};
 const groups=voice.filter(q=>Array.isArray(q)&&Number.isFinite(q[0])&&Number.isFinite(q[1])&&q[1]>q[0]).slice().sort((a,b)=>a[0]-b[0]);
 words=words.slice().sort((a,b)=>(a.start??0)-(b.start??0));
 const result=[];let cache=null;
 async function segment(i){if(cache?.i===i)return cache.ac;const [a,b]=groups[i],ac=mfcc(await readPcm(a,b));check();cache={i,ac};return ac;}
 for(let i=0;i+1<groups.length;i++){
  check();
  const [a,b]=groups[i],[c,d]=groups[i+1],x=b-a,y=d-c,gap=c-b;
  if(Math.min(x,y)<.30||Math.max(x,y)>4||Math.min(x,y)/Math.max(x,y)<.79||gap<.09||gap>1.7)continue;
  const A=evidence(words,a,b),B0=evidence(words,c,d);
  if((A.well&&B0.well)||incompatible(A.text,B0.text))continue;
  const L=await segment(i),R=await segment(i+1);
  if(!L||!R||Math.abs(L.loud-R.loud)>7)continue;
  const timbre=Math.sqrt(L.means.reduce((s,m,k)=>s+((m-R.means[k])/Math.max(1,Math.sqrt((L.sig[k]+R.sig[k])*.5)))**2,0)/K);
  if(timbre>.55)continue;
  const distance=dtw(L.frames,R.frames);
  if(distance>(A.text.length>=2&&B0.text.length>=2 ? .42 : .33))continue;
  // Confirm actual quiet on both edges. Never trim into the recognized second take.
  const before=await readPcm(Math.max(0,a-.065),a), after=await readPcm(b,b+.07);check();
  if(before.length<720||after.length<800)continue;
  const quiet=Math.min(-47,Math.min(L.loud,R.loud)-20);
  if(db(rms(before))>quiet||db(rms(after))>quiet)continue;
  result.push({startSeconds:a,endSeconds:b,type:'言い直し',confidence:'review',matchBasis:'acoustic-mfcc-dtw',
   reason:'直後の声と音の変化がよく似ています。文字だけでは確認できないため、前後を聴いて確認してください。',
   ...(A.text?{removeText:A.text}:{}),...(B0.text?{keepText:B0.text}:{}),acousticDistance:+distance.toFixed(3)});
  i++; // retain the second take; never propose both halves in this pass
 }
 return result;
}

