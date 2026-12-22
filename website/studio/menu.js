const trigger=document.querySelector('.menu-trigger')
const menu=document.querySelector('#site-menu')
function setMenu(open){
 trigger.setAttribute('aria-expanded',String(open))
 menu.classList.toggle('open',open)
}
trigger.addEventListener('click',()=>setMenu(!menu.classList.contains('open')))
document.addEventListener('click',event=>{if(!trigger.contains(event.target))setMenu(false)})
document.addEventListener('keydown',event=>{
 if(event.key==='Escape'&&menu.classList.contains('open')){setMenu(false);trigger.focus()}
})
