const prefix='polyah-shell-'+self.registration.scope+'@',cacheName=prefix+'2'
const urls=['./','./core.js','./sync.js','./192.png','./512.png','./manifest.webmanifest'].map(x=>new URL(x,self.location).href)
self.oninstall=e=>e.waitUntil((async()=>{const c=await caches.open(cacheName);for(let url of urls){const r=await fetch(url,{cache:'reload'});if(!r.ok||r.redirected||(url===urls[0]&&!(await r.clone().text()).includes('polyah-shell')))throw Error('Нет доступа');await c.put(url,r)}await self.skipWaiting()})())
self.onactivate=e=>e.waitUntil((async()=>{for(let k of await caches.keys())if(k.startsWith(prefix)&&k!==cacheName)await caches.delete(k);await self.clients.claim()})())
self.onfetch=e=>{if(e.request.method==='GET'&&urls.includes(e.request.url))e.respondWith(caches.open(cacheName).then(async c=>(await c.match(e.request))||fetch(e.request)))}
