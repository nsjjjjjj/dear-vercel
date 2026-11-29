const CACHE='dear-vercel-v1';
const STATIC_PATHS=new Set(['/style.css','/app.js','/story-format.js','/manifest.webmanifest','/favicon.svg','/apple-touch-icon.png','/icon-192.png','/icon-512.png']);

self.addEventListener('install',()=>{self.skipWaiting()});
self.addEventListener('activate',e=>{
 e.waitUntil(caches.keys().then(keys=>Promise.all(keys.filter(k=>k!==CACHE).map(k=>caches.delete(k)))).then(()=>self.clients.claim()));
});

self.addEventListener('fetch',e=>{
 const req=e.request;
 if(req.method!=='GET')return;
 const url=new URL(req.url);
 if(url.origin!==self.location.origin)return;
 if(url.pathname.startsWith('/api/')||url.pathname==='/sw.js')return;

 if(req.mode==='navigate'||url.pathname==='/'){
  e.respondWith((async()=>{
   const cache=await caches.open(CACHE);
   try{
    const fresh=await fetch(req);
    if(fresh&&fresh.ok)cache.put('/',fresh.clone());
    return fresh;
   }catch{
    const cached=await cache.match('/');
    return cached||Response.error();
   }
  })());
  return;
 }

 if(STATIC_PATHS.has(url.pathname)){
  e.respondWith((async()=>{
   const cache=await caches.open(CACHE);
   const cached=await cache.match(req);
   if(cached)return cached;
   const res=await fetch(req);
   if(res&&res.ok)cache.put(req,res.clone());
   return res;
  })());
 }
});
