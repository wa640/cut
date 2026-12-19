/* Static app only. Model weights are managed by the inference worker's
   dedicated cache. Nothing read from the file picker enters the network. */
const VERSION='silencecut-ipad-pilot-4-release-b';
const root=new URL('./',self.location);
const asset=(p)=>new URL(p,root).href;
self.addEventListener('install',e=>e.waitUntil((async()=>{ self.skipWaiting();
 const res=await fetch(asset('assets.json'),{cache:'no-store'});
 if(!res.ok)throw Error('asset list');
 const files=await res.json();
 const cache=await caches.open(VERSION);
 // Sequential to keep initial model-independent setup light.
 for(const path of files){const url=asset(path);if(!url.startsWith(root.href))throw Error('external asset');await cache.add(new Request(url,{cache:'reload'}));}
 // Keep old tabs coherent. On update, activate after all app tabs close.
})()));
self.addEventListener('activate',e=>e.waitUntil((async()=>{
 for(const k of await caches.keys())if(k.startsWith('silencecut-ipad-pilot-')&&k!==VERSION)await caches.delete(k);
 await self.clients.claim();
})()));
self.addEventListener('fetch',e=>{
 const u=new URL(e.request.url);
 if(e.request.method!=='GET'||u.origin!==root.origin||!u.href.startsWith(root.href))return;
 e.respondWith((async()=>{
  const cache=await caches.open(VERSION);
  if(e.request.mode==='navigate'){
   return (await cache.match(asset('index.html'))) || fetch(e.request);
  }
  const cached=await cache.match(e.request,{ignoreSearch:false});
  if(cached)return cached;
  return fetch(e.request);
 })());
});
