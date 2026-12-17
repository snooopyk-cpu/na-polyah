let db,state,token='',expires=0,syncing=false,writing=false,problem='',readyOffline=false,lastCheck=0
const api='https://www.googleapis.com/drive/v3/',uploadApi='https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart'
const connected=()=>token&&Date.now()<expires
function indicator(){
 const issues=entries(state).filter(e=>e.conflict).length
 $('syncInfo').textContent=issues?'Выбрать версию · '+issues:problem?'Ошибка · подробнее':syncing?'Синхронизация…':state.pending.length?'На устройстве · ждут отправки '+state.pending.length:!navigator.onLine?'На устройстве · без сети':!connected()?'Подключить Google Диск':lastCheck?'✓ Синхронизировано':'Проверить Диск'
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
 if(response.status===401)token=''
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
 if(!state||syncing||writing||modal.open||!connected()||!navigator.onLine||document.hidden){if(state)indicator();return}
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
let verifiedAccount=''
async function authorize(result){
 try{
 if(!result.access_token)throw Error('Вход отменён')
 token=result.access_token;expires=Date.now()+Number(result.expires_in)*1000-60000
 const account=(await request('about?fields=user(permissionId)')).user.permissionId
 if(!account||state.account&&account!==state.account)throw Error('Выбери тот же аккаунт Google, что при первом входе')
 if(!state.account)await commit({...state,account})
 verifiedAccount=account;problem='';settings.close();await syncDrive()
 }catch(e){token='';problem=e.message;indicator();settings.close();preferences()}
}
function connect(){
 const id=$('oauthId').value.trim()
 if(!/^[a-zA-Z0-9-]+\.apps\.googleusercontent\.com$/.test(id))return alert('Нужен идентификатор веб-клиента Google')
 if(!window.google?.accounts?.oauth2)return alert('Не загрузился вход Google. Проверь сеть и открой настройки ещё раз.')
 localStorage.setItem('drive-client',id)
 google.accounts.oauth2.initTokenClient({client_id:id,scope:'https://www.googleapis.com/auth/drive.file',callback:authorize,error_callback:()=>alert('Разреши окно входа Google')}).requestAccessToken({prompt:'select_account'})
}
function preferences(){
 if(!state)return
 if(navigator.onLine&&!window.google?.accounts?.oauth2&&!$('gis')){
 let tag=document.createElement('script');tag.id='gis';tag.src='https://accounts.google.com/gsi/client';tag.onerror=()=>tag.remove();document.head.append(tag)}
 settings.innerHTML='<button style="float:right" onclick="settings.close()">Закрыть ×</button><h2>Мой Google Диск</h2><small>Версия 2</small><p id=driveStage style="font:16px Arial">'+esc(problem||$('syncInfo').textContent)+'</p><small>'+(readyOffline?'Дневник доступен без сети':'Автономный запуск пока не подтверждён')+'</small><p style="font:15px Arial">Записи остаются на этом устройстве. Подключай Диск только в личном профиле браузера.</p>'
 if(!connected())settings.innerHTML+='<label>ID веб-клиента Google<input id=oauthId placeholder="…apps.googleusercontent.com"></label><button class=solid onclick="connect()">Войти через Google</button><details><summary>Первое подключение</summary><p style="font:15px Arial">Включи Drive API и создай веб-клиент в Google Cloud. Для разрешённого источника JavaScript укажи '+esc(location.origin)+'. На обоих устройствах нужен один проект Google и один аккаунт. Секрет клиента не нужен.</p></details>'
 else settings.innerHTML+='<button class=solid onclick="settings.close();syncDrive()">Синхронизировать</button><button onclick="token=\'\';indicator();preferences()">Отключить до входа</button>'
 if($('oauthId'))$('oauthId').value=localStorage.getItem('drive-client')||''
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
 state=await database();data=rows(state);document.querySelector('main').inert=false;panel.inert=false;go(0);indicator()
 if('serviceWorker' in navigator){await navigator.serviceWorker.register('./sw.js');await navigator.serviceWorker.ready;readyOffline=true}
 }catch(e){if(!state)$('syncInfo').textContent='Недоступна память браузера';else{problem='Не удалось включить автономный запуск';indicator()}}
}
window.addEventListener('online',syncDrive)
window.addEventListener('offline',()=>state&&indicator())
document.addEventListener('visibilitychange',syncDrive)
setInterval(syncDrive,60000)
boot()
