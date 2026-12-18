const el=id=>document.getElementById(id)
async function statusOf(action){
 try{
 const query=async (name,body)=>{
  const r=await fetch('/api/'+name,body?{method:'POST',body:'{}',headers:{'Content-Type':'application/json'}}:{})
  if(!r.ok)throw Error()
  return r.json()
 }
 if(action)await query(action,true)
 const s=await query('status')
 el('status').textContent=s.online?'● Panel bağlı':s.paired?'Panel çevrimdışı':'Eşleme bekleniyor'
 el('address').textContent=s.panelUrl||'Mac’i ev ağına bağla ve Masa’yı yeniden başlat.'
 el('revoke').hidden=!s.paired
 el('intro').hidden=s.paired
 const a=s.access
 el('links').hidden=!a
 if(a){
  show('teams',a.teams?'Erişim açık':'',!a.teams)
  show('calendar',({ok:'Takvim bağlı',otherWeek:'Bu haftayı seç',error:'Okunamadı',closed:'Uygulama kapalı',permission:'Erişim gerekli',noWindow:'Takvimi aç',loading:'Kontrol ediliyor'})[a.calendar]||'Okunamadı',false)
  show('spotify',({closed:'Uygulama kapalı',track:'Bağlı',idle:'Parça bekleniyor',error:'Okunamadı'})[a.spotify]||'',a.spotify==='denied')
  show('codex',({busy:'Çalışıyor',waiting:'Onay bekliyor',ready:'Yanıt hazır',interrupted:'Kesildi',idle:'Boşta'})[a.codex]||'Okunamadı',false)
 }
 el('pin').textContent=s.pin||''
 el('info').textContent=s.pin?'Sonoff’a bu kodu gir. Kalan süre '+Math.max(0,Math.ceil((s.expires-Date.now())/1000))+' sn.':s.paired?'Bu Mac açık kaldığı sürece paneli kullanabilirsin.':'Bağlamak için bir kod al.'
 }catch{el('status').textContent='Masa kapalı. Başlat dosyasını aç.';el('pin').textContent=''}
}
el('new').onclick=()=>statusOf('pin')
el('revoke').onclick=()=>{if(confirm('Bağlı panelin Mac erişimi kaldırılsın mı?'))statusOf('revoke')}
function show(kind,value,prompt){
 const label=el(kind+'Status')
 label.textContent=value
 label.classList.toggle('ok',['Erişim açık','Bağlı','Çalışıyor','Yanıt hazır'].includes(value))
 const btn=document.querySelector('[data-kind="'+kind+'"]')
 if(btn)btn.hidden=!prompt
}
document.querySelectorAll('[data-kind]').forEach(btn=>btn.onclick=async()=>{
 btn.disabled=true
 el('notice').textContent=btn.dataset.kind==='teams'?'Erişilebilirlik ayarlarında Masa Paneli’ni aç.':'macOS izin penceresini kontrol et.'
 try{
  const r=await fetch('/api/authorize',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({kind:btn.dataset.kind})})
  if(!r.ok)throw Error()
  setTimeout(()=>{el('notice').textContent=''},12000)
 }catch{el('notice').textContent='İzin penceresi açılamadı. Sistem Ayarları’nda Gizlilik ve Güvenlik bölümüne bak.'}
 finally{btn.disabled=false;statusOf()}
})
statusOf();setInterval(()=>statusOf(),1500)

async function focusMusic(save){
 const input=el('playlist'),result=el('musicResult')
 const options=save?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({playlist:input.value})}:{}
 try{
  const res=await fetch('/api/focus-music',options)
  const data=await res.json()
  if(!res.ok){result.textContent=data.error;return}
  if(save||!input.value)input.value=data.playlist
  result.textContent=save?(data.playlist?'Liste kaydedildi.':'Odak müziği kapalı.'):''
 }catch{result.textContent='Mac’e bağlanılamadı.'}
}
el('musicForm').onsubmit=e=>{e.preventDefault();focusMusic(true)}
focusMusic(false)
