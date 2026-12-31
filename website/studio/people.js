// The landing demo: one camera move into Klorn's Home, then one mail answered.
// Every state is a function of the clock, so scrolling back plays it backwards.
(function(){
const $=q=>document.querySelector(q),all=q=>Array.from(document.querySelectorAll(q))
const reduced=matchMedia('(prefers-reduced-motion:reduce)')
const stage=$('.stage'),shell=$('.shell'),sky=$('.sky'),intro=$('.intro'),download=$('#download'),pause=$('.pause')
const sheet=$('.ph-sheet'),roll=$('.ph-roll'),view=$('.ph-sheet-in'),toast=$('.ph-toast'),homes=all('[data-home]')
const choose=$('[data-home="0"] .ph-pick'),write=$('.ph-write')
const clamp=x=>Math.max(0,Math.min(1,x)),mix=(a,b,t)=>a+(b-a)*t
const ease=x=>{const t=clamp(x);return t*t*(3-2*t)}
const duration=22
// Seconds on the clock: the answer opens, the reply goes out.
const OPEN=10.2,SENT=14.2
// Air between the demo and the lower edge of the window.
const GAP=20
let w=0,h=0,fw=0,fh=0,clock=0,step=-1,wait=0,travel=0,reach=0
function fade(el,n){
 el.style.opacity=n;el.style.visibility=n<.002?'hidden':'visible'
 if(el.inert!==(n<.15))el.inert=n<.15
}
function pick(i){
 all('.ph-pill').forEach(b=>b.setAttribute('aria-pressed',b.dataset.pick==i))
 all('[data-text]').forEach(p=>{p.hidden=p.dataset.text!=i})
}
function show(next){
 if(next===step)return
 const held=roll.contains(document.activeElement)
 step=next
 shell.dataset.step=next
 homes.forEach((el,i)=>{el.hidden=i!==(next===2?1:0)})
 choose.hidden=next!==0;write.hidden=next===0
 // How far the mail under the question lies, in one column.
 travel=Math.max(0,roll.scrollHeight-view.clientHeight)
 // How far the written reply's Send button lies below a small phone's edge.
 reach=next===1?Math.max(0,write.offsetTop+write.offsetHeight+16-view.clientHeight):0
 // The pressed button is gone: focus goes to what took its place.
 if(held&&!roll.contains(document.activeElement)||held&&!document.activeElement.offsetParent)
  $(['[data-pick]','.ph-primary','.ph-group li:nth-child(2) button'][next]).focus({preventScroll:true})
}
function draw(){
 const t=clock,s=(a,b)=>ease((t-a)/(b-a))
 const slim=w<760,grow=s(1.85,5.6),out=s(17.85,20.6)
 fade(intro,1-s(2.3,3.8))
 intro.style.transform='translate3d(0,'+-.13*h*s(2.1,4.6)+'px,0)'
 const top=ceiling(),end=Math.min(widest(),(h-top-(slim?0:GAP))/fh)
 const y=h*(slim?.425:.4)
 // Under the first line, too, the whole window is in sight, never its upper half.
 const start=slim?end*.95:Math.min(end*.87,(h-y-GAP)/fh)
 const z=mix(start,end,grow)
 shell.style.transform='translate3d('+(w-fw*z)/2+'px,'+(mix(y,top,grow)+h*.12*out)+'px,0) scale('+z+')'
 // Moving: one layer. At rest the text is drawn again, sharp, at its own size.
 shell.style.willChange=grow>0&&grow<1||out>0&&out<1?'transform':'auto'
 fade(shell,1-out)
 sky.style.transform='translate3d(0,0,0) scale('+(1+.16*grow-.1*out)+')'
 show(t<OPEN?0:t<SENT?1:2)
 shell.dataset.press=t>OPEN-.9&&t<OPEN?1:t>SENT-.8&&t<SENT?2:0
 // One column keeps the mail below: go down to it and come back up.
 roll.style.transform='translate3d(0,'+-(step?reach*s(OPEN+.4,OPEN+1.3):travel*s(6,7.4)*(1-s(8.3,9.3)))+'px,0)'
 toast.classList.toggle('on',t>=SENT+.2&&t<17.4)
 pause.style.setProperty('--progress',clamp(t/18.5)*360+'deg')
 const landing=s(18.6,20.8)
 fade(download,landing)
 download.style.transform='translate3d(0,'+(1-landing)*h*.2+'px,0) scale('+(.84+.16*landing)+')'
 fade($('footer'),s(20.05,21.66))
}
const tour=klornTour({
 button:pause,seconds:19.5,initial:(reduced.matches?2.2:.15)/duration,
 paint(x){if(x<1)wait=0;const t=x*duration;if(t<1&&t<clock)pick(0);clock=t;draw()},
 repeat(dt){
  if(download.matches(':hover,:focus-within'))wait=0
  else wait+=dt
  if(wait<5)return false
  wait=0
  download.animate([{opacity:1,visibility:'visible',translate:'0 -50%'},{opacity:0,visibility:'visible',translate:'0 -18%'}],{duration:750,easing:'ease-out'})
  for(const el of [intro,shell])el.animate([{opacity:0,translate:'0 28px'},{opacity:1,translate:'0 0'}],{duration:850,easing:'ease-in-out'})
  return true
 }
})
function jump(t,play){wait=0;tour.seek(t/duration,play)}
const ceiling=()=>Math.max(h*.115,62)
const widest=()=>w*(w<760?.97:.965)/fw
// The height the demo needs so that no step of it is cut off.
function needed(){
 // The air under the sheet is the air beside it.
 const chrome=sheet.offsetTop+sheet.offsetLeft
 let most=0
 shell.style.height='0px'
 for(let i=0;i<3;i++){step=-1;show(i);most=Math.max(most,roll.scrollHeight)}
 return chrome+most
}
function measure(){
 w=stage.clientWidth;h=stage.clientHeight
 // The app at this window's own width, up to a laptop's.
 fw=Math.min(w,1440)
 const slim=w<760,room=(h-ceiling()-(slim?0:GAP))/widest()
 shell.style.width=fw+'px'
 shell.classList.remove('ph-low')
 if(slim)fh=Math.max(520,room)
 else{
  // The mail decides the height, and draw() scales the window until it fits.
  if(needed()>room)shell.classList.add('ph-low')
  fh=Math.max(needed(),Math.min(room,860))
 }
 shell.style.height=fh+'px'
 step=-1
 tour.measure(Math.max(1,document.documentElement.scrollHeight-innerHeight))
}
shell.addEventListener('click',e=>{
 const b=e.target.closest('[data-pick],[data-go]')
 if(!b)return
 const t=b.dataset.pick?OPEN+.4:+b.dataset.go
 jump(t)
 if(b.dataset.pick)pick(b.dataset.pick)
})
// Tabbed to while it is still under the first line: open it, so it is in sight.
shell.addEventListener('focusin',e=>{
 if(clock<5&&e.target!==pause&&e.target.matches(':focus-visible'))jump(6)
})
all('a[href^="#"]').forEach(a=>a.onclick=e=>{
 e.preventDefault()
 jump(a.hash==='#download'?duration:.15,a.hash!=='#download')
})
addEventListener('resize',measure)
document.fonts.ready.then(measure)
measure()
if(location.hash==='#download')jump(duration)
})()
