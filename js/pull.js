'use strict';
// Pull down from the top of the page to reload. The browser's own pull-to-refresh does not
// start on the board (it needs every touch for dragging cards) and does not exist at all
// when the page is opened from the home screen, so the page does it itself.
// Pulls that start on the board, in a dialog or menu, or in a text box are left alone.
(() => {
  const NEED = 70;   // how far (in screen pixels, after damping) counts as a pull
  const el = document.createElement('div');
  el.id = 'ptr';
  el.setAttribute('aria-hidden', 'true');
  el.innerHTML = '<span class="ptr-icon">↻</span><span class="ptr-text"></span>';
  document.body.append(el);
  const text = el.querySelector('.ptr-text');
  const icon = el.querySelector('.ptr-icon');
  let start = null;   // { x, y } while a pull may be happening
  let dist = 0;
  let pulling = false;

  // Pulls on the board's empty parts count; on a zone or card they move cards instead.
  const ignored = t => t.closest('#board .zone, #board .card, .overlay, #menu, input, textarea, select, #historyList, #replayBar, #watchBar, #slCanvasWrap');

  function show(d) {
    dist = d;
    const shown = Math.min(d, NEED * 1.4);
    el.style.transform = `translate(-50%, ${shown - 50}px)`;
    el.style.opacity = Math.min(1, d / NEED);
    icon.style.transform = `rotate(${d * 3}deg)`;
    const ready = d >= NEED;
    el.classList.toggle('ready', ready);
    text.textContent = ready ? '離すと更新' : '引っぱって更新';
  }

  function hide() {
    el.style.transform = 'translate(-50%, -60px)';
    el.style.opacity = 0;
    dist = 0;
  }
  hide();

  // What would be lost by reloading now, if anything.
  function warning() {
    if (rec) return '記録中の操作は、更新すると消えます。';
    if (typeof Watch !== 'undefined' && Watch.hosting()) return '更新すると、あなたのルームは閉じられ、対戦相手と観戦者の接続が切れます。';
    return '';
  }

  function reload() {
    const w = warning();
    if (w && !confirm(w + '更新しますか？')) { hide(); return; }
    // Save a name or memo that is still being typed.
    if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
    el.classList.add('spinning');
    text.textContent = '更新しています…';
    setTimeout(() => location.reload(), 150);
  }

  // The 更新 button in the toolbar does the same as a pull.
  document.getElementById('btnReload').addEventListener('click', () => {
    show(NEED);
    reload();
  });

  document.addEventListener('touchstart', e => {
    start = null;
    pulling = false;
    if (e.touches.length !== 1 || window.scrollY > 0 || ignored(e.target)) return;
    start = { x: e.touches[0].clientX, y: e.touches[0].clientY };
  }, { passive: true });

  document.addEventListener('touchmove', e => {
    if (!start) return;
    const dx = e.touches[0].clientX - start.x, dy = e.touches[0].clientY - start.y;
    if (!pulling) {
      if (Math.abs(dx) > Math.abs(dy) || dy < 8) {   // sideways (toolbar scroll) or upward
        if (Math.abs(dx) > 8 || dy < -8) start = null;
        return;
      }
      if (window.scrollY > 0) { start = null; return; }
      pulling = true;
    }
    if (e.cancelable) e.preventDefault();   // keep the page still while pulling
    show(Math.max(0, dy * 0.5));
  }, { passive: false });

  const end = () => {
    if (pulling && dist >= NEED) reload();
    else if (pulling) hide();
    start = null;
    pulling = false;
  };
  document.addEventListener('touchend', end);
  document.addEventListener('touchcancel', () => { start = null; pulling = false; hide(); });
})();
