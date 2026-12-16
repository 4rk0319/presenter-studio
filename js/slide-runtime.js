(function() {
  const slides = Array.from(document.querySelectorAll('.slide'));
  const total = slides.length;
  if (total === 0) return;

  let current = 0;
  let timers = [];
  let stepMode = true;
  let stepGroups = [];
  let stepIndex = 0;
  let timerSec = 0;
  let timerId = null;

  const shell = document.getElementById('viewport-shell');
  const railFill = document.getElementById('rail-fill');
  const counterEl = document.getElementById('slide-counter');
  const stepBadge = document.getElementById('step-badge');
  const dotsWrap = document.getElementById('dots');
  const btnPrev = document.getElementById('btn-prev');
  const btnNext = document.getElementById('btn-next');
  const btnMode = document.getElementById('btn-mode');
  const btnReplay = document.getElementById('btn-replay');
  const btnComplete = document.getElementById('btn-complete');
  const btnCapture = document.getElementById('btn-capture');
  const btnPdf = document.getElementById('btn-pdf');
  const timerEl = document.getElementById('timer-readout');

  const isEmbedded = window.parent && window.parent !== window;

  const dots = [];
  if (dotsWrap) {
    slides.forEach((_, idx) => {
      const d = document.createElement('button');
      d.className = 'dot' + (idx === 0 ? ' active' : '');
      d.type = 'button';
      d.setAttribute('aria-label', 'スライド ' + (idx + 1));
      d.addEventListener('click', () => goTo(idx));
      dotsWrap.appendChild(d);
      dots.push(d);
    });
  }

  function fitStage() {
    if (!shell) return;
    if (isEmbedded || document.body.classList.contains('capture-mode')) {
      const padX = isEmbedded ? 0 : 24;
      const padY = isEmbedded ? 0 : 24;
      const availW = Math.max(240, window.innerWidth - padX);
      const availH = Math.max(135, window.innerHeight - padY);
      const scale = isEmbedded
        ? Math.min(availW / 1280, availH / 720)
        : Math.min(availW / 1280, availH / 720, 1.35);
      shell.style.top = '50%';
      shell.style.left = '50%';
      shell.style.transform = `translate(-50%, -50%) scale(${scale})`;
      return;
    }
    const availW = Math.max(320, window.innerWidth - 24);
    const availH = Math.max(200, window.innerHeight - 74);
    const scale = Math.min(availW / 1280, availH / 720, 1.35);
    shell.style.top = 'calc(50% - 26px)';
    shell.style.left = '50%';
    shell.style.transform = `translate(-50%, -50%) scale(${scale})`;
  }

  function clearTimers() {
    timers.forEach(id => clearTimeout(id));
    timers = [];
  }

  function animateCount(el, target) {
    const fromVal = el.hasAttribute('data-from') ? parseInt(el.getAttribute('data-from'), 10) : 0;
    if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      el.textContent = target.toLocaleString('ja-JP');
      return;
    }
    const paceHost = el.closest('.pace-fast, .pace-steady, .pace-slow');
    const duration = paceHost && paceHost.classList.contains('pace-fast')
      ? 380
      : (paceHost && paceHost.classList.contains('pace-slow') ? 920 : 640);
    const start = performance.now();
    function step(now) {
      const p = Math.min(1, (now - start) / duration);
      const eased = 1 - Math.pow(1 - p, 3);
      const val = Math.round(fromVal + (target - fromVal) * eased);
      el.textContent = val.toLocaleString('ja-JP');
      if (p < 1) requestAnimationFrame(step);
    }
    requestAnimationFrame(step);
  }

  function revealGroup(els) {
    els.forEach(el => {
      el.classList.add('shown');
      el.querySelectorAll('[data-count]').forEach(c => animateCount(c, parseInt(c.getAttribute('data-count'), 10)));
    });
  }

  function hideGroup(els) {
    els.forEach(el => {
      el.classList.remove('shown');
      el.querySelectorAll('[data-count]').forEach(c => {
        c.textContent = c.hasAttribute('data-from') ? c.getAttribute('data-from') : '0';
      });
    });
  }

  function buildGroups(slide) {
    const map = new Map();
    const targets = Array.from(slide.querySelectorAll('.anim, .fade-in, .seg, .bar-fill, .draw, .strike'));
    targets.forEach(el => {
      const delay = parseInt(el.getAttribute('data-delay') || '0', 10);
      if (!map.has(delay)) map.set(delay, []);
      map.get(delay).push(el);
    });
    return Array.from(map.entries()).sort((a, b) => a[0] - b[0]);
  }

  function updateNavUI() {
    if (counterEl) {
      counterEl.textContent = String(current + 1).padStart(2, '0') + ' / ' + String(total).padStart(2, '0');
    }
    if (stepBadge) {
      if (stepMode) {
        stepBadge.style.display = 'inline-block';
        stepBadge.textContent = `Step ${stepIndex}/${stepGroups.length}`;
      } else {
        stepBadge.style.display = 'none';
      }
    }
    if (btnPrev) btnPrev.disabled = current === 0 && (!stepMode || stepIndex <= 1);
    if (btnNext) btnNext.disabled = current === total - 1 && (!stepMode || stepIndex >= stepGroups.length);
  }

  function resetSlide(slide) {
    slide.querySelectorAll('.anim, .fade-in, .seg, .bar-fill, .draw, .strike').forEach(el => el.classList.remove('shown'));
    slide.querySelectorAll('[data-count]').forEach(el => {
      el.textContent = el.hasAttribute('data-from') ? el.getAttribute('data-from') : '0';
    });
  }

  function playSlide(slide) {
    clearTimers();
    resetSlide(slide);
    void slide.offsetWidth;
    stepGroups = buildGroups(slide);

    if (stepMode) {
      stepIndex = 0;
      if (stepGroups.length > 0) {
        revealGroup(stepGroups[0][1]);
        stepIndex = 1;
      }
      updateNavUI();
    } else {
      stepIndex = stepGroups.length;
      stepGroups.forEach(([delay, els]) => {
        timers.push(setTimeout(() => revealGroup(els), delay));
      });
      updateNavUI();
    }
  }

  function completeSlide(slide) {
    clearTimers();
    slide.querySelectorAll('.anim, .fade-in, .seg, .bar-fill, .draw, .strike').forEach(el => el.classList.add('shown'));
    slide.querySelectorAll('[data-count]').forEach(el => {
      el.textContent = parseInt(el.getAttribute('data-count'), 10).toLocaleString('ja-JP');
    });
    stepGroups = buildGroups(slide);
    stepIndex = stepGroups.length;
    updateNavUI();
  }

  function advance() {
    if (stepMode && stepIndex < stepGroups.length) {
      revealGroup(stepGroups[stepIndex][1]);
      stepIndex++;
      updateNavUI();
      return;
    }
    if (current < total - 1) goTo(current + 1);
  }

  function stepBack() {
    if (stepMode && stepIndex > 1) {
      stepIndex--;
      hideGroup(stepGroups[stepIndex][1]);
      updateNavUI();
      return;
    }
    if (current > 0) goTo(current - 1);
  }

  function goTo(index) {
    const nextIdx = Math.max(0, Math.min(total - 1, index));
    slides[current].classList.remove('active');
    if (dots[current]) dots[current].classList.remove('active');
    current = nextIdx;
    slides[current].classList.add('active');
    if (dots[current]) dots[current].classList.add('active');
    if (railFill) railFill.style.width = (((current + 1) / total) * 100) + '%';
    playSlide(slides[current]);
  }

  function syncToBeat(slideIdx, beatIdx, beatTotal) {
    const targetSlide = Math.max(0, Math.min(total - 1, slideIdx));
    if (current !== targetSlide) {
      slides[current].classList.remove('active');
      if (dots[current]) dots[current].classList.remove('active');
      current = targetSlide;
      slides[current].classList.add('active');
      if (dots[current]) dots[current].classList.add('active');
      clearTimers();
      resetSlide(slides[current]);
      void slides[current].offsetWidth;
      stepGroups = buildGroups(slides[current]);
    } else if (!stepGroups || stepGroups.length === 0) {
      stepGroups = buildGroups(slides[current]);
    }
    if (railFill) {
      railFill.style.width = (((current + 1) / total) * 100) + '%';
    }
    const gLen = stepGroups.length;
    if (gLen === 0) return;
    let targetGroupCount;
    if (beatTotal <= 1 || beatIdx >= beatTotal - 1) {
      targetGroupCount = gLen;
    } else {
      targetGroupCount = Math.max(1, Math.min(gLen, beatIdx + 1));
    }
    for (let i = 0; i < gLen; i++) {
      if (i < targetGroupCount) {
        if (!stepGroups[i][1].every(el => el.classList.contains('shown'))) {
          revealGroup(stepGroups[i][1]);
        }
      } else {
        hideGroup(stepGroups[i][1]);
      }
    }
    stepIndex = targetGroupCount;
    fitStage();
  }

  function toggleTimer() {
    if (!timerEl) return;
    const targetSec = parseInt(timerEl.getAttribute('data-target-sec') || '300', 10);
    const fmt = (sec) => String(Math.floor(sec / 60)).padStart(2, '0') + ':' + String(sec % 60).padStart(2, '0');
    if (timerId) {
      clearInterval(timerId);
      timerId = null;
    } else {
      timerId = setInterval(() => {
        timerSec++;
        timerEl.textContent = `${fmt(timerSec)} / ${fmt(targetSec)}`;
        timerEl.classList.toggle('over', timerSec > targetSec);
      }, 1000);
    }
  }

  if (timerEl) timerEl.addEventListener('click', toggleTimer);
  if (btnPrev) btnPrev.addEventListener('click', stepBack);
  if (btnNext) btnNext.addEventListener('click', advance);
  if (btnMode) {
    btnMode.addEventListener('click', () => {
      stepMode = !stepMode;
      btnMode.textContent = stepMode ? 'ステップ' : '自動';
      btnMode.classList.toggle('active', stepMode);
      playSlide(slides[current]);
    });
  }
  if (btnReplay) btnReplay.addEventListener('click', () => playSlide(slides[current]));
  if (btnComplete) btnComplete.addEventListener('click', () => completeSlide(slides[current]));
  if (btnCapture) {
    btnCapture.addEventListener('click', () => {
      document.body.classList.toggle('capture-mode');
      completeSlide(slides[current]);
      fitStage();
    });
  }
  if (btnPdf) {
    btnPdf.addEventListener('click', () => {
      slides.forEach(s => completeSlide(s));
      window.print();
    });
  }

  if (isEmbedded) {
    document.body.classList.add('capture-mode');
  } else {
    window.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowRight' || e.key === ' ' || e.key === 'PageDown') { e.preventDefault(); advance(); }
      else if (e.key === 'ArrowLeft' || e.key === 'PageUp') { e.preventDefault(); stepBack(); }
      else if (e.key === 'm' || e.key === 'M') { if (btnMode) btnMode.click(); }
      else if (e.key === 't' || e.key === 'T') { toggleTimer(); }
      else if (e.key === 'r' || e.key === 'R') { playSlide(slides[current]); }
      else if (e.key === 'e' || e.key === 'E') { completeSlide(slides[current]); }
      else if (e.key === 'c' || e.key === 'C' || e.key === 'Escape') {
        if (e.key === 'Escape' && !document.body.classList.contains('capture-mode')) return;
        document.body.classList.toggle('capture-mode');
        completeSlide(slides[current]);
        fitStage();
      } else if (e.key === 'p' || e.key === 'P') {
        e.preventDefault();
        slides.forEach(s => completeSlide(s));
        window.print();
      }
    });
  }

  window.addEventListener('message', (e) => {
    const d = e.data;
    if (!d || typeof d !== 'object') return;
    if (d.type === 'sync') {
      syncToBeat(d.slideIdx || 0, d.beatIdx || 0, d.beatTotal || 1);
    } else if (d.type === 'complete') {
      completeSlide(slides[current]);
    } else if (d.type === 'replay') {
      clearTimers();
      resetSlide(slides[current]);
      void slides[current].offsetWidth;
      stepGroups = buildGroups(slides[current]);
      syncToBeat(current, 0, d.beatTotal || 1);
    }
  });

  if (typeof ResizeObserver !== 'undefined') new ResizeObserver(fitStage).observe(document.body);
  window.addEventListener('resize', fitStage);
  fitStage();
  goTo(0);

  if (isEmbedded) {
    window.parent.postMessage({ type: 'deck-ready' }, '*');
  }
})();
