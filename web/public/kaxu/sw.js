const key = 'kaxu-pocket-20270101-2';
const files = ['./','index.html','app.css','app.js','vault.js','model.js','remote.js','icon.png','touch.png','manifest.webmanifest'];
const urls = files.map(p=>new URL(p,self.registration.scope).href);
self.addEventListener('install',event=>event.waitUntil((async()=>{
 const cache=await caches.open(key);
 await cache.addAll(urls.map(u=>new Request(u,{cache:'reload',credentials:'same-origin',redirect:'error'})));
})()));
self.addEventListener('activate',event=>event.waitUntil((async()=>{
 for(const name of await caches.keys())if(name.startsWith('kaxu-pocket-')&&name!==key)await caches.delete(name);
 await self.clients.claim();
})()));
self.addEventListener('fetch',event=>{
 const r=event.request;
 if(r.method!=='GET'|| !urls.includes(r.url)) return;
 event.respondWith(caches.open(key).then(async cache=>await cache.match(r.url)||fetch(r)));
});
