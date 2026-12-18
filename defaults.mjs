export function defaults(apps) {
  const one = (label,icon,color,...actions) => ({label,icon,color,actions})
  const app = id => ({type:'app',id})
  return {wallpaper:'dusk',dim:12,labels:true,clock:true,slots:[
    one('Teams','teams','#6964dd',{type:'pause'},app('com.microsoft.teams2')),
    one('Spotify','spotify','#19ba67',app('com.spotify.client')),
    one('Kitle','away','#7eead6',{type:'away'}),
    one('Wispr','wispr','#f4e5c9',{type:'wispr'}),
    one('Obsidian','obsidian','#9063ee',app('md.obsidian')),
    one('Codex','codex','#ffffff',app('com.openai.codex')),
    one('Odak · 25 dk','timer','#ffae60',{type:'timer',seconds:1500}),
    one('Mola · 5 dk','cup','#f7d891',{type:'timer',seconds:300}),
    one('Outlook','outlook','#448dff',app('com.microsoft.Outlook'))
  ].map(s=>s.actions.some(a=>a.type==='app'&&!apps.some(v=>v.id===a.id))?null:s)}
}
