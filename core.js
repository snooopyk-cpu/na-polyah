const uid=()=>crypto.randomUUID()
const valid=x=>x&&typeof x.id==='string'&&/^[\w-]+$/.test(x.id)&&[1,2,3,4].includes(x.k)&&[x.t,x.b,x.s].every(y=>typeof y==='string')&&Array.isArray(x.l)&&x.l.every(y=>typeof y==='string'&&/^[\w-]+$/.test(y))
function initial(){return {heads:{},seen:[],pending:[],account:'',folder:'',copies:[],version:0}}
function apply(state,batch){
 if(!/^[a-f0-9-]{36}$/.test(batch.id)||!Array.isArray(batch.events))throw Error('Неверный файл')
 if(state.seen.includes(batch.id))return
 for(const e of batch.events){
 if(!/^[\w-]+$/.test(e.key)||!Array.isArray(e.parents)||!e.parents.every(x=>typeof x==='string')||!(e.value===null||valid(e.value)&&e.value.id===e.key)||!Number.isSafeInteger(e.time))throw Error('Ошибка записи')
 const k='@'+e.key,slot=state.heads[k]??={heads:{},past:[]}
 for(const id of e.parents){delete slot.heads[id];if(!slot.past.includes(id))slot.past.push(id)}
 if(!slot.past.includes(batch.id))slot.heads[batch.id]={value:e.value,time:e.time}
 }
 state.seen.push(batch.id)
}
function entries(state){
 return Object.entries(state.heads).map(([key,s])=>{
 let options=Object.entries(s.heads).sort(([a],[b])=>a.localeCompare(b))
 let live=options.filter(([,v])=>v.value)
 return {key:key.slice(1),options,first:live[0]?.[1],conflict:options.length>1&&new Set(options.map(([,v])=>JSON.stringify(v.value))).size>1}
 }).sort((a,b)=>(b.first?.time||0)-(a.first?.time||0)||a.key.localeCompare(b.key))
}
function rows(state){return entries(state).filter(x=>x.first).map(x=>x.first.value)}
function change(state,items,resolve=''){
 const old=new Map(rows(state).map(x=>[x.id,x])),next=new Map(items.map(x=>[x.id,x]))
 const events=[]
 for(const key of new Set([...old.keys(),...next.keys()])){
 let value=next.get(key)??null
 if(key!==resolve&&JSON.stringify(old.get(key)??null)===JSON.stringify(value))continue
 const parents=Object.keys(state.heads['@'+key]?.heads||{})
 if(parents.length>1&&key!==resolve&&entries(state).find(x=>x.key===key).conflict)throw Error('Сначала выбери версию в разделе синхронизации')
 events.push({key,parents,value,time:Date.now()})
 }
 if(events.length){const batch={events,id:uid()};apply(state,batch);state.pending.push(batch)}
}
function markdown(batch){
 return batch.events.map(({value:x,key})=>x?['# '+(x.t||'Запись'),x.date,x.b,...[x.author,x.work,x.position,x.s,x.comment].filter(Boolean),'Связи · '+x.l.join(', ')].filter(Boolean).join('\n\n'):'# Удалена запись '+key).join('\n\n---\n\n')+'\n\n<!-- POLYAH-V1\n'+JSON.stringify(batch).replaceAll('--','\\u002d\\u002d')+'\n-->'
}
function decode(text){const mark='<!-- POLYAH-V1\n',i=text.lastIndexOf(mark);if(i<0)throw Error('Повреждён файл');return JSON.parse(text.slice(i+mark.length).split('\n')[0])}
