'use strict'
const $=id=>document.getElementById(id)
// Older panel WebViews may draw a native rectangular outline after a tap.
const panel=$('screen')
document.addEventListener('keydown',e=>{
 if(e.key==='Tab'||e.key.startsWith('Arrow'))panel.classList.add('keyboard')
})
function pointerMode(){panel.classList.remove('keyboard')}
panel.addEventListener('touchstart',pointerMode,{passive:true})
panel.addEventListener('mousedown',pointerMode)
panel.addEventListener('click',e=>{
 const target=e.target.closest('button')
 if(target&&!panel.classList.contains('keyboard'))target.blur()
},true)
const icons={
 media:'<path d="M4 4L15 12L4 20Z" fill="currentColor"/><path d="M18 5V19M22 5V19" stroke-width="2.4"/>',
}
const names={dusk:'Gün batımı',sea:'Okyanus',forest:'Orman',plain:'Gece'}
let revision=0,timer=null,offset=0,pin='',running=false,online=false,polling=false,hide
let macLocked=false
function dismissToast(){
 clearTimeout(hide)
 $('toast').classList.remove('shown')
}
function toast(message,delay=2300,kind='info'){
 if(macLocked)return
 clearTimeout(hide)
 if(!message){dismissToast();return}
 const box=$('toast'),text=$('toastText')
 const symbols={ok:'M7 12l3.5 3.5L17 9',info:'M12 7v.1M12 11v6',error:'M12 7v6M12 17v.1'}
 if(text.textContent!==message||box.dataset.kind!==kind){
  box.dataset.kind=kind
  $('toastIcon').setAttribute('d',symbols[kind])
  text.textContent=message
  text.scrollTop=0
 }
 box.classList.add('shown')
 const multiline=text.offsetHeight>parseFloat(getComputedStyle(text).lineHeight)+1
 hide=setTimeout(dismissToast,Math.max(delay,multiline?3400:2100))
}
$('toast').onclick=dismissToast
async function api(path,body){
 const options={credentials:'same-origin',mode:'same-origin',cache:'no-store'}
 if(body){
  const headers={'Content-Type':'application/json'}
  if(location.hostname!=='127.0.0.1'&&location.hostname!=='localhost'){
   const proof=await api('panel-key')
   headers['X-Masa-Panel']=proof.key
  }
  Object.assign(options,{method:'POST',headers,body:JSON.stringify(body)})
 }
 const res=await fetch('/api/'+path,options)
 const json=await res.json()
 if(!res.ok){const err=new Error(json.error);err.status=res.status;throw err}
 return json
}
function button(root,label,click){
 const b=document.createElement('button');b.textContent=label;b.onclick=click;root.appendChild(b);return b
}
function wallpaper(name){
 $('bg').style.backgroundImage=name.startsWith('data:')?'url('+name+')':'url(/wall/'+name+'.jpg)'
}
// The saved nine positions are also action IDs. Only change the presentation of
// the standard deck, so paired devices, private shortcuts and timers keep working.
let daily=false,slotIcons=[],timelineKey=''
function deckOrder(slots){
 slotIcons=slots.map(s=>s&&s.icon)
 const original=['teams','spotify','away','wispr','obsidian','codex','timer','cup','outlook']
 daily=original.every((icon,i)=>!slotIcons[i]||slotIcons[i]===icon)&&slotIcons[6]==='timer'&&slotIcons[7]==='cup'
 $('deck').classList.toggle('daily',daily)
 $('dayStrip').hidden=!daily
 return daily?[0,8,5,3,6,2]:slots.map((_,i)=>i)
}
function chooseTimer(){
 if(macLocked||running||!online||Date.now()<guardUntil||sheetMode)return
 for(const [id,slot,options] of [['focusTimes',6,[15,25,45,60]],['restTimes',7,[5,10,15]]]){
  $(id).textContent=''
  for(const n of options){
   const choice=button($(id),n+' ',()=>{closeSheet();run(slot,false,n)})
   const unit=document.createElement('small')
   unit.textContent='dk';choice.appendChild(unit)
  }
 }
 $('currentTimer').hidden=!timer
 $('currentTimer').onclick=()=>{closeSheet();showTimer(true)}
 openSheet('durations','Odak ve mola')
}
function summaryTime(ms){
 if(!Number.isFinite(ms))return '—'
 const mins=Math.floor(ms/60000)
 if(mins<60)return mins+' dk'
 return Math.floor(mins/60)+'s'+(mins%60?' '+mins%60+'d':'')
}
function since(ms){
 const s=Math.floor(Math.max(0,ms)/1000)
 return (s>=3600?Math.floor(s/3600)+':':'')+two(Math.floor(s/60)%60)+':'+two(s%60)
}
function textAt(id,value){
 const el=$(id)
 if(el.textContent!==value)el.textContent=value
}
const hourMs=3600000,lap=4*hourMs,activities=['focus','meeting','rest']
function workWindow(now,history){
 const from=new Date(now).setHours(9,0,0,0)
 // Only measured work extends the strip. A later break keeps the last endpoint.
 let hours=10
 for(const r of history){
  if(r.mode!=='focus'&&r.mode!=='meeting')continue
  const end=Math.min(r.end,now)
  if(end>r.start)hours=Math.max(hours,Math.ceil((end-from)/hourMs))
 }
 return {from,hours:Math.min(hours,15)}
}
function drawDayLine(now,rows,history=[]){
 const {from,hours}=workWindow(now,history),span=hours*hourMs
 // Quantize only the redraw key. Durations below use the actual measured boundaries.
 const key=[from,hours,Math.floor(now/60000),rows.map(r=>[r.start,r.end,now>=r.start,now>=r.end]),
  history.map(r=>[r.start,r.mode,Math.floor(r.end/60000)])].join('|')
 const rail=$('rail')
 if(timelineKey!==key){
  timelineKey=key
  rail.textContent='';$('hours').textContent=''
  function block(tag,kind,start,end){
   const left=Math.max(0,(start-from)/span),right=Math.min(1,(end-from)/span)
   if(right<=left)return
   const el=document.createElement(tag)
   el.className=kind
   // Anchor short observations at their end so they never extend into the future.
   if(tag==='b'&&kind!=='elapsed'&&right>.02)el.style.right=(100*(1-right))+'%'
   else el.style.left=(100*left)+'%'
   el.style.width=((right-left)*100)+'%'
   rail.appendChild(el)
  }
  block('span','elapsed',from,now)
  const next=rows.find(r=>r.start>now)
  for(const r of rows){
   const kind=r.end<=now?'past':r.start<=now?'current':r.start===next.start?'next':'later'
   block('i',kind,r.start,r.end)
  }
  // Mask the elapsed half of an ongoing appointment before laying down measured time.
  block('b','elapsed',from,now)
  for(const r of history)block('b',r.mode,r.start,Math.min(now,r.end))
  rail.appendChild(document.createElement('em'))
  // Leave room for the final label when the span is an odd number of hours.
  const ticks=[]
  for(let i=0;i<=hours-2;i+=2)ticks.push(i)
  ticks.push(hours)
  for(const i of ticks){
   const mark=document.createElement('span')
   mark.textContent=two(9+i)
   mark.style.left=(100*i/hours)+'%'
   if(from+i*hourMs<now)mark.className='past'
   $('hours').appendChild(mark)
  }
 }
 const marker=rail.lastChild
 marker.hidden=now<from||now>from+span
 if(!marker.hidden)marker.style.left=((now-from)*100/span)+'%'
}
function hourlyBreakdown(now,history){
 const {from,hours}=workWindow(now,history),rows=[]
 for(let i=0;i<hours;i++){
  const start=from+i*hourMs,end=Math.min(now,start+hourMs)
  if(start>=end)break
  const totals={focus:0,meeting:0,rest:0}
  for(const r of history){
   const ms=Math.min(end,r.end)-Math.max(start,r.start)
   if(ms>0)totals[r.mode]+=ms
  }
  if(!activities.some(name=>totals[name]))continue
  rows.push([two(9+i)+'–'+two(10+i),...activities.map(name=>{
   const ms=totals[name]
   return !ms?'—':ms<60000?'<1 dk':Math.floor(ms/60000)+' dk'
  })])
 }
 const body=$('hourRows'),key=JSON.stringify(rows)
 if(body.dataset.rows===key)return
 body.dataset.rows=key;body.textContent=''
 $('hourEmpty').hidden=rows.length>0
 for(const values of rows){
  const tr=document.createElement('tr')
  values.forEach((value,i)=>{
   const cell=document.createElement(i?'td':'th')
   cell.textContent=value;tr.appendChild(cell)
  })
  body.appendChild(tr)
 }
}
let weekOffset=0
function weekVisible(){return sheetMode==='today'&&!$('weekly').hidden}
function selectWeek(offset){
 weekOffset=offset
 $('olderWeek').disabled=$('newerWeek').disabled=true
 $('weekEmpty').hidden=$('weekTable').hidden=true
 textAt('weekRange','Yükleniyor…')
 sync(true)
}
function drawWeek(week){
 if(!week||week.offset!==weekOffset){
  $('weekTable').hidden=$('weekEmpty').hidden=true
  textAt('weekRange','Ölçümler okunamadı')
  return
 }
 $('olderWeek').disabled=!week.older
 $('newerWeek').disabled=!weekOffset
 const start=new Date(week.start+'T12:00:00')
 const dates=Array.from({length:7},(_,i)=>{
  const d=new Date(start)
  d.setDate(d.getDate()+i)
  return d
 })
 const shortDate=d=>d.toLocaleDateString('tr-TR',{day:'numeric',month:'short'})
 textAt('weekRange',shortDate(start)+' – '+shortDate(dates[6])+' '+dates[6].getFullYear())
 $('weekEmpty').hidden=week.days.length>0
 $('weekTable').hidden=!week.days.length
 const totals={focus:0,meeting:0,rest:0}
 for(const day of week.days)for(const mode of activities)totals[mode]+=day[mode]
 const labels=['Pzt','Sal','Çar','Per','Cum','Cmt','Paz']
 const rows=[['Toplam',totals],...dates.map((d,i)=>{
  const key=d.getFullYear()+'-'+two(d.getMonth()+1)+'-'+two(d.getDate())
  return [labels[i]+' '+d.getDate(),week.days.find(day=>day.day===key),key===week.today]
 })]
 const body=$('weekRows')
 const key=JSON.stringify(rows.map(([name,values,current])=>[name,current,...activities.map(k=>values&&summaryTime(values[k]))]))
 if(body.dataset.rows===key)return
 body.dataset.rows=key;body.textContent=''
 for(const [label,values,current] of rows){
  const tr=document.createElement('tr')
  if(current)tr.setAttribute('aria-current','date')
  if(!values)tr.className='missing'
  const heading=document.createElement('th')
  heading.textContent=label;tr.appendChild(heading)
  for(const k of activities){
   const cell=document.createElement('td')
   cell.textContent=values?summaryTime(values[k]):'—'
   tr.appendChild(cell)
  }
  body.appendChild(tr)
 }
}
$('olderWeek').onclick=()=>selectWeek(weekOffset+1)
$('newerWeek').onclick=()=>selectWeek(weekOffset-1)
function dayView(view){
 for(const button of $('dayViews').children){
  const id=button.getAttribute('aria-controls')
  $(id).hidden=id!==view
  button.setAttribute('aria-pressed',String(id===view))
 }
 $('todayTop').hidden=$('focusHint').hidden=view==='weekly'
 textAt('sheetTitle',view==='weekly'?'Haftalık özet':'Bugün · '+$('date').textContent)
 if(view==='weekly')selectWeek(0)
 else tick()
}
for(const button of $('dayViews').children)button.onclick=()=>dayView(button.getAttribute('aria-controls'))
function drawRing(meter,track,value){
 const length=2*Math.PI*Number(meter.getAttribute('r'))
 // Keep an exact multiple fully lit until the next lap actually starts.
 const progress=value%lap||lap
 track.setAttribute('stroke-opacity',value>lap?'.52':'.18')
 meter.style.visibility=value>0?'visible':'hidden'
 meter.setAttribute('stroke-dasharray',length*progress/lap+' '+length)
}
function dayTick(now,mode,recordTime){
 const day=live&&live.day||{},cal=live&&live.calendar||{}
 const available=cal.status==='ok'
 const schedule=available?cal.agenda||[]:[]
 const agendaRows=schedule.filter(row=>row.end>now)
 const future=agendaRows.filter(row=>row.start>now)
 const ongoing=agendaRows.filter(row=>row.start<=now)
 const next=future[0]
 activities.forEach((name,i)=>{
  const value=day[name]
  drawRing($(name+'Ring'),$('rings').querySelector('.tracks').children[i],value)
  if(sheetMode==='today'){
   drawRing($('todayRings').querySelector('.'+name),$('todayRings').querySelector('.tracks').children[i],value)
  }
  textAt(name+'Total',summaryTime(value))
 })
 textAt('dayCount',available?String(future.length):'—')
 $('rings').setAttribute('aria-label',available?'Günün özeti, '+future.length+' toplantı kaldı':'Günün özeti')
 const note=mode==='notetaker'||mode==='paused'
 const dictating=mode==='dictation'
 $('dayStrip').dataset.mode=note||dictating?mode:callId?'teams':'day'
 let title,when=''
 if(note){
  title=mode==='paused'?'Not duraklatıldı':callId?'Teams · Not alıyor':'Wispr not alıyor'
  when=recordTime
 }else if(dictating){
  title='Wispr · Dikte';when='Dinliyor'
 }else if(callId){
  title='Teams görüşmesi'
  when=day.mode==='meeting'?since(day.elapsed):'Kumanda'
 }else if(ongoing.length){
  title=ongoing.length>1?ongoing.length+' etkinlik':ongoing[0].title
  when='Takvimde şimdi'
 }else if(next){
  title=next.title
  when=summaryTime(Math.ceil((next.start-now)/60000)*60000)+' kaldı'
 }else{
  title=available?'Bugün başka toplantı yok':({closed:'Outlook kapalı',otherWeek:'Bu haftayı seç',permission:'Takvim izni gerekli',loading:'Takvim yükleniyor…'})[cal.status]||'Takvim okunamadı'
 }
 textAt('dayTitle',title);textAt('dayWhen',when)
 $('dayWhen').hidden=!when
 $('dayWave').hidden=!(note||dictating)
 $('schedule').hidden=note||dictating
 if(!note&&!dictating)drawDayLine(now,schedule,day.history)
 $('dayBody').setAttribute('aria-label',title+' '+when+(note?' · Not denetimleri':callId?' · Görüşmeye dön':' · Günün özeti'))
 if(sheetMode==='today'){
  const minutes=Math.floor((day.focus+day.meeting+day.rest)/60000)
  textAt('totalTime',Number.isFinite(minutes)?Math.floor(minutes/60)+':'+two(minutes%60):'—')
  const values=$('today').querySelectorAll('.stats b')
  activities.forEach((key,i)=>{values[i].textContent=summaryTime(day[key])})
  const history=day.history||[]
  if(!$('hourly').hidden)hourlyBreakdown(now,history)
  const partial=!$('hourly').hidden&&history.length&&day.focus+day.meeting+day.rest>history.reduce((ms,r)=>ms+r.end-r.start,0)
  textAt('focusHint',partial?'İlk saatlik kayıt '+meetingTime(history[0]):'Her tur 4 saat. Parlak bölüm son turu gösterir.')
  $('agendaTitle').hidden=agendaRows.length>0
  textAt('agendaTitle',available?'Bugün başka toplantı yok':'Takvim okunamadı')
  const key=JSON.stringify(agendaRows)
  if($('agenda').dataset.rows!==key){
   $('agenda').dataset.rows=key
   $('agenda').textContent=''
   for(const item of agendaRows){
    const row=document.createElement('div'),time=document.createElement('time'),name=document.createElement('span')
    time.textContent=meetingTime(item)+' – '+meetingTime({start:item.end})
    name.textContent=item.title;row.appendChild(time);row.appendChild(name);$('agenda').appendChild(row)
   }
  }
 }
}
function showDay(){
 const stats=$('today').querySelector('.stats')
 if(!stats.firstChild){
  const svg=$('rings').querySelector('svg').cloneNode(true)
  svg.querySelector('defs').remove()
  for(const meter of svg.querySelectorAll('circle[id]')){
   meter.setAttribute('class',meter.id.replace('Ring',''));meter.removeAttribute('id')
  }
  $('todayRings').appendChild(svg)
  for(const child of $('dayBody').querySelector('.stats').children){
   const copy=child.cloneNode(true);copy.querySelector('b').removeAttribute('id');stats.appendChild(copy)
  }
 }
 openSheet('today','Bugün · '+$('date').textContent)
 dayView('program')
}
$('rings').onclick=showDay
$('dayBody').onclick=()=>{
 if(!online||macLocked)return
 if(noteVisible)noteSheet()
 else if(callId)openCall()
 else showDay()
}
function render(config){
 wallpaper(localStorage.masaWall||config.wallpaper)
 $('bg').style.opacity=1-config.dim/100
 $('clock').hidden=!config.clock
 $('keys').textContent=''
 const wisprSlot=config.slots.findIndex(s=>s&&s.icon==='wispr')
 $('callWispr').hidden=wisprSlot<0
 $('callWispr').onclick=()=>{
  if(wisprSlot>=0&&callId&&!acting&&!confirming)run(wisprSlot,true)
 }
 deckOrder(config.slots).forEach(i=>{
  let s=config.slots[i]
  if(daily&&i===6)s={...s,label:'Odak / Mola'}
  const b=button($('keys'),'',()=>run(i))
  if(!s){b.disabled=true;b.style.visibility='hidden';return}
  b.setAttribute('aria-label',s.label)
  b.dataset.icon=s.icon
  if(icons[s.icon]){
   b.innerHTML='<svg viewBox="0 0 26 24" stroke="currentColor" fill="none" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">'+icons[s.icon]+'</svg>'
   b.firstChild.style.color=s.color
  }else{
   const img=document.createElement('img');img.alt='';img.src='/icons/'+s.icon+'.png';b.appendChild(img)
  }
  if(config.labels){const t=document.createElement('span');t.textContent=s.label;b.appendChild(t)}
  decorate(b,s)
  if(s.icon==='timer'||s.icon==='cup')timerButton(b,i,s.icon==='cup'?'break':'focus')
 })
}
// Long holds replace the tap. Touch events also cover older NSPanel WebViews.
function timerButton(b,slot,kind){
 b.dataset.label=b.getAttribute('aria-label')
 const dial=document.createElement('div')
 dial.className='miniDial';dial.hidden=true
 dial.appendChild($('counter').querySelector('svg').cloneNode(true))
 dial.appendChild(document.createElement('b'))
 b.insertBefore(dial,b.firstChild)
 if(daily){b.onclick=chooseTimer;return}
 let timeout,x,y,blockUntil=0,held=false
 const cancel=()=>clearTimeout(timeout)
 function start(e){
  if(e.button>0||!$('sheet').hidden||running||macLocked)return
  cancel();blockUntil=0;held=false
  const point=e.touches?e.touches[0]:e
  x=point.clientX;y=point.clientY
  timeout=setTimeout(()=>{
   held=true;blockUntil=Date.now()+1200
   if(!macLocked&&!running&&online&&!$('deck').hidden&&$('style').hidden&&panel.contains(b))chooseLength(slot,kind)
  },540)
 }
 function move(e){
  const point=e.touches?e.touches[0]:e
  if(!point||Math.abs(point.clientX-x)>12||Math.abs(point.clientY-y)>12){
   cancel();blockUntil=Date.now()+600
  }
 }
 if(window.PointerEvent){
  b.onpointerdown=start;b.onpointermove=move
  b.onpointerleave=b.onpointerup=b.onpointercancel=cancel
 }else{
  b.ontouchstart=b.onmousedown=start;b.ontouchmove=b.onmousemove=move
  b.ontouchend=b.ontouchcancel=b.onmouseup=b.onmouseleave=cancel
 }
 // Android can retarget the synthetic click to a newly revealed preset.
 b.addEventListener('touchend',e=>{if(held)e.preventDefault()},{passive:false})
 b.oncontextmenu=e=>e.preventDefault()
 b.onkeydown=e=>{if(e.key==='ArrowDown'){e.preventDefault();chooseLength(slot,kind)}}
 b.onclick=()=>{
  cancel()
  if(Date.now()<blockUntil||!$('sheet').hidden)return
  if(timer&&timerKind()===kind)showTimer(true)
  else if(kind==='focus'&&meetingSoon())chooseLength(slot,kind)
  else run(slot)
 }
}
function meetingSoon(){
 const left=live&&live.calendar&&live.calendar.start-(Date.now()+offset)
 return left>0&&left<=300000
}
function timerKind(){
 return timer.kind||(timer.total===300000?'break':'focus')
}
function chooseLength(slot,kind){
 const rest=kind==='break'
 const options=rest?[5,10,15]:[15,25,45,60]
 $('lengths').classList.toggle('mola',rest)
 $('lengthTip').textContent=!rest&&meetingSoon()?'Toplantı başlamak üzere. Yine de süre seçebilirsin.':timer?'Seçtiğin süre mevcut sayacın yerini alır.':
  rest?'Molan kaç dakika sürsün?':'Seçtiğin süre toplantıya göre kısaltılmaz.'
 $('presets').textContent=''
 for(const minutes of options){
  const b=button($('presets'),String(minutes),()=>{
   closeSheet();run(slot,false,minutes)
  })
  b.classList.toggle('defaultTime',minutes===(rest?5:25))
  const unit=document.createElement('small');unit.textContent='dk';b.appendChild(unit)
 }
 openSheet('lengths',rest?'Mola süresi':'Odak süresi')
}
function timerTiles(now,str='',fraction=0){
 for(const icon of ['timer','cup']){
  const b=keyByIcon(icon)
  if(!b)continue
  const rest=daily?!!timer&&timerKind()==='break':icon==='cup',kind=rest?'break':'focus'
  const active=!!timer&&timerKind()===kind
  const dial=b.querySelector('.miniDial'),label=b.querySelector('span')
  if(!dial)continue
  dial.hidden=!active
  b.querySelector('img').hidden=active
  b.classList.toggle('timed',active)
  b.classList.toggle('stopped',active&&!timer.end)
  let text=b.dataset.label
  if(active){
   const digits=dial.querySelector('b')
   digits.textContent=str
   digits.classList.toggle('long',str.length>5)
   dial.querySelector('.arc').style.strokeDashoffset=String(345.5752*(1-fraction))
   text=!timer.end?'Bekliyor':rest?'Mola':'Odak'
  }else if(!rest&&!daily){
   const start=live&&live.calendar&&live.calendar.start
   const mins=Math.ceil((start-now)/60000)-5
   if(mins>0&&mins<25)text='Odak · '+mins+' dk'
   else if(meetingSoon())text='Odak'
  }
  if(label&&label.textContent!==text)label.textContent=text
  if(daily){
   if(active)textAt('currentTimer',(rest?'Mola':'Odak')+' · '+str+' · Sayacı aç')
   b.setAttribute('aria-label','Odak ve mola'+(active?' · '+text+' '+str:''))
   continue
  }
  b.setAttribute('aria-label',(active?(rest?'Mola ':'Odak ')+str:text)+'. Süre seçmek için basılı tut.')
 }
}

let sheetMode='',priorFocus=null,nearby=[],canReturn=false
let noteVisible=false,phoneSession=false
function openSheet(mode,title,icon){
 if(macLocked||!online||!$('pair').hidden)return
 if(!sheetMode)priorFocus=document.activeElement
 sheetMode=mode
 dismissToast()
 $('sheetTitle').textContent=title
 $('sheetIcon').hidden=!icon
 if(icon)$('sheetIcon').src='/icons/'+icon+'.png'
 $('recordTime').hidden=mode!=='recording'
 for(const section of ['recording','lengths','meetingList','afterNote','today','durations'])$(section).hidden=section!==mode
 $('sheet').hidden=false
 $('closeSheet').focus()
}
function closeSheet(){
 if(!sheetMode)return
 if(sheetMode==='today'){
  $('weekRows').textContent='';delete $('weekRows').dataset.rows
  textAt('weekRange','')
 }
 $('sheet').hidden=true;sheetMode=''
 updateWave()
 if(priorFocus&&panel.contains(priorFocus)&&!macLocked)priorFocus.focus()
 priorFocus=null
}
$('sheet').onclick=e=>{if(e.target===$('sheet'))closeSheet()}
$('closeSheet').onclick=$('later').onclick=closeSheet
document.addEventListener('keydown',e=>{
 if(!sheetMode)return
 if(e.key==='Escape')closeSheet()
 if(e.key==='Tab'){
  const all=Array.from($('sheet').querySelectorAll('button')).filter(b=>!b.disabled&&b.offsetWidth)
  const index=all.indexOf(document.activeElement)
  e.preventDefault()
  all[(index+(e.shiftKey?-1:1)+all.length)%all.length].focus()
 }
})
function meetingTime(m){
 const d=new Date(m.start)
 return two(d.getHours())+':'+two(d.getMinutes())
}
function upcoming(now){
 const data=live&&live.calendar
 const list=data&&Array.isArray(data.meetings)?data.meetings:[]
 const before=nearby
 nearby=callId?[]:list.filter(m=>m.start<=now+300000&&(m.end==null?m.start>=now-300000:now<m.end))
 if(sheetMode==='meetingList'&&nearby.map(m=>m.id).join()!==before.map(m=>m.id).join())closeSheet()
 const first=nearby[0]
 $('upcoming').hidden=!first
 $('counter').hidden=!timer||!!first
 $('date').hidden=!!callId||!!first
 if(!first)return
 const many=nearby.length>1,mins=Math.ceil((first.start-now)/60000)
 $('meetingName').textContent=many?nearby.length+' toplantı':first.title
 $('meetingWhen').textContent=meetingTime(first)+' · '+(many?'Toplantı seç':mins>0?mins+' dk kaldı':'Başladı')
 $('joinText').textContent=many?'Seç':first.canJoin?'Katıl':'Aç'
}
function join(item){
 closeSheet()
 panelAction('join',{id:item.id},'Toplantı açılıyor…')
}
$('upcoming').onclick=()=>{
 if(!nearby.length||running)return
 if(nearby.length===1){join(nearby[0]);return}
 $('meetingList').textContent=''
 for(const item of nearby){
  const b=button($('meetingList'),'',()=>join(item))
  for(const [tag,text] of [['b',meetingTime(item)],['span',item.title],['strong',item.canJoin?'Katıl':'Aç']]){
   const part=document.createElement(tag);part.textContent=text;b.appendChild(part)
  }
 }
 openSheet('meetingList','Toplantı seç','teams')
}
async function panelAction(path,body,progress){
 if(!online||macLocked||running||acting)return
 running=true
 try{
  if(progress)toast(progress,6000)
  const result=await api(path,body)
  if(path==='return'){phoneSession=false;closeSheet()}
  if(path!=='recorder')toast(result.message,2800,'ok')
  await sync(true)
 }catch(e){toast(e.message,3500,'error');await sync(true)}
 finally{running=false}
}
// The panel WebView may lack motion media queries. Move only the visible
// recording indicator, without relying on CSS animation or audio samples.
function waveBars(id,count){
 const bars=[]
 for(let i=0;i<count;i++){
  const bar=document.createElement('i')
  bar.style.height=(id==='callWave'?[42,78,100,65,48][i]:16+Math.abs(Math.sin(i*.34)*Math.sin(i*1.63))*78)+'%'
  $(id).appendChild(bar)
  bars.push(bar)
 }
 return bars
}
const noteBars=waveBars('wave',44),callBars=waveBars('callWave',5),stripBars=waveBars('dayWave',32)
const reduceMotion=window.matchMedia&&window.matchMedia('(prefers-reduced-motion: reduce)')
let movingBars=null,waveTimer
function moveWave(){
 const phase=Date.now()/175
 movingBars.forEach((bar,i)=>{
  bar.style.transform='scaleY('+(0.66+0.34*Math.sin(phase+i*1.3))+')'
 })
}
function updateWave(){
 const active=!macLocked&&!document.hidden&&online&&['notetaker','dictation'].includes($('callWispr').dataset.mode)
 const bars=active&&!(reduceMotion&&reduceMotion.matches)&&
  (sheetMode==='recording'?noteBars:!$('meeting').hidden&&!confirming?callBars:daily&&!sheetMode&&!$('deck').hidden&&!$('dayWave').hidden?stripBars:null)
 if(bars===movingBars)return
 clearInterval(waveTimer)
 if(movingBars)movingBars.forEach(bar=>{bar.style.transform=''})
 movingBars=bars
 if(bars){moveWave();waveTimer=setInterval(moveWave,90)}
}
document.addEventListener('visibilitychange',updateWave)
function noteSheet(){openSheet('recording','Toplantı notu','wispr');updateWave()}
function phoneTick(mode,duration){
 const recording=mode==='notetaker'||mode==='paused',paused=mode==='paused'
 if(recording){
  phoneSession=canReturn
  if(!daily&&!noteVisible&&!callId&&(!sheetMode||sheetMode==='afterNote'))noteSheet()
  if(!noteVisible&&(callId||daily)&&$('toast').dataset.kind==='info')dismissToast()
  $('recordTime').textContent=duration
  $('sheet').classList.toggle('paused',paused)
  $('holdNote').hidden=live.wispr.canPause===false
  $('holdNote').querySelector('span').textContent=paused?'Sürdür':'Duraklat'
  $('noteIcon').setAttribute('d',paused?'M6 3L21 12 6 21Z':'M5 4h5v16H5ZM14 4h5v16h-5Z')
  $('recordHint').textContent=(paused?'Not alma duraklatıldı.':'Wispr not alıyor.')+(timer&&timer.pausedBy==='wispr'?' Odak sayacı bekliyor.':'')
 }else{
  if(sheetMode==='recording')closeSheet()
  if(!canReturn)phoneSession=false
  if(phoneSession&&mode==='idle'&&live.wispr&&live.wispr.status==='idle'&&canReturn&&!callId){
   phoneSession=false
   $('returnHint').textContent=timer&&timer.pausedBy==='wispr'?
    'Odak sayacını ve varsa duraklatılan müziği sürdür.':'Varsa duraklatılan müziği sürdür.'
   if(!sheetMode)openSheet('afterNote','Not tamamlandı','wispr')
  }
  if(sheetMode==='afterNote'&&(!canReturn||mode==='dictation'))closeSheet()
 }
 noteVisible=recording
}
$('holdNote').onclick=()=>panelAction('recorder',{command:$('sheet').classList.contains('paused')?'resume':'pause'})
$('stopNote').onclick=()=>panelAction('recorder',{command:'stop'})
$('restore').onclick=()=>panelAction('return',{})

function two(n){return ('0'+n).slice(-2)}
function setLocked(locked){
 // A missing observation (e.g. while the Mac sleeps) cannot confirm an unlock.
 if(typeof locked!=='boolean'||locked===macLocked)return
 macLocked=locked
 if(locked){
  closeSheet();dismissToast()
  $('confirmCall').hidden=true;confirming=null
  if(!$('indices').childElementCount){
   for(let i=0;i<60;i++){
    const mark=document.createElementNS('http://www.w3.org/2000/svg','path')
    const hour=i%5===0,quarter=i%15===0
    mark.setAttribute('d','M0 -144v'+(quarter?16:hour?12:5))
    mark.setAttribute('transform','rotate('+i*6+')')
    mark.setAttribute('stroke',quarter?'#96efdc':hour?'#e0e9eb':'#798894')
    mark.setAttribute('stroke-width',hour?4:1.6)
    $('indices').appendChild(mark)
   }
  }
 }
 panel.classList.toggle('locked',locked)
 $('lockClock').hidden=!locked
}
let lastSecond=null
function clockTick(now){
 const second=Math.floor(now.getTime()/1000)
 if(second===lastSecond)return
 const h=now.getHours(),m=now.getMinutes(),s=now.getSeconds()
 if(lastSecond===null||Math.floor(second/60)!==Math.floor(lastSecond/60)){
  $('digital').textContent=two(h)+':'+two(m)
  $('longDate').textContent=now.toLocaleDateString('tr-TR',{day:'numeric',month:'long',weekday:'long'})
 }
 lastSecond=second
 $('hourHand').setAttribute('transform','rotate('+((h%12)*30+m/2)+')')
 $('minuteHand').setAttribute('transform','rotate('+(m*6+s/10)+')')
 $('secondHand').setAttribute('transform','rotate('+s*6+')')
}
const arcs=document.querySelectorAll('.arc')
function showTimer(visible){
 $('timer').hidden=!visible
 $('deck').hidden=visible||!$('pair').hidden
 if(visible){$('style').hidden=true;dismissToast()}
}
function tick(){
 const now=new Date(Date.now()+offset)
 if(macLocked){updateWave();clockTick(now);return}
 $('clock').textContent=two(now.getHours())+':'+two(now.getMinutes())
 $('date').textContent=now.toLocaleDateString('tr-TR',{day:'numeric',month:'short',weekday:'short'})
 upcoming(now.getTime())
 liveTick(now.getTime())
 updateWave()
 if(!timer){timerTiles(now.getTime());if(!$('timer').hidden)showTimer(false);return}
 const s=Math.max(0,Math.ceil((timer.end?timer.end-now.getTime():timer.remaining)/1000))
 const str=(s>=3600?Math.floor(s/3600)+':':'')+two(Math.floor(s/60)%60)+':'+two(s%60)
 const isBreak=timerKind()==='break'
 const mode=isBreak?'Mola':'Odak'
 const paused=!timer.end
 const left=paused?timer.remaining:Math.max(0,timer.end-now.getTime())
 const fraction=Math.min(1,left/timer.total)
 timerTiles(now.getTime(),str,fraction)
 arcs.forEach(arc=>{
  arc.style.strokeDashoffset=String(345.5752*(1-fraction))
  arc.style.visibility=s?'visible':'hidden'
 })
 $('screen').classList.toggle('break',isBreak)
 $('timer').classList.toggle('done',!s)
 $('counter').classList.toggle('stopped',paused)
 $('counter').setAttribute('aria-label',mode+' '+(s?str:'süresi doldu'))
 $('shortTime').textContent=s?str:'Süre doldu'
 $('mode').textContent=mode
 $('timerClock').textContent=$('clock').textContent
 $('time').textContent=str
 $('time').classList.toggle('long',str.length>5)
 const caption=!s?'Süre doldu':paused?'Duraklatıldı':'Kalan süre'
 if($('caption').textContent!==caption)$('caption').textContent=caption
 $('pause').hidden=!s
 $('pauseText').textContent=paused?'Sürdür':'Duraklat'
 $('stateIcon').setAttribute('d',paused?'M6 3L21 12 6 21Z':'M5 4h5v16H5ZM14 4h5v16h-5Z')
 if(nearby.length&&!s&&timer.end&&Number(localStorage.closedTimer)!==timer.end){
  localStorage.closedTimer=timer.end
  if(!$('timer').hidden)showTimer(false)
 }
 if(!sheetMode&&$('style').hidden&&$('meeting').hidden&&!s&&timer.end&&Number(localStorage.closedTimer)!==timer.end&&$('timer').hidden)showTimer(true)
}
let sequence=0,lastCallRead=0
async function sync(force=false){
 if(polling&&!force)return
 const pollStarted=Date.now()
 let timeout
 const request=++sequence
 polling=true
 try{
  const state=await Promise.race([
   api('state?rev='+revision+(weekVisible()?'&week='+weekOffset:'')),
   new Promise((_,reject)=>{timeout=setTimeout(()=>reject(Error('Yanıt gecikti.')),4000)})
  ])
  if(request!==sequence)return
  if(Date.now()-pollStarted>=4000)throw Error('Yanıt gecikti.')
  offset=state.now-Date.now()
  if(callId&&(!state.live||state.live.locked===null))throw Error('Durum okunamadı.')
  setLocked(state.live&&state.live.locked)
  if(macLocked){tick();return}
  if(state.config){closeSheet();render(state.config)}
  canReturn=state.canReturn===true
  revision=state.revision;timer=state.timer;online=true
  $('pair').hidden=true;$('deck').hidden=!$('timer').hidden
  updateLive(state.live)
  if(weekVisible())drawWeek(state.week)
  if(!$("meeting").hidden)$("deck").hidden=true
  tick()
 }catch(e){
  if(request!==sequence)return
  online=false;closeSheet();canReturn=false
  if(macLocked&&e.status!==401)return
  setLocked(false)
  if(callId&&e.status!==401&&Date.now()-lastCallRead<15000){
   // Preserve the selected screen during a brief Wi-Fi interruption.
   updateLive({teams:{active:true,session:callId,controls:[]}})
   return
  }
  if(callId)leaveCallView()
  updateLive(null)
  if(e.status===401){
   revision=0;timer=null;$('deck').hidden=$('timer').hidden=$('style').hidden=true;$('pair').hidden=false
  }else toast('Mac’e bağlanılamadı. Bağlantı yeniden deneniyor.',3000,'error')
 }finally{clearTimeout(timeout);if(request===sequence)polling=false}
}
async function run(slot,fromCall=false,minutes){
 if(macLocked||running||(!fromCall&&!$('meeting').hidden)||Date.now()<guardUntil)return
 if(!online){sync();return}
 running=true
 try{
  const icon=slotIcons[slot],wispr=icon==='wispr'
  if(icon==='away')toast('Medya duraklatılıyor, Mac kilitleniyor…',7500)
  if(wispr){
   if(noteVisible){noteSheet();return}
   if(live&&live.wispr&&live.wispr.status==='dictation'){toast('Önce dikteyi bitir.');return}
   toast('Notetaker başlatılıyor…',10000)
  }
  const r=await api('run',{slot,revision,minutes})
  if(r.errors.length)toast(r.errors.join(' '),4500,'error')
  else if(r.messages.indexOf('Geri sayım başladı.')<0&&!(wispr&&noteVisible))toast(r.messages.join(' '),wispr?3400:2200,wispr?'info':'ok')
  await sync(true)
  if(!r.errors.length&&timer&&r.messages.indexOf('Geri sayım başladı.')>=0)dismissToast()
 }catch(e){toast(e.message,3500,'error');sync()}finally{running=false}
}
async function change(command){
 if(macLocked||running||!timer)return
 running=true
 try{
  const r=await api('timer',{command})
  sequence++;polling=false;timer=r.timer;tick()
 }catch(e){toast(e.message,3500,'error');sync(true)}finally{running=false}
}
$('counter').onclick=()=>showTimer(true)
$('pause').onclick=()=>change(timer.end?'pause':'resume')
$('reset').onclick=()=>change('reset')
$('restart').onclick=()=>change('restart')
$('settings').onclick=()=>{$('style').hidden=false}
document.querySelectorAll('.back').forEach(b=>b.onclick=()=>{
 if(timer&&timer.end&&timer.end<=Date.now()+offset)localStorage.closedTimer=timer.end
 if($('timer').contains(b))showTimer(false)
 else b.parentNode.hidden=true
})
Object.keys(names).forEach(key=>{
 const b=button($('choices'),names[key],()=>{localStorage.masaWall=key;wallpaper(key);$('style').hidden=true})
 b.style.backgroundImage='linear-gradient(#0002,#0006),url(/wall/'+key+'.jpg)'
})
function showPin(){$('digits').textContent=(pin+'······').slice(0,6)}
async function key(k){
 if(running)return
 $('warning').textContent=''
 if(k==='Sil')pin=pin.slice(0,-1)
 else if(k!=='Bağla'&&pin.length<6)pin+=k
 showPin()
 if(k!=='Bağla')return
 if(pin.length!==6){$('warning').textContent='6 haneli kodu gir.';return}
 running=true
 try{await api('pair',{pin});await sync(true)}
 catch(e){$('warning').textContent=e.message}
 finally{running=false;pin='';showPin()}
}
'123456789'.split('').concat(['Sil','0','Bağla']).forEach(k=>button($('pad'),k,()=>key(k)))
// Live data is only supplied by the local Mac or the paired panel session.
let live=null,callId=null,guardUntil=0,confirming=null,acting=false,restoreTimer=false
const keyByIcon=name=>$('keys').querySelector('[data-icon="'+name+'"]')
const codexBadges=[
 ['busy','…','iş çalışıyor'],['ready','✓','yanıt hazır'],
 ['waiting','!','iş onay bekliyor'],['interrupted','×','iş kesildi']
]
function decorate(b,s){
 if(!['teams','codex','spotify','outlook','wispr'].includes(s.icon))return
 const img=b.querySelector('img')
 if(!img)return
 const frame=document.createElement('div')
 frame.className='face';b.insertBefore(frame,img);frame.appendChild(img)
 b.setAttribute('data-label',s.label)
 if(s.icon==='codex'){
  const group=document.createElement('div')
  group.className='codexBadges'
  for(const [kind] of codexBadges){
   const tag=document.createElement('b')
   tag.className='badge';tag.dataset.kind=kind;tag.hidden=true
   if(kind==='busy')frame.appendChild(tag)
   else group.appendChild(tag)
  }
  frame.appendChild(group)
  const quota=document.createElement('b')
  quota.className='badge quota';quota.hidden=true
  frame.appendChild(quota)
 }else if(s.icon==='wispr'){
  const mark=document.createElement('b')
  mark.className='wisprMark';mark.hidden=true
  mark.innerHTML='<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 10v4m4.5-8v12M12 3v18m4.5-14v10M21 9v6"/></svg><time></time>'
  frame.appendChild(mark)
 }else if(s.icon!=='spotify'){
  const extra=document.createElement('b')
  extra.className='badge';extra.hidden=true;frame.appendChild(extra)
 }
 if(s.icon==='outlook'){
  const pill=document.createElement('time')
  pill.className='nextMeeting';pill.hidden=true
  b.appendChild(pill)
 }
 if(s.icon==='spotify'){
  const rail=document.createElement('i')
  rail.className='trackbar';rail.hidden=true;rail.appendChild(document.createElement('i'));b.appendChild(rail)
  img.onerror=()=>{if(img.hasAttribute('data-cover')){img.removeAttribute('data-cover');img.src='/icons/spotify.png';b.classList.remove('hasCover')}}
 }
}
function describe(b,value){
 const label=b.querySelector('span'),name=b.dataset.label
 if(label&&label.textContent!==(value||name))label.textContent=value||name
 b.setAttribute('aria-label',value?name+' · '+value:name)
}
// Center the ink, independent of the panel WebView's font metrics and text scaling.
// Each glyph is centered on (0,0) in a 30-unit-high badge.
const marks={
 '0':'M0-6C-5.33-6-5.33 6 0 6S5.33-6 0-6Z',
 '1':'M-3.2-3.5L.5-6V6M-4 6H4',
 '2':'M-4-2.5C-3.5-7.5 4-7 4-2.7C4 0 1 1.5-4 6H4',
 '3':'M-3.8-3.6C-2.8-7.2 3.6-6.7 3.6-3.1Q3.6 0-.8 0Q4 0 4 3C4 6.8-2.8 7.2-4 3.6',
 '4':'M2 6V-6H1L-4 2H4',
 '5':'M3.6-6H-3.2L-3.7-.4C-.6-3.1 4-1.7 4 2.1C4 6.7-2.3 7.4-4 3.8',
 '6':'M3-5C-1-8-4-4.5-4 1.5C-4 7.5 4 7.5 4 2C4-3-3.5-3-4 2',
 '7':'M-4-6H4L-2 6',
 '8':'M0 0C-4.9 0-4.9-6 0-6S4.9 0 0 0C-5.5 0-5.5 6 0 6S5.5 0 0 0',
 '9':'M-3 5C1 8 4 4.5 4-1.5C4-7.5-4-7.5-4-2C-4 3 3.5 3 4-2',
 '%':'M-4.5 6L4.5-6M-4-4h.01M4 4h.01',
 '<':'M3.5-5L-3.5 0L3.5 5',
 '+':'M-4 0H4M0-4V4',
 '!':'M0-6V1M0 6h.01',
 '✓':'M-7 0L-2 5L7-5',
 '×':'M-5-5L5 5M-5 5L5-5'
}
// Follow the inner edge of both the round badge and wider two-digit badges.
function codexOrbit(width){
 const lap=24*Math.PI+2*(width-30)
 const track='<rect x="3" y="3" width="'+(width-6)+'" height="24" rx="12" '
 return '<g class="codexOrbit" style="--lap:-'+lap+'px">'+
  track+'stroke="#137c68" stroke-width="1.8" stroke-dasharray="0 '+lap*.75+' '+lap*.25+' 0"/>'+
  track+'stroke="#10443b" stroke-width="3.35" stroke-dasharray=".01 '+(lap-.01)+'"/></g>'
}
function badge(tag,value,percent=false){
 const text=percent?(value>0&&value<1?'<%1':'%'+Math.floor(value)):Number.isInteger(value)&&value>0?(value>99?'99+':String(value)):
  ['…','!','✓','×'].includes(value)?value:''
 if(tag.dataset.value===text)return
 tag.dataset.value=text
 tag.hidden=!text
 if(!text){tag.textContent='';return}
 if(text==='…'){
  tag.style.width=''
  tag.innerHTML='<svg aria-hidden="true" viewBox="0 0 30 30"><title>…</title><g fill="currentColor" stroke="none"><circle cx="9" cy="15" r="2"/><circle cx="15" cy="15" r="2"/><circle cx="21" cy="15" r="2"/></g></svg>'
  return
 }
 const width=percent?16+text.length*12:30+(text.length-1)*10
 const paths=text.split('').map((ch,i)=>{
  const x=width/2+(i-(text.length-1)/2)*12
  return '<path transform="translate('+x+' 15)" d="'+marks[ch]+'"/>'
 }).join('')
 const orbit=tag.dataset.kind==='busy'?codexOrbit(width):''
 tag.style.width=width*(percent ? .18 : .2)+'vmin'
 tag.innerHTML='<svg aria-hidden="true" viewBox="0 0 '+width+' 30"><title>'+text+'</title><g>'+paths+'</g>'+orbit+'</svg>'
}
function showCodex(b,codex){
 const group=b.querySelector('.codexBadges'),tags=b.querySelectorAll('.badge[data-kind]'),labels=[]
 const counts=codex.counts||{[codex.state]:codex.state==='busy'?codex.count||1:1}
 codexBadges.forEach(([kind,mark,label],index)=>{
  const n=counts[kind]
  badge(tags[index],n===1?mark:n)
  if(n>0)labels.push(n+' '+label)
 })
 group.dataset.size=labels.length-(counts.busy>0?1:0)
 const tag=b.querySelector('.quota'),q=codex.quota
 const valid=q&&Number.isFinite(q.remaining)&&q.remaining>=0&&q.remaining<=100&&
  Number.isFinite(q.resetsAt)&&q.resetsAt>Date.now()+offset
 b.classList.toggle('hasQuota',!!valid)
 if(valid){
  badge(tag,q.remaining,true)
  tag.classList.toggle('low',q.remaining<=10)
  labels.push('Kalan haftalık kota %'+String(q.remaining).replace('.',','))
 }else badge(tag,null)
 b.dataset.state=codex.state||'idle'
 b.title=labels.length?b.dataset.label+' · '+labels.join(' · '):''
 b.setAttribute('aria-label',b.title||b.dataset.label)
}
function showWispr(w,now){
 const b=keyByIcon('wispr')
 const mode=w&&now-w.at<4000&&now>=w.at-500?w.status:'idle'
 const dictating=mode==='dictation',paused=mode==='paused',notes=mode==='notetaker'||paused
 const call=$('callWispr')
 const seconds=notes?Math.max(0,Math.floor(((w.elapsedMs||0)+(paused?0:now-w.at))/1000)):0
 const duration=(seconds>=3600?Math.floor(seconds/3600)+':':'')+two(Math.floor(seconds/60)%60)+':'+two(seconds%60)
 const label=dictating?'Dikte':paused?'Duraklatıldı':notes?'Notetaker':''
 const description=label+(notes?' · '+duration:'')
 if(daily&&!macLocked)dayTick(now,mode,duration)
 if(!b)return
 const mark=b.querySelector('.wisprMark')
 phoneTick(mode,duration)
 if(b.dataset.mode===mode&&b.dataset.info===description)return
 b.dataset.mode=call.dataset.mode=mode
 b.dataset.info=description
 mark.hidden=!dictating&&!notes
 mark.querySelector('time').textContent=notes?duration:''
 describe(b,label)
 b.title=description
 b.setAttribute('aria-label',b.dataset.label+(description?' · '+description:''))
 call.querySelector('span').textContent=notes?(paused?'Ⅱ ':'')+duration:dictating?'Dikte':'Wispr'
 call.setAttribute('aria-label',description?'Wispr · '+description:'Wispr ile not almaya başla')
}
function liveTick(now){
 showWispr(live&&live.wispr,now)
 if(!live)return
 const b=keyByIcon('outlook'),meeting=live.calendar
 if(b){
  const n=meeting&&meeting.badge
  badge(b.querySelector('.badge'),n)
  const at=meeting&&meeting.start
  const today=Number.isFinite(at)&&at>now&&new Date(at).toDateString()===new Date(now).toDateString()
  const minutes=today&&!daily?Math.ceil((at-now)/60000):0
  const hours=Math.floor(minutes/60),rest=minutes%60
  const duration=[hours?hours+'s':'',rest?rest+'d':''].filter(Boolean).join(' ')
  const pill=b.querySelector('.nextMeeting'),label=b.querySelector('span')
  if(pill.textContent!==duration){
   pill.textContent=duration
   pill.dateTime='PT'+minutes+'M'
  }
  if(label)label.hidden=minutes>0
  pill.hidden=!minutes
  pill.classList.toggle('soon',minutes>0&&minutes<=15)
  const next=duration?'Sıradaki toplantıya '+duration.replace('s',' saat').replace('d',' dakika')+' kaldı':''
  b.title=next
  b.setAttribute('aria-label',[b.dataset.label,n?n+' okunmamış posta':'',next].filter(Boolean).join(', '))
 }
 const track=live.spotify,m=keyByIcon('spotify')
 if(m&&track&&track.status==='track'&&track.duration>0){
  const ratio=(track.position+(track.playing?Math.max(0,now-track.at):0))/track.duration
  m.querySelector('.trackbar i').style.transform='scaleX('+Math.max(0,Math.min(1,ratio))+')'
 }
}
function updateLive(data){
 live=data||{}
 if(!data)showWispr(null,Date.now()+offset)
 const teams=live.teams||{},codex=live.codex||{},track=live.spotify||{}
 const t=keyByIcon('teams'),c=keyByIcon('codex'),m=keyByIcon('spotify')
 if(t){
  badge(t.querySelector('.badge'),teams.badge)
  t.setAttribute('aria-label',t.dataset.label+(teams.badge?', '+teams.badge+' bildirim':''))
 }
 if(c)showCodex(c,codex)
 if(m){
  const song=track.status==='track',img=m.querySelector('img')
  const cover=song&&track.cover
  if(m.dataset.art!==(cover||'')){
   m.dataset.art=cover||''
   if(cover)img.setAttribute('data-cover','')
   else img.removeAttribute('data-cover')
   img.src=cover||'/icons/spotify.png'
   m.classList.toggle('hasCover',!!cover)
  }
  m.querySelector('.trackbar').hidden=!song||!track.duration
  describe(m,song?track.title:'')
  m.title=song?[track.title,track.artist].filter(Boolean).join(' · '):''
 }
 if(teams.active&&teams.session){
  if(online)lastCallRead=Date.now()
  if(teams.session!==callId){
   callId=teams.session
   openCall()
  }
  updateControls()
 }else if(callId)leaveCallView()
}
function openCall(){
 if(!callId)return
 closeSheet()
 guardUntil=Date.now()+650
 restoreTimer=!$('timer').hidden
 $('timer').hidden=$('style').hidden=true;dismissToast()
 $('meeting').hidden=false
 $('deck').hidden=true
 $('backCall').hidden=true
 $('confirmCall').hidden=true;confirming=null
}
function leaveCallView(keep=false){
 if(!keep)callId=null
 $('backCall').hidden=!callId
 $('meeting').hidden=$('confirmCall').hidden=true;confirming=null
 $('deck').hidden=!$('pair').hidden
 if(!keep&&restoreTimer&&timer)showTimer(true)
 restoreTimer=false
 guardUntil=Date.now()+350
}
function updateControls(){
 const t=live.teams
 if(!t.controls.length){
  confirming=null;$('confirmCall').hidden=true
 }
 $('callStatus').textContent=!online?'Bağlanıyor…':t.controls.length?'Toplantı sürüyor':'Denetimler bekleniyor'
 const values={mic:t.muted==null?null:!t.muted,camera:t.camera,share:t.sharing}
 for(const k of ['mic','camera','share','leave']){
  const b=$(k),available=t.controls.includes(k),on=values[k]
  b.disabled=!available||acting
  b.classList.toggle('off',on===false)
  b.classList.toggle('on',on===true)
  if(!available)b.querySelector('small').textContent='Kullanılamıyor'
  else if(k==='share'){
   b.querySelector('span').textContent=on?'Durdur':'Paylaş'
   b.querySelector('small').textContent=on?'Ekran paylaşılıyor':'Mac’te seç'
  }else if(k==='leave')b.querySelector('small').textContent='Toplantıdan çık'
  else b.querySelector('small').textContent=on==null?'Aç / kapat':on?'Açık':'Kapalı'
 }
}
async function sendControl(cmd,confirmed=false){
 if(macLocked||!online||!callId||acting||Date.now()<guardUntil||$('meeting').hidden)return
 if(!confirmed&&(cmd==='leave'||cmd==='stopShare')){
  confirming=cmd
  $('question').textContent=cmd==='leave'?'Toplantıdan ayrılmak istiyor musun?':'Ekran paylaşımı dursun mu?'
  $('confirmYes').textContent=cmd==='leave'?'Toplantıdan ayrıl':'Paylaşımı durdur'
  $('confirmCall').hidden=false
  $('confirmCancel').focus()
  return
 }
 if(confirmed&&cmd!==confirming)return
 confirming=null;$('confirmCall').hidden=true
 acting=true;updateControls()
 try{
  await api('meeting',{command:cmd,session:callId,confirmed})
  if(cmd==='share')toast('Paylaşacağın ekranı Mac’te seç.')
 }catch(e){toast(e.message,3500,'error')}
 finally{
  await new Promise(done=>setTimeout(done,850))
  acting=false;await sync(true)
 }
}
$('backCall').onclick=openCall
$('toKeys').onclick=()=>leaveCallView(true)
for(const name of ['mic','camera','share','leave'])$(name).onclick=()=>sendControl(name==='share'&&live.teams.sharing?'stopShare':name)
$('confirmCancel').onclick=()=>{confirming=null;$('confirmCall').hidden=true}
$('confirmYes').onclick=()=>sendControl(confirming,true)

showPin();sync();setInterval(tick,500);setInterval(()=>{if($('pair').hidden||!pin)sync()},1100)
