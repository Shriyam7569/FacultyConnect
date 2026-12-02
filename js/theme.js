/* FacultyConnect — theme switcher: Colour (plum) · White · Black. Saved per browser. */
(function(){
  const THEMES = {plum:'#2F1535', white:'#FFFFFF', black:'#000000'};
  function current(){ const t = document.documentElement.getAttribute('data-theme'); return THEMES[t] ? t : 'plum'; }
  function apply(t, save){
    if(!THEMES[t]) t = 'plum';
    document.documentElement.setAttribute('data-theme', t);
    const meta = document.querySelector('meta[name="theme-color"]'); if(meta) meta.setAttribute('content', THEMES[t]);
    document.querySelectorAll('[data-set-theme]').forEach(b=> b.setAttribute('aria-pressed', b.dataset.setTheme===t ? 'true' : 'false'));
    if(save){ try{ localStorage.setItem('fc_theme', t); }catch(e){} }
  }
  window.setTheme = t => { apply(t, true); if(window.FCSound) window.FCSound.toggle(); };
  document.querySelectorAll('[data-set-theme]').forEach(b=> b.addEventListener('click', ()=> window.setTheme(b.dataset.setTheme)));
  apply(current(), false);
})();
