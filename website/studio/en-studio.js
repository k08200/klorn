(function(){
const $=q=>document.querySelector(q),all=q=>Array.from(document.querySelectorAll(q))
const reduced=matchMedia('(prefers-reduced-motion:reduce)')
const stage=$(".stage")
const clamp=x=>Math.max(0,Math.min(1,x)),mix=(a,b,t)=>a+(b-a)*t
function ease(x){const t=clamp(x);return t*t*(3-2*t)}
const letter=$('.letter'),summary=letter.querySelector('.summary')
const shell=$('.shell'),bar=$('.inbox-bar'),sky=$('.sky'),list=$('.trays')
const rows=[
 ['Mina Kim','Design review','Invite','09:12','#2055c4'],
 ['Alex Lee','Contract approval','Urgent','09:06','#b64626'],
 ['Sara Han','Weekly digest','Info','08:55','#007665'],
 ['Jun Park','Next week’s plan','Later','08:42','#7241ba']
]
list.innerHTML=rows.map(([name,subject,kind,time,color])=>'<div class="mailrow" style="--tone:'+color+'"><i>'+name[0]+'</i><b>'+name+'</b><time>'+time+'</time><span>'+subject+'</span><small>'+kind+'</small></div>').join('')
const badges=all('.mailrow small'),inside=$('.inside'),tabs=all('.inbox-bar>div button'),slot=$('.slot')
let w,h,clock=0
function inbox(s,open,focus,reveal,exit,left){
 const slim=w<760, tiny=h<580
 const sw=Math.min(1050,w*(slim?.94:.87)),sh=Math.min(h*(slim?.48:.50),510)
 const x=(w-sw)/2,y=h*(slim?.418:.39)
 const pad=slim?6:9,top=Math.min(61,sh*.165)
 const lw=slim?sw-2*pad:sw*.404
 const lh=slim?Math.min(62,sh*.21):sh-top-pad
 const dx=slim?pad:lw+pad,dy=slim?top+lh:top
 const rw=sw-dx-pad,rh=sh-dy-pad
 // Keep one glass frame, including the toolbar, around every stage.
 const approach=.055*s(0,3.4)+.895*focus+.05*s(6.2,10.6)
 const bx=mix(x,slim?6:w*.018,approach),by=mix(y,h*.125,approach)
 const glassW=w-2*bx,glassH=mix(sh,h*.811,approach)
 box(shell,bx,by,glassW,glassH)
 fade(shell,1-s(18.1,20.6))
 const toolbarH=mix(top,Math.min(68,h*.093),approach)
 box(bar,pad,0,glassW-2*pad,toolbarH)
 const active=clock<4.15?0:clock<9.15?1:clock<13.32?2:3
 bar.children[1].style.setProperty('--tab',active)
 tabs.forEach((el,i)=>{
  if(el.getAttribute('aria-pressed')!==String(active===i))el.setAttribute('aria-pressed',active===i)
 })
 text(bar.querySelector("span"),clock<4?'Demo':clock<9.15?'Invite':clock<13.32?'Google Calendar':'Review')
 list.style.width=lw+"px";list.style.height=lh+"px"
 move(list,pad,toolbarH,1+(slim?0:.22)*open)
 fade(list,1-s(3.32,5.78))
 badges.forEach((el,i)=>{
  const f=s(.08+i*.24,.75+i*.24)
  fade(el,f);move(el,8*(1-f),0)
 })
 move(sky,0,-h*.025*reveal,1+.24*focus+.065*reveal+.035*s(11,15)-.34*exit)
 const px=bx+mix(dx,pad,open),py=by+toolbarH+mix(dy-top,0,open)
 const width=bx+glassW-pad-px,height=by+glassH-pad-py
 // Keep the sender and the text in the pane's own coordinate system
 // throughout expansion. Only the crop and translation need to move.
 const originX=(slim?6:w*.018)+pad,originY=h*.125+Math.min(68,h*.093)
 box(letter,px,py,w,h)
 letter.style.clipPath='inset(0 '+(w-width)+'px '+(h-height)+'px 0 round 15px)'
 // Keep the invitation and calendar on the same plane as the camera moves in.
 const depth=.085*s(4.45,8.28)*(1-s(8.28,11.25))+.034*s(10.55,12.9)*(1-s(13.1,15.9))
 move(inside,-originX*open,-originY*open,1+depth)
 fade(letter,1-s(18.38,21))
 letter.style.borderRadius=mix(16,0,open)+'px'
 surface.style.opacity=1-.21*open
 const side=mix(Math.min(rw*.06,38),left,open)
 const sz=mix(Math.min(1,rh/182),Math.min(1.42,w/320,h/525),open)
 const center=mix(rh*.158,h*.335-originY,open)
 const margin=side-originX*open
 summary.style.width=(width-2*margin)/sz+'px'
 summary.style.height='40px'
 move(summary,margin,center-20-55*reveal,sz)
 fade(summary,1-s(8.04,9.2))
 return {side,rh,rw}
}
tabs.forEach((el,i)=>el.onclick=()=>jump([2.25,7.85,11.88,17.3][i]))
list.firstElementChild.onclick=()=>jump(7.85)

 const intro=$('.intro'),pause=$('.pause')
const body=$('.body'),date=$('.date'),calendar=$('.calendar'),eventBox=$('.event'),compose=$('.compose')
const aText=compose.querySelector('p'),status=compose.querySelector('small')
const words='Hi Mina, Thursday at 2 PM works.\nI’ll review the designs beforehand.'
function fade(el,n){
 el.style.opacity=n;el.style.visibility=n<.002?'hidden':'visible'
 if(el.inert!==(n<.15))el.inert=n<.15
}
function text(el,str){if(el.textContent!==str)el.textContent=str}
function move(el,x,y,z=1,r=0){
 el.style.transform='translate3d('+x+'px,'+y+'px,0) scale('+z+') rotate('+r+'deg)'
}
const surface=$('.surface'),subject=$('.subject')
function box(el,x,y,width,height){
 move(el,x,y)
 el.style.width=width+'px';el.style.height=height+'px'
}
function anchor(el,x,y,font,base){
 el.style.fontSize=base+"px"
 move(el,x,y-base*.575,font/base)
}
function draw(){
 const t=clock,s=(a,b)=>ease((t-a)/(b-a))
 const compact=w<870,phone=w<610,low=h<491
 const focus=s(1.85,8.18),open=s(2.18,8.24)
 const reveal=s(7.72,9.2),reply=s(11.74,14.86)
 const end=s(18,21.9),exit=s(17.85,21.15)
 const lift=s(2.25,5.1)
 fade(intro,1-s(2.4,4.1))
 move(intro,0,-lift*.13*h,1+lift*.035)
 const inner=Math.min(.82*w,1.28*h,1260),left=(w-inner)/2
 const {side,rh,rw}=inbox(s,open,focus,reveal,exit,left)
 // The subject and the proposed time are the same two nodes for the entire journey.
 const narrow=w<=680
 const calW=Math.min(w*(narrow?.86:.875),1680)
 const calX=(w-calW)/2
 const gutter=Math.min(98,Math.max(48,w*.06))
 const cellWidth=(calW-gutter)/(narrow?1:3)
 const cellX=calX+gutter+(narrow?0:cellWidth)
 const cellY=h*.30+h*.50*(.16+.42)
 const cellH=h*.105
 const rowX=mix(cellX+3,left,reply)
 const rowY=mix(cellY+2,h*.322,reply)
 const rowW=mix(cellWidth-6,inner,reply)
 const rowH=mix(cellH-4,h*.108,reply)
 const zoom=s(7.78,9.34),wrap=s(8.38,9.58),into=s(9.16,11.26)
 const inset=Math.min(24,Math.max(10,rowW*.05))
 const out=s(18.42,19.82)
 const note=$('.detected')
 move(note,side,mix(rh*.805,h*.805,open))
 fade(note,s(.9,1.94)*(1-s(2.85,4.18)))
 body.style.width=Math.max(rw-side*2,inner)+"px"
 body.style.height=h*.195+"px"
 const font=Math.min(w<870?Math.min(w*.048,h*.038):Math.max(19,Math.min(w*.0234,h*.0365,42)),42)
 const startFont=Math.min(rh*.071,rw*.043,18)
 const line1=body.children[0],line2=body.children[1]
 body.style.display='block'
 body.style.fontSize=font+'px'
 for(const [i,line] of [line1,line2].entries()){
  line.style.position='absolute'
  line.style.transformOrigin='0 0'
  move(line,side-reveal*w*.065,mix(rh*(i?.658:.423),h*(i?.725:.535),open)+reveal*h*(i?.155:-.105),mix(startFont/font,1,open)*(1+.25*reveal))
 }
 fade(body,1-s(7.72,8.48))
 const swell=s(17.94,20.97)
 const itemFont=Math.min(rowW*.088,h*.031,30)
 const dateFont=Math.min(rowW*.07,h*.023,23)
 const titleFont=Math.min(inner*.114,h*.085,105)
 const chipFont=Math.min(inner*.091,h*.055,62)
 // Measure only after layout/font changes. The blue mark is the event itself.
 const peak=Math.min(inner*.133,h*.099,122)
 const size=mix(mix(mix(Math.min(rh*.087,rw*.055,21),chipFont,open),peak,zoom),dateFont,into)
 const pad=size*.19
 const markW=dateRatio*size+2*pad
 const dx=mix(mix(side,(w-markW)/2+pad,zoom),rowX+inset,into)
 const dateY=mix(mix(mix(rh*.582,h*.632,open),h*.576,zoom),rowY+rowH*.72,into)
 const sx=mix(mix(side,dx,zoom),rowX+inset,into)
 const sy=mix(mix(mix(rh*.322,h*.458,open),h*.455,zoom),rowY+rowH*.34,into)
 const heading=mix(mix(mix(Math.min(rh*.113,rw*.069,29),titleFont,open),peak*.49,zoom),itemFont,into)
 const cardX=dx-mix(pad,inset,wrap)
 const cardY=mix(dateY-size*.69,sy-mix(h*.05,rowH*.34,into),wrap)
 const cardW=mix(markW,mix(peak*(dateRatio+.38)+2*inset,rowW,into),wrap)
 const cardH=mix(dateY+size*.69,mix(h*.67,rowY+rowH,into),wrap)-cardY
 const fill=.18+.82*s(.2,1.55)
 box(eventBox,mix(cardX,-w*.09,swell),mix(cardY,-h*.06,swell),mix(cardW*fill,w*1.18,swell),mix(cardH,h*1.12,swell))
 eventBox.style.borderRadius=mix(mix(size*.25,13,wrap),0,swell)+'px'
 eventBox.style.setProperty('--frame',s(9.29,9.83))
 eventBox.style.maskImage=wrap>0&&wrap<1?'linear-gradient(transparent, black '+(26*Math.sin(Math.PI*wrap))+'%)':'none'
 fade(eventBox,(.56+.44*wrap)*(1-s(18.07,20.9)))
 fade(slot,s(10.76,11.38)*(1-s(17.92,18.57)))
 // Project the grid from the moving Thursday cell. Its edges stay registered
 // to the highlight until the event lifts into the reply header.
 const gridScale=reply>0?1:Math.min(2.4,cardW/(cellWidth-6))
 const scale=mix(gridScale,1.055,reply)
 const gridX=mix(cardX-(cellX+3-calX)*scale,calX-calW*.0275,reply)
 const gridY=mix(cardY+cardH*.5-(cellY+cellH*.5-h*.30)*scale,h*.24,reply)
 calendar.style.width=calW+'px';calendar.style.height=h*.5+'px'
 calendar.style.transformOrigin='0 0'
 move(calendar,gridX,gridY,scale)
 const unfold=s(8.93,11.14)*(1-s(12.1,14.04))
 const close=1-unfold
 calendar.style.clipPath='inset('+[cellY-h*.3,calX+calW-cellX-cellWidth,h*.8-cellY-cellH,cellX-calX].map(v=>v*close+'px').join(' ')+' round '+12*close+'px)'
 fade(calendar,s(8.96,9.72)*(1-s(12.34,13.75)))
 fade(calendar.querySelector('.grid>div:nth-child(2) i:nth-of-type(2)'),s(9.95,10.58)*(1-s(11.92,12.62)))
 const liftEvent=h*.115*s(18.24,19.98)
 anchor(subject,sx,sy-liftEvent,heading,titleFont)
 anchor(date,dx,dateY-liftEvent,size,peak)
 fade(subject,1-out)
 fade(date,1-out)
 compose.style.width=inner+"px";compose.style.height=h*.33+"px"
 const sheet=s(12.82,14.76)
 fade(compose,s(12.82,13.92)*(1-s(17.84,18.98)))
 compose.style.clipPath='inset(0 0 '+(1-sheet)*100+'% 0)'
 move(compose,cardX,cardY+cardH+h*(.044*sheet-.036*s(17.84,18.98)),cardW/inner)
 text(aText,words.slice(0,Math.ceil(words.length*s(14.32,16.85))))
 fade(status,s(16.7,17.38))
 pause.style.setProperty("--progress", (clamp(t/18.5)*360)+"deg")
 const landing=s(18.82,20.87)
 fade($('#download'),landing)
 move($('#download'),0,(1-landing)*h*.215,.82+.18*landing)
 fade($('footer'),s(20.05,21.66))
}




const duration=22
let wait=0
const tour=klornTour({
 button:pause,seconds:19.5,initial:(reduced.matches?2.4:.15)/duration,
 paint(x){if(x<1)wait=0;clock=x*duration;draw()},
 speed(x){
  const t=x*duration
  return 1-.18*ease((t-2.5)/2)*ease((14.9-t)/2)
 },
 repeat(dt){
  const download=$('#download')
  if(download.matches(':hover,:focus-within'))wait=0
  else wait+=dt
  if(wait<5)return false
  wait=0
  download.animate([{opacity:1,visibility:'visible',translate:'0 -50%'},{opacity:0,visibility:'visible',translate:'0 -18%'}],{duration:750,easing:'ease-out'})
  for(const el of [intro,shell,bar,$('.trays')])el.animate([{opacity:0,translate:'0 28px'},{opacity:1,translate:'0 0'}],{duration:850,easing:'ease-in-out'})
  return true
 }
})
function jump(t,play){wait=0;tour.seek(t/duration,play)}
let dateRatio=6
function measure(){
 w=stage.clientWidth;h=stage.clientHeight
 date.style.fontSize='100px'
 dateRatio=date.offsetWidth/100
 tour.measure(Math.max(1,document.documentElement.scrollHeight-innerHeight))
}
all('a[href^="#"]').forEach(a=>a.onclick=e=>{
 e.preventDefault()
 if(a.hash==='#home')jump(.15,true)
 else if(a.hash==='#download')jump(duration)
 else jump(7.85,true)
})

addEventListener('resize',measure)
document.fonts.ready.then(measure)
measure()
if(location.hash==='#download')jump(duration)

})()
