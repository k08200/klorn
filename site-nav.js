// Static links and language choices are localized in each document.
(function () {
  // Disclosure menu. Below the header breakpoint the section links collapse
  // behind a button; click toggles, click away or Escape closes, and Escape
  // returns focus to the button so keyboard users are never stranded.
  document.querySelectorAll('[data-menu-toggle]').forEach(function (btn) {
    var menu = document.getElementById(btn.getAttribute('aria-controls'));
    if (!menu) return;

    function setOpen(open) {
      if (open) menu.setAttribute('data-open', '');
      else menu.removeAttribute('data-open');
      btn.setAttribute('aria-expanded', open ? 'true' : 'false');
    }

    btn.addEventListener('click', function (e) {
      e.stopPropagation();
      setOpen(!menu.hasAttribute('data-open'));
    });
    menu.addEventListener('click', function (e) {
      if (e.target.closest && e.target.closest('a')) setOpen(false);
    });
    document.addEventListener('click', function (e) {
      if (!menu.hasAttribute('data-open')) return;
      if (menu.contains(e.target) || btn.contains(e.target)) return;
      setOpen(false);
    });
    document.addEventListener('keydown', function (e) {
      if (e.key !== 'Escape' || !menu.hasAttribute('data-open')) return;
      setOpen(false);
      btn.focus();
    });
  });

  // Subpage Download button: the .dmg is the default, Windows visitors get the
  // installer instead. Same platform signal as the landing's download row.
  var uaData = navigator.userAgentData;
  var raw = String((uaData && uaData.platform) || navigator.platform ||
                   navigator.userAgent || '');
  if (!/win/i.test(raw) || /mac|iphone|ipad|ipod/i.test(raw)) return;
  // The landing and /download/ buttons carry the Apple mark beside "Download
  // for Mac". The label swap keeps that icon, so a Windows visitor saw an Apple
  // logo on "Download for Windows". The installer gets the Windows mark.
  var WIN_MARK = 'M3 3h8.5v8.5H3zm9.5 0H21v8.5h-8.5zM3 12.5h8.5V21H3zm9.5 0H21V21h-8.5z';
  document.querySelectorAll('.dl-cta[data-win-href]').forEach(function (a) {
    a.setAttribute('href', a.getAttribute('data-win-href'));
    a.removeAttribute('rel');
    var mark = a.querySelector('svg path');
    if (mark) mark.setAttribute('d', WIN_MARK);
  });
})();

// Generate a reading index only for documents with enough sections.
(function () {
 const article = document.querySelector('.article[data-toc]')
 if (!article) return
 const headings = [...article.querySelectorAll('h2')]
 if (headings.length < 3) return
 const panel = document.createElement('details')
 panel.className = 'read-nav'
 const label = document.createElement('summary')
 label.textContent = article.dataset.toc
 panel.append(label)
 const links = headings.map((heading,i)=>{
  if (!heading.id) heading.id='section-'+(i+1)
  const link=document.createElement('a')
  link.href='#'+heading.id
  link.textContent=heading.textContent.trim()
  panel.append(link)
  return link
 })
 const desktop = matchMedia('(min-width:980px)')
 panel.open=desktop.matches
 desktop.addEventListener('change',()=>{panel.open=desktop.matches})
 article.parentElement.classList.add('reading')
 article.before(panel)
 let pending=false, selected=-1
 function update(){
  pending=false
  let index=-1
  headings.forEach((h,i)=>{if(h.getBoundingClientRect().top<155)index=i})
  if(index===selected)return
  links[selected]?.removeAttribute('aria-current')
  links[index]?.setAttribute('aria-current','location')
  selected=index
 }
 addEventListener('scroll',()=>{if(!pending){pending=true;requestAnimationFrame(update)}},{passive:true})
 update()
})()
