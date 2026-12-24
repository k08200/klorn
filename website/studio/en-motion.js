// One normalized camera for wheel, touch, native keyboard scrolling and chapter buttons.
window.klornTour = function({paint, button, seconds, initial=0, speed=()=>1, repeat}){
 const reduce=matchMedia('(prefers-reduced-motion:reduce)')
 if(!location.hash){
  history.scrollRestoration='manual'
  scrollTo({top:0,behavior:'instant'})
 }
 const clamp=x=>Math.max(0,Math.min(1,x))
 let x=initial, target=x, v=0, range=0, ownY=0, frame=0, last=0, cadence=1/60
 let mode='auto', delay=0, hidden=false, enabled=false
 let direction=1, quiet=0
 // Playback intent survives wheel, touch, chapter selection and direction changes.
 let paused=reduce.matches
 const playing=()=>!paused && mode!=='idle'
 function ui(){
  const on=playing()
  const label=on?'Pause':x>=.999?'Replay':'Resume'
  if(button.title===label)return
  button.dataset.playing=String(on)
  button.title=label
  button.setAttribute('aria-label',label)
 }
 function queue(){
  if(!frame&&enabled&&!hidden&&!document.hidden)frame=requestAnimationFrame(tick)
 }
 function sync(){
  const top=Math.round(x*range)
  if(Math.abs(top-ownY)>.5){
   scrollTo({top,behavior:'instant'})
   ownY=scrollY
  }
 }
 function scroll(){
  if(!enabled||Math.abs(scrollY-ownY)<.5)return
  ownY=scrollY
  target=clamp(ownY/range)
  mode='wheel'
  if(reduce.matches){x=target;v=0;paint(x);mode='idle'}
  ui();queue()
 }
 // Keep rapid wheel bursts near the current view. Drop queued travel on reversal.
 function wheel(e){
  if(!enabled||hidden||reduce.matches||e.ctrlKey||e.metaKey||!e.cancelable||
     Math.abs(e.deltaY)<=Math.abs(e.deltaX))return
  const dy=e.deltaY*(e.deltaMode===1?16:e.deltaMode===2?innerHeight:1)
  if(mode!=='scrub'&&((x===0&&dy<0)||(x===1&&dy>0)))return
  e.preventDefault()
  const queued=mode==='scrub'&&(target-x)*dy>0?target-x:0
  direction=Math.sign(dy)
  quiet=0
  // Forward autoplay already contributes distance between successive ticks.
  const step=(dy>0&&!paused?.84:1.10)*dy/range
  const limit=.105
  target=clamp(x+Math.max(-limit,Math.min(limit,queued+step)))
  mode='scrub'
  ui();queue()
 }
 function seek(to,play=!paused){
  if(!enabled)return
  target=clamp(to)
  if(play&&!reduce.matches)paused=false
  if(target===1||to===initial||to===.15/22){
   for(const el of document.querySelectorAll('#download,.intro,.shell,.inbox-bar,.trays')){
    for(const animation of el.getAnimations())animation.cancel()
   }
   mode=target===1||paused?'idle':'auto'
   delay=last=v=0;x=target;sync();paint(x);ui()
   if(target===1)document.getElementById('download').focus({preventScroll:true})
   else document.querySelector('header .logo').focus({preventScroll:true})
   queue();return
  }
  mode='seek'
  if(reduce.matches){mode='idle';x=target;v=0;sync();paint(x)}
  ui();queue()
 }
 function tick(now){
  frame=0
  if(!enabled||hidden||document.hidden)return
  scroll()
  const elapsed=last?(now-last)/1000:cadence
  last=now
  // Suppress isolated long frames without changing velocity on high refresh displays.
  cadence+=.18*(Math.min(.08,elapsed)-cadence)
  const dt=Math.max(.001,Math.min(elapsed,cadence*1.35,mode==='auto'?.045:.032))
  const old=x
  if(mode==='auto'){
   if(delay>0)delay-=Math.min(.25,elapsed)
   else{
    v+=(1/seconds-v)*(1-Math.exp(-10*dt))
    x=clamp(x+v*dt)
    if(x===1){
     v=0
     if(repeat){if(repeat(dt))x=initial}
     else{mode='idle';ui()}
    }
    sync()
   }
  }else if(mode==='scrub'){
   // Follow a moving target. Preserve the camera velocity across wheel ticks.
   quiet+=dt
   const forward=!paused&&direction>0
   const cruise=forward?1/seconds:0
   const cap=.228*speed(x)
   const steps=Math.ceil(dt*180), step=dt/steps
   for(let i=0;i<steps;i++){
    const gap=target-x
    const rate=gap*v<0?18:9.5
    const drive=rate*gap-(v-cruise)
    const desired=Math.max(-cap,Math.min(cap,cruise+drive))
    const next=v+(desired-v)*(1-Math.exp(-rate*step))
    x=clamp(x+(v+next)*.5*step)
    target=clamp(target+cruise*step)
    v=next
   }
   if((x===1&&direction>0)||(x===0&&direction<0)){
    v=0;target=x
   }
   if(forward&&Math.abs(target-x)<.00025){
    mode='auto';delay=0
   }else if(!forward&&Math.abs(target-x)*range<.6&&Math.abs(v)<.001){
    x=target;v=0;mode=paused?'idle':'auto';delay=0
   }else if(!paused&&direction<0&&quiet>.57&&Math.abs(v)<.018){
    mode='auto';delay=0
   }
   sync();ui()
  }else if(mode==='wheel'||mode==='seek'){
   const seekMode=mode==='seek'
   const omega=seekMode?13:16
   // Linear critical damping near the target, bounded cruise speed for long trips.
   const steps=Math.ceil(dt*150), step=dt/steps
   for(let i=0;i<steps;i++){
    const vmax=seekMode?.52*speed(x)+Math.min(.48,Math.abs(target-x)*1.25):.205*speed(x)
    const desired=Math.max(-vmax,Math.min(vmax,omega*(target-x)-v))
    const next=v+(desired-v)*(1-Math.exp(-omega*step))
    x=clamp(x+(v+next)*.5*step)
    v=next
   }
   if((Math.abs(target-x)+Math.abs(v)/omega)*range<.6){
    x=target;v=0
    mode=paused||x===1?'idle':'auto'
    delay=seekMode?1:.28;ui()
   }
   if(seekMode)sync()
  }
  if(old!==x)paint(x)
  if(mode!=='idle')queue()
  else last=0
 }
 function stop(){paused=true;mode='idle';v=0;sync();ui()}
 function restart(){
  paused=false;mode='auto';delay=0;v=0;x=target=initial
  last=0;sync();paint(x);ui();queue()
 }
 button.onclick=()=>{
  if(playing())stop()
  else if(x>=.999)restart()
  else{paused=false;mode='auto';delay=0;v=0;sync();ui();queue()}
 }
 function measure(length){
  if(!enabled){
   if(scrollY>0&&length>0&&location.hash)x=clamp(scrollY/length)
   if(reduce.matches)mode='idle'
  }
  enabled=length>0
  if(!enabled)return
  range=length;ownY=scrollY;sync();paint(x);ui();queue()
 }
 addEventListener('scroll',scroll,{passive:true})
 addEventListener('wheel',wheel,{passive:false})
 document.addEventListener('visibilitychange',()=>{last=0;queue()})
 reduce.addEventListener('change',stop)
 if(window.frameElement){
  const observe=()=>{hidden=window.frameElement.inert;last=0;queue()}
  new MutationObserver(observe).observe(window.frameElement,{attributes:true,attributeFilter:['inert']})
  observe()
 }
 return {measure,seek,stop,playing,refresh:()=>enabled&&paint(x)}
}
