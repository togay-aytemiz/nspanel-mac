// The strip is a read-only projection. Only calendar.meetings can authorize Join.
const privateText=/:\/\/|msteams:|mailto:|tel:|data:|www\.|@|[/\\]|\p{C}|\d{8,}|\.\p{L}{2,}|\d+\.\d+\.\d+\.\d+/iu
const cancelled=/^\s*(?:cancelled|canceled|[iİı]ptal(?: ed[iİı]ld[iİı])?|declined|redded[iİı]ld[iİı])\s*:/iu

export function dayAgenda(raw,now){
  if(!Number.isSafeInteger(now)||raw?.status!=='ok'||!Array.isArray(raw.agenda))return []
  const day=new Date(now)
  const midnight=day.setHours(0,0,0,0)
  const tomorrow=day.setDate(day.getDate()+1)
  const rows=new Map()
  for(const item of raw.agenda){
    const {start,end,title}=item||{}
    if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start<midnight||start>=tomorrow||
       end<=start||end-start>=86400000||item.allDay||item.canceled||item.cancelled||
       (start===midnight&&end>=tomorrow))continue
    const subject=typeof title==='string'?title.split(/[,;\r\n]/,1)[0].trim():''
    if(cancelled.test(subject))continue
    const safe=end<=now||!subject||privateText.test(subject)?'Etkinlik':Array.from(subject).slice(0,64).join('')
    rows.set(start+'-'+end+'-'+safe,{start,end,title:safe})
  }
  return [...rows.values()].sort((a,b)=>a.start-b.start||a.end-b.end||a.title.localeCompare(b.title,'tr'))
}
