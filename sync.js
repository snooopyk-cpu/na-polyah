let db,state,token='',expires=0,syncing=false,writing=false,problem='',readyOffline=false,lastCheck=0
const api='https://www.googleapis.com/drive/v3/',uploadApi='https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart'
const connected=()=>token&&Date.now()<expires
function indicator(){
 const issues=entries(state).filter(e=>e.conflict).length
 $('syncInfo').textContent=authBusy?'Подключение…':issues?'Выбрать версию · '+issues:problem?'Ошибка · подробнее':syncing?'Синхронизация…':!navigator.onLine?'Без сети · на устройстве':!connected()?(state.account?'Возобновить доступ':'Подключить Google Диск')+(state.pending.length?' · ждут '+state.pending.length:''):state.pending.length?'На устройстве · ждут отправки '+state.pending.length:lastCheck?'✓ Синхронизировано':'Проверить Диск'
}
function database(){return new Promise((res,rej)=>{
 const req=indexedDB.open('polyah-drive-v1',1)
 req.onupgradeneeded=()=>req.result.createObjectStore('diary')
 req.onsuccess=()=>{db=req.result;const read=db.transaction('diary').objectStore('diary').get('state');read.onsuccess=()=>res(read.result||initial());read.onerror=()=>rej(read.error)}
 req.onerror=()=>rej(req.error)
})}
async function commit(next){
 if(writing)throw Error('Повтори сохранение через секунду')
 writing=true
 try{await new Promise((res,rej)=>{
 const tx=db.transaction('diary','readwrite'),store=tx.objectStore('diary'),read=store.get('state')
 tx.oncomplete=res;tx.onabort=()=>rej(Error('Проверь место на устройстве. Если открыта другая вкладка, сохрани черновик и обнови эту страницу.'))
 read.onsuccess=()=>{if((read.result?.version??0)!==next.version)return tx.abort();next.version++;store.put(next,'state')}
 });state=next;data=rows(state);indicator()}finally{writing=false}
}
async function save(a,replace=false,resolve=''){
 try{
 const next=structuredClone(state)
 if(replace||!next.copies.length||Date.now()-next.copies[0].time>86400000)next.copies=[{time:Date.now(),items:data},...next.copies].slice(0,7)
 change(next,a,resolve)
 await commit(next);modal.close();setTimeout(syncDrive,50);return true
 }catch(e){alert('Не сохранено. '+e.message);return false}
}
async function request(path,opts={},raw=false){
 const read=!opts.method||opts.method==='GET'
 const step=path.startsWith('about?')?'Проверка аккаунта':path.startsWith('changes')?'Проверка изменений':path===uploadApi?'Отправка файла':path.startsWith('files/')?'Загрузка записи':read?'Поиск файлов':'Создание папки'
 const attempts=read?3:1
 for(let i=0;i<attempts;i++){
 const status=step+' · '+(i+1)+'/'+attempts
 $('syncInfo').textContent=status
 if(settings.open&&$('driveStage'))$('driveStage').textContent=status
 let response
 try{
 response=await fetch(path===uploadApi?path:api+path,{...opts,headers:{Authorization:'Bearer '+token,...opts.headers},signal:AbortSignal.timeout(15000)})
 if(response.ok)return raw?await response.text():await response.json()
 }catch(err){
 if(i+1<attempts){await new Promise(r=>setTimeout(r,1000*(i+1)));continue}
 throw Error(step+' · '+(!navigator.onLine?'нет сети':err.name==='TimeoutError'?'истекло время ожидания':err.name==='SyntaxError'?'неожиданный ответ сервера':'браузер не получил ответ от www.googleapis.com')+'. '+attempts+' из '+attempts+'.')
 }
 if(response.status===401){endSession();await vault('delete');loadLogin()}
 if(i+1<attempts&&[429,500,502,503,504].includes(response.status)){await new Promise(r=>setTimeout(r,1500*(i+1)));continue}
 throw Error(step+' · Google Диск · '+response.status+(response.status===401?' · войди снова':''))
 }
}
const params=o=>new URLSearchParams(o).toString()
async function list(q){
 let files=[],pageToken=''
 do{const r=await request('files?'+params({q:q+' and trashed=false',fields:'files(id,name,appProperties),nextPageToken',pageSize:'1000',...(pageToken?{pageToken}:{})}))
 files.push(...r.files);pageToken=r.nextPageToken}while(pageToken)
 return files
}
const marker="appProperties has { key='polyah' and value='v1' }"
async function folder(){
 let found=await list(marker+" and mimeType='application/vnd.google-apps.folder'")
 if(found.length)return found.sort((a,b)=>a.id.localeCompare(b.id))[0].id
 return (await request('files',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name:'На полях',mimeType:'application/vnd.google-apps.folder',appProperties:{polyah:'v1'}})})).id
}
async function upload(name,body,type,props){
 let form=new FormData()
 form.append('metadata',new Blob([JSON.stringify({name,parents:[state.folder],appProperties:{polyah:'v1',...props}})],{type:'application/json'}))
 form.append('file',new Blob([body],{type}),name)
 return request(uploadApi,{method:'POST',body:form})
}
async function fetchDelta(){
 let pointer=state.cursor,files=[]
 if(!pointer){
 pointer=(await request('changes/startPageToken')).startPageToken
 files=await list(marker+" and mimeType='text/markdown'")
 }else{
 for(;;){
 let r=await request('changes?'+params({pageToken:pointer,fields:'nextPageToken,newStartPageToken,changes(file(id,trashed,appProperties))',pageSize:'1000'}))
 files.push(...r.changes.map(c=>c.file).filter(f=>f&&!f.trashed&&f.appProperties?.polyah==='v1'))
 if(!r.nextPageToken){pointer=r.newStartPageToken;break}pointer=r.nextPageToken
 }
 }
 const seen=new Set(state.seen),events=[]
 for(const f of files){
 const id=f.appProperties?.batch
 if(!id||seen.has(id))continue
 let batch=decode(await request('files/'+encodeURIComponent(f.id)+'?alt=media',{},true))
 if(batch.id!==id)throw Error('Неверная версия записи')
 events.push(batch);seen.add(id)
 }
 return {pointer,events}
}
async function syncDrive(){
 if(!state||authBusy||syncing||writing||modal.open||!connected()||!navigator.onLine||document.hidden){if(state)indicator();return}
 syncing=true;indicator()
 try{
 if(!state.account||state.account!==verifiedAccount)throw Error('Подключи свой аккаунт')
 if(!state.folder){let id=await folder();await commit({...state,folder:id})}
 let delta=await fetchDelta()
 if(modal.open||writing)return
 if(delta.events.length||state.cursor!==delta.pointer){
 const next=structuredClone(state);for(const b of delta.events)apply(next,b);next.cursor=delta.pointer
 await commit(next)
 if(delta.events.length){if(page===6&&!by(current))go(0);else go(page,current,offset)}
 }
 for(const b of [...state.pending]){
 const first=b.events[0].value
 const name=(first?.t||types[first?.k]||'Изменение').slice(0,55).replace(/[\/\\]/g,'-')+' — '+b.id+'.md'
 await upload(name,markdown(b),'text/markdown',{batch:b.id})
 await commit({...state,pending:state.pending.filter(x=>x.id!==b.id)})
 }
 const today=new Date().toISOString().slice(0,10)
 if(state.lastBackup!==today&&data.length&&!entries(state).some(x=>x.conflict)&&!state.pending.length){
 await upload('Копия '+today+'.json',JSON.stringify(data),'application/json',{backup:today})
 await commit({...state,lastBackup:today})
 }
 problem='';lastCheck=Date.now()
 if(page===0&&!data.length&&!modal.open){
 const box=document.querySelector('.page + .page')
 if(box)box.innerHTML='<h2>Диск подключён</h2><p>Записей пока нет. Сохрани первую мысль или загрузи копию.</p><button class=chip onclick="file.click()">Загрузить копию JSON</button>'
 }
 }catch(e){problem=e.message}
 finally{syncing=false;indicator()}
}
let verifiedAccount='',authBusy=false,sessionTimer
const client=()=>localStorage.getItem('drive-client')||''
const remember=()=>localStorage.getItem('polyah-remember')==='yes'
const encoder=new TextEncoder()
function vault(action,value){
 return new Promise((resolve,reject)=>{
 const tx=db.transaction('diary',action==='get'?'readonly':'readwrite')
 const store=tx.objectStore('diary')
 const req=action==='get'?store.get('google-session-v3'):action==='set'?store.put(value,'google-session-v3'):store.delete('google-session-v3')
 tx.oncomplete=()=>resolve(req.result);tx.onabort=()=>reject(Error('Не удалось обновить память входа'))
 })
}
function context(item){
 return {name:'AES-GCM',iv:item.iv,additionalData:encoder.encode(JSON.stringify([item.id,item.account,item.until]))}
}
async function storeSession(){
 if(!remember()||!connected()||!verifiedAccount)return
 const key=await crypto.subtle.generateKey({name:'AES-GCM',length:256},false,['encrypt','decrypt'])
 const item={id:client(),account:verifiedAccount,until:expires,iv:crypto.getRandomValues(new Uint8Array(12)),key}
 item.box=await crypto.subtle.encrypt(context(item),key,encoder.encode(token))
 if(remember()&&connected()&&expires===item.until)await vault('set',item)
}
function endSession(){
 clearTimeout(sessionTimer);token='';verifiedAccount='';expires=0;lastCheck=0
}
async function forget(){
 endSession();localStorage.removeItem('polyah-remember')
 await vault('delete');problem='';indicator();preferences()
}
function armTimer(){
 clearTimeout(sessionTimer)
 sessionTimer=setTimeout(()=>{if(connected())return armTimer();endSession();indicator();loadLogin();if(settings.open)preferences()},Math.max(0,expires-Date.now()+25))
}
async function restore(){
 const item=await vault('get')
 if(!item)return
 if(!remember()||item.until<=Date.now()||item.account!==state.account||!state.account||item.id!==client()){
 await vault('delete');return
 }
 const bytes=await crypto.subtle.decrypt(context(item),item.key,item.box)
 token=new TextDecoder().decode(bytes);expires=item.until;verifiedAccount=item.account;armTimer()
}
function loadLogin(){
 if(navigator.onLine&&!window.google?.accounts?.oauth2&&!$('gis')){
 let tag=document.createElement('script');tag.id='gis';tag.src='https://accounts.google.com/gsi/client';tag.onerror=()=>tag.remove();document.head.append(tag)}
}
async function authorize(result){
 try{
 if(!result.access_token||!(Number(result.expires_in)>60))throw Error('Вход не завершён. Попробуй выбрать аккаунт.')
 token=result.access_token;expires=Date.now()+Number(result.expires_in)*1000-60000
 const account=(await request('about?fields=user(permissionId)')).user.permissionId
 if(!account||state.account&&account!==state.account)throw Error('Выбери тот же аккаунт Google, что при первом входе')
 if(!state.account)await commit({...state,account})
 verifiedAccount=account;problem='';armTimer()
 try{await storeSession()}catch{localStorage.removeItem('polyah-remember');alert('Доступ активен только до закрытия. Браузер не сохранил вход.')}
 settings.close()
 }catch(e){authBusy=false;endSession();problem=e.message;indicator();preferences();return}
 finally{authBusy=false}
 await syncDrive()
}
function connect(choose=false){
 if(authBusy||syncing)return
 const id=($('oauthId')?.value||client()).trim()
 if(!/^[a-zA-Z0-9-]+\.apps\.googleusercontent\.com$/.test(id))return alert('Нужен идентификатор веб-клиента Google')
 if(!window.google?.accounts?.oauth2){loadLogin();return alert('Дождись загрузки входа Google и нажми ещё раз.')}
 const opt=$('keepAccess')
 if(opt)localStorage.setItem('polyah-remember',opt.checked?'yes':'no')
 localStorage.setItem('drive-client',id)
 const fail=()=>{authBusy=false;problem='Вход не завершён. Повтори через выбор аккаунта.';indicator();preferences()}
 try{
 authBusy=true;problem='';indicator()
 google.accounts.oauth2.initTokenClient({client_id:id,scope:'https://www.googleapis.com/auth/drive.file',callback:authorize,error_callback:fail}).requestAccessToken({prompt:choose||!state.account?'select_account':''})
 }catch{fail()}
}
function fastConnect(){
 if(remember()&&client()&&state?.account&&!problem&&!connected()&&navigator.onLine&&!entries(state).some(x=>x.conflict)&&window.google?.accounts?.oauth2)connect()
 else preferences()
}
function preferences(){
 if(!state)return
 loadLogin()
 settings.innerHTML='<button style="float:right" onclick="settings.close()">Закрыть ×</button><h2>Мой Google Диск</h2><small>Версия 3</small><p id=driveStage style="font:16px Arial">'+esc(problem||$('syncInfo').textContent)+'</p><small>'+(readyOffline?'Дневник доступен без сети':'Автономный запуск пока не подтверждён')+'</small><p style="font:15px Arial">Записи остаются на этом устройстве. Подключай Диск только в личном профиле браузера.</p>'
 if(!connected()){
 const known=client()&&state.account
 settings.innerHTML+='<label><input type=checkbox id=keepAccess '+(remember()?'checked':'')+'> Запомнить на этом устройстве</label><small>Только на личном устройстве. Временный доступ сохранится до истечения срока Google.</small><p><button class=solid onclick="connect()">'+(known?'Возобновить доступ':'Войти через Google')+'</button></p>'+(known?'<button onclick="connect(true)">Выбрать аккаунт</button>':'')+'<details '+(known?'':'open')+'><summary>Настройки подключения</summary><label>ID веб-клиента Google<input id=oauthId placeholder="…apps.googleusercontent.com"></label></details>'
 $('oauthId').value=client()
 }else{
 settings.innerHTML+='<p style="font:16px Arial">'+(remember()?'Запомнено до ':'Доступ в этой вкладке до ')+new Date(expires).toLocaleTimeString('ru',{hour:'2-digit',minute:'2-digit'})+'</p><button class=solid onclick="settings.close();syncDrive()">Синхронизировать</button>'+(remember()?'':'<button id=keepNow>Запомнить на этом устройстве</button>')+'<button onclick="forget()">Отключить и забыть вход</button>'
 if($('keepNow'))$('keepNow').onclick=async()=>{try{localStorage.setItem('polyah-remember','yes');await storeSession();preferences()}catch{localStorage.removeItem('polyah-remember');alert('Не удалось сохранить вход')}}
 }
 for(const row of entries(state).filter(x=>x.conflict)){
 const block=document.createElement('div');block.innerHTML='<h3>Какую версию оставить?</h3>'
 for(const [,v] of row.options){
 const b=document.createElement('button');b.className='chip';b.textContent=v.value?'Оставить эту версию':'Подтвердить удаление'
 const pre=document.createElement('p');pre.style.fontSize='16px';pre.textContent=new Date(v.time).toLocaleString()+'\n'+(v.value?[v.value.t,v.value.b,v.value.s,v.value.comment,v.value.author,v.value.work,v.value.l.join(', ')].filter(Boolean).join('\n'):'Удалено')
 b.onclick=async()=>{const a=data.filter(x=>x.id!==row.key);if(v.value)a.unshift(v.value);if(await save(a,true,row.key)){settings.close();go(0)}}
 block.append(pre,b)
 }
 settings.append(block)
 }
 const backups=document.createElement('details');backups.innerHTML='<summary>Локальные копии · скачать</summary>'
 for(const item of state.copies){const b=document.createElement('button');b.textContent=new Date(item.time).toLocaleString()+' · '+item.items.length;b.onclick=()=>backup(item.items);backups.append(b)}
 settings.append(backups);settings.showModal()
}
async function boot(){
 try{
 state=await database();data=rows(state);
 try{await restore()}catch{endSession();problem='Войди через Google ещё раз'}
 $('syncInfo').onclick=fastConnect
 if(!connected()&&client())loadLogin()
 document.querySelector('main').inert=false;panel.inert=false;go(0);indicator();if(connected())syncDrive()
 if('serviceWorker' in navigator){await navigator.serviceWorker.register('./sw.js');await navigator.serviceWorker.ready;readyOffline=true}
 }catch(e){if(!state)$('syncInfo').textContent='Недоступна память браузера';else{problem='Не удалось включить автономный запуск';indicator()}}
}
window.addEventListener('online',()=>{if(!connected()&&client())loadLogin();syncDrive()})
window.addEventListener('offline',()=>state&&indicator())
document.addEventListener('visibilitychange',syncDrive)
setInterval(syncDrive,60000)
boot()
