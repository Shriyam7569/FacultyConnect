/* FacultyConnect — light / dark mode. Saved per browser; first visit follows the device setting. */
(function(){
  const BAR = {light:'#2F1535', dark:'#1A0B1E'};
  function current(){ return document.documentElement.getAttribute('data-mode')==='dark' ? 'dark' : 'light'; }
  function apply(m, save){
    if(m==='dark') document.documentElement.setAttribute('data-mode','dark'); else document.documentElement.removeAttribute('data-mode');
    const meta = document.querySelector('meta[name="theme-color"]'); if(meta) meta.setAttribute('content', BAR[m] || BAR.light);
    document.querySelectorAll('[data-set-mode]').forEach(b=> b.setAttribute('aria-pressed', b.dataset.setMode===m ? 'true' : 'false'));
    document.querySelectorAll('.mode-btn').forEach(b=>{ const d = m==='dark'; b.setAttribute('aria-label', d?'Switch to light theme':'Switch to dark theme'); b.title = d?'Light theme':'Dark theme'; const l=b.querySelector('.mode-lbl'); if(l) l.textContent = d?'Light':'Dark'; });
    if(save){ try{ localStorage.setItem('fc_mode', m); }catch(e){} }
  }
  window.setTheme = m => { apply(m==='dark' ? 'dark' : 'light', true); if(window.FCSound) window.FCSound.toggle(); };
  window.toggleTheme = () => window.setTheme(current()==='dark' ? 'light' : 'dark');
  document.querySelectorAll('[data-set-mode]').forEach(b=> b.addEventListener('click', ()=> window.setTheme(b.dataset.setMode)));
  apply(current(), false);
})();
