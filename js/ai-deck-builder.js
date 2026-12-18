/**
 * ai-deck-builder.js
 * Prompt generator, resilient AI JSON parser, declarative CUD + semantic-motion
 * HTML deck renderer, revision prompt builder, and optional BYOK Gemini client.
 */
(function(global) {
  const VALID_LAYOUTS = new Set(["ma", "split", "cards", "steps", "summary"]);
  const VALID_PACES = new Set(["fast", "steady", "slow"]);
  const VALID_TONES = new Set(["blue", "red", "yellow", "black"]);

  const SHARED_SLIDE_RUNTIME_SNIPPET = `
(function() {
  const slides = Array.from(document.querySelectorAll('.slide'));
  const total = slides.length;
  if (total === 0) return;
  let current = 0, timers = [], stepMode = true, stepGroups = [], stepIndex = 0;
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
      const availW = Math.max(240, window.innerWidth);
      const availH = Math.max(135, window.innerHeight);
      const scale = Math.min(availW / 1280, availH / 720);
      shell.style.top = '50%';
      shell.style.left = '50%';
      shell.style.transform = 'translate(-50%, -50%) scale(' + scale + ')';
      return;
    }
    const availW = Math.max(320, window.innerWidth - 24);
    const availH = Math.max(200, window.innerHeight - 74);
    const scale = Math.min(availW / 1280, availH / 720, 1.35);
    shell.style.top = 'calc(50% - 26px)';
    shell.style.left = '50%';
    shell.style.transform = 'translate(-50%, -50%) scale(' + scale + ')';
  }
  function clearTimers() { timers.forEach(id => clearTimeout(id)); timers = []; }
  function revealGroup(els) { els.forEach(el => el.classList.add('shown')); }
  function hideGroup(els) { els.forEach(el => el.classList.remove('shown')); }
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
    if (counterEl) counterEl.textContent = String(current + 1).padStart(2, '0') + ' / ' + String(total).padStart(2, '0');
    if (stepBadge) {
      stepBadge.style.display = stepMode ? 'inline-block' : 'none';
      if (stepMode) stepBadge.textContent = 'Step ' + stepIndex + '/' + stepGroups.length;
    }
    if (btnPrev) btnPrev.disabled = current === 0 && (!stepMode || stepIndex <= 1);
    if (btnNext) btnNext.disabled = current === total - 1 && (!stepMode || stepIndex >= stepGroups.length);
  }
  function resetSlide(slide) {
    slide.querySelectorAll('.anim, .fade-in, .seg, .bar-fill, .draw, .strike').forEach(el => el.classList.remove('shown'));
  }
  function playSlide(slide) {
    clearTimers();
    resetSlide(slide);
    void slide.offsetWidth;
    stepGroups = buildGroups(slide);
    if (stepMode) {
      stepIndex = 0;
      if (stepGroups.length > 0) { revealGroup(stepGroups[0][1]); stepIndex = 1; }
    } else {
      stepIndex = stepGroups.length;
      stepGroups.forEach(([delay, els]) => timers.push(setTimeout(() => revealGroup(els), delay)));
    }
    updateNavUI();
  }
  function completeSlide(slide) {
    clearTimers();
    slide.querySelectorAll('.anim, .fade-in, .seg, .bar-fill, .draw, .strike').forEach(el => el.classList.add('shown'));
    stepGroups = buildGroups(slide);
    stepIndex = stepGroups.length;
    updateNavUI();
  }
  function advance() {
    if (stepMode && stepIndex < stepGroups.length) { revealGroup(stepGroups[stepIndex][1]); stepIndex++; updateNavUI(); return; }
    if (current < total - 1) goTo(current + 1);
  }
  function stepBack() {
    if (stepMode && stepIndex > 1) { stepIndex--; hideGroup(stepGroups[stepIndex][1]); updateNavUI(); return; }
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
    if (railFill) railFill.style.width = (((current + 1) / total) * 100) + '%';
    const gLen = stepGroups.length;
    if (gLen === 0) return;
    const targetGroupCount = (beatTotal <= 1 || beatIdx >= beatTotal - 1) ? gLen : Math.max(1, Math.min(gLen, beatIdx + 1));
    for (let i = 0; i < gLen; i++) {
      if (i < targetGroupCount) {
        if (!stepGroups[i][1].every(el => el.classList.contains('shown'))) revealGroup(stepGroups[i][1]);
      } else {
        hideGroup(stepGroups[i][1]);
      }
    }
    stepIndex = targetGroupCount;
    fitStage();
  }
  if (btnPrev) btnPrev.addEventListener('click', stepBack);
  if (btnNext) btnNext.addEventListener('click', advance);
  if (btnMode) btnMode.addEventListener('click', () => {
    stepMode = !stepMode; btnMode.textContent = stepMode ? 'ステップ' : '自動';
    btnMode.classList.toggle('active', stepMode); playSlide(slides[current]);
  });
  if (btnReplay) btnReplay.addEventListener('click', () => playSlide(slides[current]));
  if (btnComplete) btnComplete.addEventListener('click', () => completeSlide(slides[current]));
  if (isEmbedded) {
    document.body.classList.add('capture-mode');
  } else {
    window.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowRight' || e.key === ' ' || e.key === 'PageDown') { e.preventDefault(); advance(); }
      else if (e.key === 'ArrowLeft' || e.key === 'PageUp') { e.preventDefault(); stepBack(); }
      else if (e.key === 'r' || e.key === 'R') { playSlide(slides[current]); }
      else if (e.key === 'e' || e.key === 'E') { completeSlide(slides[current]); }
    });
  }
  window.addEventListener('message', (e) => {
    const d = e.data;
    if (!d || typeof d !== 'object') return;
    if (d.type === 'sync') syncToBeat(d.slideIdx || 0, d.beatIdx || 0, d.beatTotal || 1);
    else if (d.type === 'complete') completeSlide(slides[current]);
    else if (d.type === 'replay') {
      clearTimers(); resetSlide(slides[current]); void slides[current].offsetWidth;
      stepGroups = buildGroups(slides[current]); syncToBeat(current, 0, d.beatTotal || 1);
    }
  });
  if (typeof ResizeObserver !== 'undefined') new ResizeObserver(fitStage).observe(document.body);
  window.addEventListener('resize', fitStage);
  fitStage();
  goTo(0);
  if (isEmbedded) window.parent.postMessage({ type: 'deck-ready' }, '*');
})();
`;

  const INLINE_MOTION_CSS = `
  :root {
    --white: #FFFFFF; --black: #1F1F1F; --blue: #2E66B8; --red: #C94A4A; --yellow: #E8C547;
    --stage-w: 1280px; --stage-h: 720px;
    --ease-fast: cubic-bezier(0.23, 1, 0.32, 1);
    --ease-steady: cubic-bezier(0.22, 1, 0.36, 1);
    --ease-slow: cubic-bezier(0.16, 1, 0.3, 1);
    --dur-fast: 220ms; --dur-steady: 440ms; --dur-slow: 880ms; --dur-ma: 1050ms;
  }
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body {
    width: 100%; height: 100%; overflow: hidden; background: #111111; color: var(--black);
    font-family: "Hiragino Kaku Gothic ProN", "Hiragino Sans", "Yu Gothic", "Meiryo", sans-serif;
    -webkit-font-smoothing: antialiased;
  }
  #app { position: relative; width: 100vw; height: 100vh; overflow: hidden; }
  #viewport-shell {
    position: absolute; top: calc(50% - 26px); left: 50%;
    width: var(--stage-w); height: var(--stage-h);
    transform-origin: center center; background: var(--white); overflow: hidden;
  }
  #rail { position: absolute; top: 0; left: 0; width: 100%; height: 6px; background: #EEEEEE; z-index: 40; }
  #rail-fill { height: 100%; width: 10%; background: var(--blue); transition: width 360ms var(--ease-fast); }
  .slide {
    position: absolute; inset: 0; width: 1280px; height: 720px;
    padding: 42px 60px 30px 60px; background: var(--white);
    display: none; flex-direction: column; justify-content: space-between;
  }
  .slide.active { display: flex; }
  .slide.slide-ma {
    background: #1F1F1F; color: #FFFFFF;
    justify-content: center; align-items: center; text-align: center; padding: 64px 96px;
  }
  .slide-ma .ma-num {
    position: absolute; top: 36px; right: 60px; font-size: 16px; font-weight: 700; color: rgba(255,255,255,0.42);
  }
  .slide-ma .ma-wrap { max-width: 1000px; display: flex; flex-direction: column; align-items: center; gap: 22px; }
  .slide-ma .ma-kicker { font-size: 17px; font-weight: 700; letter-spacing: 0.14em; color: var(--yellow); }
  .slide-ma .ma-main { font-size: 50px; font-weight: 900; line-height: 1.38; color: #FFFFFF; }
  .slide-ma .ma-sub { font-size: 21px; font-weight: 500; line-height: 1.6; color: rgba(255,255,255,0.75); }
  .slide-ma .ma-bar { width: 72px; height: 4px; border-radius: 2px; background: var(--blue); }
  .head {
    display: flex; align-items: flex-end; justify-content: space-between;
    padding-bottom: 12px; border-bottom: 3px solid var(--black); flex-shrink: 0;
  }
  .tag {
    display: inline-block; font-size: 12.5px; font-weight: 900; letter-spacing: 0.08em;
    color: var(--white); background: var(--black); padding: 3px 9px; margin-bottom: 6px;
  }
  .tag.blue { background: var(--blue); }
  .tag.red { background: var(--red); }
  .tag.yellow { background: var(--yellow); color: var(--black); }
  .title { font-size: 30px; font-weight: 900; line-height: 1.2; color: var(--black); }
  .num { font-size: 18px; font-weight: 900; color: var(--black); margin-left: 20px; flex-shrink: 0; }
  .body { flex: 1; display: flex; flex-direction: column; justify-content: center; gap: 16px; padding: 14px 0 8px 0; min-height: 0; }
  .g2 { display: grid; grid-template-columns: 1fr 1fr; gap: 28px; align-items: stretch; }
  .g3 { display: grid; grid-template-columns: repeat(3, 1fr); gap: 22px; align-items: stretch; }
  .g1 { display: grid; grid-template-columns: 1fr; gap: 16px; }
  .card {
    border: 2.5px solid var(--black); background: var(--white);
    padding: 18px 20px; display: flex; flex-direction: column; gap: 8px;
  }
  .card.blue { border-color: var(--blue); }
  .card.red { border-color: var(--red); }
  .card.yellow { background: var(--yellow); border-color: var(--black); }
  .card.black { background: var(--black); border-color: var(--black); color: var(--white); }
  .k-label { font-size: 13px; font-weight: 900; letter-spacing: 0.06em; }
  .card.blue .k-label { color: var(--blue); }
  .card.red .k-label { color: var(--red); }
  .card.black .k-label { color: var(--yellow); }
  .h3 { font-size: 20px; font-weight: 900; line-height: 1.35; }
  .p { font-size: 15.5px; font-weight: 500; line-height: 1.65; color: #1F1F1F; white-space: pre-wrap; }
  .card.black .p { color: #FFFFFF; }
  .lead-box {
    border-left: 8px solid var(--blue); padding: 8px 0 8px 18px;
    font-size: 24px; font-weight: 900; line-height: 1.42; color: var(--black);
  }
  .step-row {
    display: flex; align-items: flex-start; gap: 16px;
    border: 2.5px solid var(--black); padding: 14px 18px; background: var(--white);
  }
  .step-row.blue { border-color: var(--blue); }
  .step-row.red { border-color: var(--red); }
  .step-row.yellow { background: var(--yellow); }
  .step-row.black { background: var(--black); color: var(--white); }
  .step-idx {
    min-width: 34px; height: 34px; border-radius: 6px; background: var(--blue); color: #FFFFFF;
    display: inline-flex; align-items: center; justify-content: center; font-size: 16px; font-weight: 900; flex-shrink: 0;
  }
  .step-row.red .step-idx { background: var(--red); }
  .step-row.yellow .step-idx { background: var(--black); }
  .step-row.black .step-idx { background: var(--yellow); color: var(--black); }
  .foot {
    padding: 12px 20px; background: #F4F7FC; border-left: 6px solid var(--blue);
    border-radius: 6px; display: flex; align-items: center; min-height: 54px; flex-shrink: 0;
  }
  .foot-msg { font-size: 21px; font-weight: 900; color: var(--black); }

  .anim {
    opacity: 0; transform: translateY(16px);
    transition: opacity var(--anim-dur, var(--dur-steady)) var(--anim-ease, var(--ease-steady)),
                transform var(--anim-dur, var(--dur-steady)) var(--anim-ease, var(--ease-steady));
  }
  .anim.from-l { transform: translateX(-22px); }
  .anim.from-r { transform: translateX(22px); }
  .anim.pop { transform: scale(0.92); }
  .anim.pace-fast { --anim-dur: var(--dur-fast); --anim-ease: var(--ease-fast); transform: translateY(10px); }
  .anim.pace-fast.from-l { transform: translateX(-14px); }
  .anim.pace-fast.from-r { transform: translateX(14px); }
  .anim.pace-slow { --anim-dur: var(--dur-slow); --anim-ease: var(--ease-slow); transform: translateY(20px); }
  .slide-ma .ma-wrap.pace-slow { --anim-dur: var(--dur-ma); }
  .anim.shown { opacity: 1; transform: translate(0, 0) scale(1); }

  #controls {
    position: fixed; left: 50%; bottom: 10px; transform: translateX(-50%);
    height: 38px; background: #000000; border: 1px solid #444444; border-radius: 6px;
    padding: 0 12px; display: flex; align-items: center; gap: 7px; z-index: 100; color: #FFFFFF; font-size: 12px;
  }
  body.capture-mode #controls { display: none; }
  .ctrl-btn {
    background: #222222; color: #FFFFFF; border: 1px solid #555555; border-radius: 4px;
    padding: 4px 9px; font-size: 11.5px; font-weight: 700; cursor: pointer; font-family: inherit;
  }
  .ctrl-btn.active { background: var(--blue); border-color: var(--blue); }
  #dots { display: flex; align-items: center; gap: 5px; }
  .dot { width: 8px; height: 8px; border-radius: 50%; background: #555555; border: none; cursor: pointer; }
  .dot.active { background: var(--yellow); }

  @media (prefers-reduced-motion: reduce) {
    .anim { transform: none !important; transition-duration: 150ms !important; }
  }
  @media print {
    html, body, #app, #viewport-shell { width: 1280px !important; height: auto !important; overflow: visible !important; position: static !important; transform: none !important; background: #FFFFFF !important; }
    #rail, #controls { display: none !important; }
    .slide { position: relative !important; display: flex !important; page-break-after: always; }
    .anim { opacity: 1 !important; transform: none !important; transition: none !important; }
  }
`;

  function escapeHtml(str) {
    return String(str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function sanitizeId(raw) {
    return String(raw || "ai_presentation").replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 48) || "ai_presentation";
  }

  function buildAiPrompt({ title, targetDurationSec, audience, slideCount, notes }) {
    const mins = Math.round((targetDurationSec || 300) / 60 * 10) / 10;
    return `あなたは優秀なプレゼンテーション構成作家です。以下の入力情報をもとに、発表用スライドデータと話し言葉のトークスクリプト、想定Q&Aを【厳密なJSONのみ】で出力してください。Markdownの装飾や解説文は不要です。

# 入力情報
- 発表タイトル: ${title || "未定"}
- 目標時間: ${targetDurationSec || 300}秒（約${mins}分）
- 聞き手・目的: ${audience || "一般の聴衆"}
- スライド枚数目安: ${slideCount || 8}枚前後
- 伝えたい内容・メモ:
${notes || ""}

# 設計ルール（厳守）
1. スライド画面は「1スライド1メッセージ」で簡潔に保ち、詳しい説明は beats[].text（話す台本）へ分離すること。
2. 各要素とステップに意味のある表示速度（pace）を必ず設定すること：
   - "fast": 前提事実・定義・テンポよく見せる比較項目
   - "steady": 構造の説明・手順・根拠の積み上げ
   - "slow": 【間】の問いかけ・最大の転換点・内省・下部の結論メッセージ
3. 冒頭または転換点に、黒背景で問いや転機を置く "ma" レイアウトのスライドを1〜2枚入れると効果的。
4. 各スライドの startSec〜endSec は 0 から始まり、最終スライドの endSec が ${targetDurationSec || 300} に一致するように配分すること。
5. 色（tone）は "blue"（主軸・解決）, "red"（課題・警告）, "yellow"（気づき・強調）, "black"（転換・締め）から意味に合わせて選ぶこと。

# 出力JSONスキーマ（このままのキー名で出力）
{
  "title": "発表タイトル",
  "targetDurationSec": ${targetDurationSec || 300},
  "slides": [
    {
      "id": 1,
      "layout": "ma | split | cards | steps | summary",
      "block": "セクション名（例：導入・本論・まとめ）",
      "tag": "上部小見出しラベル",
      "title": "スライドの見出し文（言い切り・問いかけ）",
      "summaryLine": "maやsplitで強調する1行メッセージ（任意）",
      "elements": [
        {
          "heading": "カードや項目の見出し（15字以内）",
          "body": "カード内の要点（40〜70字程度）",
          "tone": "blue | red | yellow | black",
          "pace": "fast | steady | slow"
        }
      ],
      "conclusionBar": "スライド下部に定着させる結論1行（maレイアウト時は空文字可）",
      "startSec": 0,
      "endSec": 30,
      "beats": [
        {
          "label": "ステップ見出し",
          "cue": "画面に出る内容や動作の合図",
          "pause": "間 1.0秒（必要な箇所のみ）",
          "pace": "fast | steady | slow",
          "text": "実際に声に出して読む自然な話し言葉の台本",
          "tone": { "type": "deep | bright", "text": "話し方・声のトーン指示（任意）" }
        }
      ]
    }
  ],
  "qaItems": [
    {
      "q": "想定される質問",
      "tags": ["キーワード1", "キーワード2"],
      "accept": "1. 受け止める（共感・肯定の一言）",
      "fact": "2. 具体で返す（事実・根拠）",
      "think": "3. 考えを足す（自分の解釈・今後）"
    }
  ]
}`;
  }

  function buildAiRevisionPrompt({ title, slides, reflections }) {
    const unresolved = (reflections || []).filter(r => !r.resolved);
    const compactSlides = (slides || []).map(sl => ({
      id: sl.id,
      block: sl.block,
      title: sl.title,
      startSec: sl.startSec,
      endSec: sl.endSec,
      beats: sl.beats.map((b, idx) => ({ step: idx + 1, label: b.label, text: b.text }))
    }));
    const memoLines = unresolved.length > 0
      ? unresolved.map(r => `- SLIDE ${String(r.slideId).padStart(2, "0")} Step ${r.beatIdx + 1} [${r.cat}]: ${r.text}`).join("\n")
      : "- （全体をより分かりやすく洗練してください）";

    return `以下のプレゼンテーション構成と練習時の修正メモをもとに、構成・台本・表示速度（pace: fast/steady/slow）を改善した最新のJSONを出力してください。出力は【厳密なJSONのみ】とし、buildAiPrompt と同じスキーマに従ってください。

# 対象プレゼン
${title}

# 練習で出た修正メモ（未解決）
${memoLines}

# 現在の構成・台本
${JSON.stringify({ slides: compactSlides }, null, 2)}`;
  }

  function repairJsonTrailingCommas(str) {
    let out = "";
    let inString = false;
    let escaped = false;
    for (let i = 0; i < str.length; i++) {
      const ch = str[i];
      if (inString) {
        out += ch;
        if (escaped) escaped = false;
        else if (ch === "\\") escaped = true;
        else if (ch === "\"") inString = false;
        continue;
      }
      if (ch === "\"") {
        inString = true;
        out += ch;
        continue;
      }
      if (ch === ",") {
        let j = i + 1;
        while (j < str.length && /\s/.test(str[j])) j++;
        if (j < str.length && (str[j] === "}" || str[j] === "]")) {
          continue; // drop trailing comma safely outside strings
        }
      }
      out += ch;
    }
    return out;
  }

  function extractJsonString(rawText) {
    const text = String(rawText || "").replace(/^\uFEFF/, "").replace(/[\u200B-\u200D]/g, "").trim();
    if (!text) throw new Error("AIの出力テキストが空です。");
    const fenceMatches = Array.from(text.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi));
    let candidate = text;
    if (fenceMatches.length > 0) {
      const jsonBlock = fenceMatches.find(m => m[1] && m[1].includes("{"));
      candidate = (jsonBlock ? jsonBlock[1] : fenceMatches[0][1]).trim();
    }
    const firstBrace = candidate.indexOf("{");
    const lastBrace = candidate.lastIndexOf("}");
    if (firstBrace === -1 || lastBrace <= firstBrace) {
      throw new Error("JSONの `{ ... }` 形式が見つかりませんでした。AIの出力全体をコピーして貼り付けてください。");
    }
    return repairJsonTrailingCommas(candidate.slice(firstBrace, lastBrace + 1));
  }

  function normalizeAiData(rawObj) {
    if (!rawObj || typeof rawObj !== "object" || !Array.isArray(rawObj.slides) || rawObj.slides.length === 0) {
      throw new Error("slides 配列を含む有効なAI出力JSONではありません。");
    }
    const totalDur = Math.max(30, Math.min(7200, Math.round(Number(rawObj.targetDurationSec) || 300)));
    const slideCount = rawObj.slides.length;
    const evenSlice = Math.max(10, Math.round(totalDur / slideCount));

    let cursor = 0;
    const slides = rawObj.slides.map((sl, idx) => {
      const layout = VALID_LAYOUTS.has(sl.layout) ? sl.layout : "cards";
      const isMa = layout === "ma" || Boolean(sl.isMa);
      const rawStart = Number.isFinite(Number(sl.startSec)) ? Number(sl.startSec) : cursor;
      let startSec = idx === 0 ? 0 : Math.max(0, Math.round(rawStart));
      let endSec = Number.isFinite(Number(sl.endSec)) ? Math.round(Number(sl.endSec)) : (startSec + evenSlice);
      if (endSec <= startSec) endSec = startSec + 15;
      if (idx === slideCount - 1) endSec = Math.max(startSec + 5, totalDur);
      cursor = endSec;

      const elements = Array.isArray(sl.elements) ? sl.elements.slice(0, 4).map(el => ({
        heading: String(el.heading || ""),
        body: String(el.body || ""),
        tone: VALID_TONES.has(el.tone) ? el.tone : "blue",
        pace: VALID_PACES.has(el.pace) ? el.pace : "steady"
      })) : [];

      const beats = Array.isArray(sl.beats) && sl.beats.length > 0
        ? sl.beats.map((b, bIdx) => ({
            label: String(b.label || ("Step " + (bIdx + 1))),
            cue: String(b.cue || ""),
            pause: b.pause ? String(b.pause) : "",
            pace: VALID_PACES.has(b.pace) ? b.pace : "steady",
            text: String(b.text || ""),
            tone: (b.tone && b.tone.text) ? { type: b.tone.type === "deep" ? "deep" : "bright", text: String(b.tone.text) } : null
          }))
        : [{
            label: "ポイント",
            cue: "スライド表示",
            pause: isMa ? "間 1.5秒" : "",
            pace: isMa ? "slow" : "steady",
            text: String(sl.summaryLine || sl.title || ""),
            tone: null
          }];

      return {
        id: idx + 1,
        layout,
        isMa,
        block: String(sl.block || (isMa ? "間" : "本論")),
        tag: String(sl.tag || sl.block || ""),
        title: String(sl.title || ("スライド " + (idx + 1))),
        summaryLine: String(sl.summaryLine || ""),
        conclusionBar: String(sl.conclusionBar || ""),
        elements,
        startSec,
        endSec,
        beats
      };
    });

    const qaItems = Array.isArray(rawObj.qaItems)
      ? rawObj.qaItems.map((q, i) => ({
          id: "q" + (i + 1),
          q: String(q.q || ""),
          tags: Array.isArray(q.tags) ? q.tags.map(t => String(t)) : [],
          accept: String(q.accept || ""),
          fact: String(q.fact || ""),
          think: String(q.think || "")
        })).filter(item => item.q)
      : [];

    return {
      title: String(rawObj.title || "AI作成プレゼンテーション"),
      targetDurationSec: slides[slides.length - 1].endSec,
      slides,
      qaItems
    };
  }

  function parseAiJson(rawText) {
    const jsonStr = extractJsonString(rawText);
    let parsed;
    try {
      parsed = JSON.parse(jsonStr);
    } catch (err) {
      const msg = String(err && err.message ? err.message : "");
      const posMatch = msg.match(/position\s+(\d+)/i);
      let locHint = "";
      if (posMatch) {
        const pos = Math.max(0, Math.min(jsonStr.length, parseInt(posMatch[1], 10)));
        const prefix = jsonStr.slice(0, pos);
        const lines = prefix.split("\n");
        const lineNo = lines.length;
        const colNo = lines[lines.length - 1].length + 1;
        const snippet = jsonStr.slice(Math.max(0, pos - 24), Math.min(jsonStr.length, pos + 24)).replace(/\s+/g, " ");
        locHint = `（${lineNo}行目 ${colNo}文字目付近: "${snippet}"）`;
      }
      throw new Error(`AI出力のJSON構文を解析できませんでした${locHint}。前後の文や途切れた箇所がないか確認してください。`);
    }
    return normalizeAiData(parsed);
  }

  function buildSlideSectionHtml(sl, idx, total) {
    const numLabel = String(idx + 1).padStart(2, "0") + " / " + String(total).padStart(2, "0");
    const activeCls = idx === 0 ? " active" : "";

    if (sl.isMa) {
      const subHtml = sl.summaryLine ? `<p class="ma-sub">${escapeHtml(sl.summaryLine)}</p>` : "";
      return `
  <section class="slide slide-ma${activeCls}" data-slide="${idx + 1}">
    <div class="ma-num">${numLabel}</div>
    <div class="ma-wrap anim pop pace-slow" data-delay="100">
      <div class="ma-kicker">${escapeHtml(sl.tag || sl.block)}</div>
      <h1 class="ma-main">${escapeHtml(sl.title)}</h1>
      ${subHtml}
      <div class="ma-bar"></div>
    </div>
  </section>`;
    }

    const els = sl.elements;
    let bodyInner = "";
    let delayCursor = 120;
    const stepAdvance = (pace) => pace === "fast" ? 260 : (pace === "slow" ? 560 : 380);

    if (sl.layout === "steps") {
      const rows = els.map((el, eIdx) => {
        const d = delayCursor;
        delayCursor += stepAdvance(el.pace);
        return `
      <div class="step-row ${el.tone} anim pace-${el.pace}" data-delay="${d}">
        <span class="step-idx">${eIdx + 1}</span>
        <div>
          <div class="h3">${escapeHtml(el.heading)}</div>
          <p class="p">${escapeHtml(el.body)}</p>
        </div>
      </div>`;
      }).join("");
      bodyInner = `<div class="g1">${rows}</div>`;
    } else if (sl.layout === "split" && (sl.summaryLine || els.length === 2)) {
      const leadHtml = sl.summaryLine
        ? `<div class="lead-box anim from-l pace-steady" data-delay="${delayCursor}">${escapeHtml(sl.summaryLine)}</div>`
        : "";
      if (sl.summaryLine) delayCursor += 380;
      const cols = els.map((el, eIdx) => {
        const d = delayCursor;
        delayCursor += stepAdvance(el.pace);
        const dir = eIdx % 2 === 0 ? "from-l" : "from-r";
        return `
      <div class="card ${el.tone} anim ${dir} pace-${el.pace}" data-delay="${d}">
        <div class="k-label">${escapeHtml(el.heading)}</div>
        <p class="p">${escapeHtml(el.body)}</p>
      </div>`;
      }).join("");
      bodyInner = `${leadHtml}<div class="g2">${cols}</div>`;
    } else {
      const gridCls = els.length >= 3 ? "g3" : (els.length === 2 ? "g2" : "g1");
      const cards = els.map(el => {
        const d = delayCursor;
        delayCursor += stepAdvance(el.pace);
        return `
      <div class="card ${el.tone} anim pace-${el.pace}" data-delay="${d}">
        <div class="k-label">${escapeHtml(el.heading)}</div>
        <p class="p">${escapeHtml(el.body)}</p>
      </div>`;
      }).join("");
      const leadHtml = sl.summaryLine
        ? `<div class="lead-box anim pace-steady" data-delay="100">${escapeHtml(sl.summaryLine)}</div>`
        : "";
      bodyInner = `${leadHtml}<div class="${gridCls}">${cards}</div>`;
    }

    const footHtml = sl.conclusionBar
      ? `
    <div class="foot anim pace-slow" data-delay="${delayCursor + 120}">
      <div class="foot-msg">${escapeHtml(sl.conclusionBar)}</div>
    </div>`
      : "";

    return `
  <section class="slide${activeCls}" data-slide="${idx + 1}">
    <div class="head">
      <div>
        <span class="tag blue">${escapeHtml(sl.tag || sl.block)}</span>
        <h1 class="title">${escapeHtml(sl.title)}</h1>
      </div>
      <div class="num">${numLabel}</div>
    </div>
    <div class="body">${bodyInner}</div>${footHtml}
  </section>`;
  }

  function renderDeclarativeDeckHtml(aiData) {
    const sections = aiData.slides.map((sl, idx) => buildSlideSectionHtml(sl, idx, aiData.slides.length)).join("\n");
    return `<!DOCTYPE html>
<html lang="ja">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width, initial-scale=1.0"/>
<title>${escapeHtml(aiData.title)}</title>
<style>${INLINE_MOTION_CSS}</style>
</head>
<body>
<div id="app">
  <div id="viewport-shell">
    <div id="rail"><div id="rail-fill"></div></div>
    ${sections}
  </div>
  <div id="controls" role="toolbar" aria-label="スライド操作">
    <button class="ctrl-btn" id="btn-prev" type="button">◀ 前へ</button>
    <div id="dots"></div>
    <button class="ctrl-btn" id="btn-next" type="button">次へ ▶</button>
    <span id="slide-counter">01 / ${String(aiData.slides.length).padStart(2, "0")}</span>
    <span id="step-badge">Step 1/1</span>
    <button class="ctrl-btn active" id="btn-mode" type="button">ステップ</button>
    <button class="ctrl-btn" id="btn-replay" type="button">再生</button>
    <button class="ctrl-btn" id="btn-complete" type="button">完成</button>
  </div>
</div>
<script>${SHARED_SLIDE_RUNTIME_SNIPPET}<\/script>
</body>
</html>`;
  }

  function buildLoadedProjectFromAiData(aiData, sourceLabel) {
    const slug = sanitizeId(aiData.title) + "_" + Date.now().toString(36).slice(-4);
    const deckHtml = renderDeclarativeDeckHtml(aiData);

    const rawManifest = {
      schemaVersion: "1.0",
      projectId: slug,
      storageNamespace: slug,
      title: aiData.title + "｜発表者UI",
      obsWindowTitle: "[OBS出力] " + aiData.title,
      exportPrefix: slug,
      targetDurationSec: aiData.targetDurationSec,
      warnBeforeSec: Math.min(60, Math.round(aiData.targetDurationSec * 0.15)),
      decks: [
        { id: "main", label: "標準版", inlineHtml: deckHtml }
      ],
      slides: aiData.slides.map(sl => ({
        id: sl.id,
        isMa: sl.isMa,
        block: sl.block,
        title: sl.title,
        purpose: sl.summaryLine || sl.conclusionBar || "",
        startSec: sl.startSec,
        endSec: sl.endSec,
        beats: sl.beats
      })),
      qa: aiData.qaItems.length > 0 ? {
        title: "対話・質疑応答 Q&A",
        subtitle: "3ステップ回答法（受け止める → 具体で返す → 考えを足す）で整理しています。",
        searchPlaceholder: "キーワードで絞り込み",
        items: aiData.qaItems
      } : null
    };

    const manifest = global.PresenterProjectLoader.validateManifest(rawManifest);
    const deckHtmlMap = { main: deckHtml };
    return { manifest, deckHtmlMap, sourceLabel: sourceLabel || "AI作成" };
  }

  const GEMINI_RESPONSE_SCHEMA = {
    type: "object",
    properties: {
      title: { type: "string" },
      targetDurationSec: { type: "integer" },
      slides: {
        type: "array",
        items: {
          type: "object",
          properties: {
            id: { type: "integer" },
            layout: { type: "string", enum: ["ma", "split", "cards", "steps", "summary"] },
            block: { type: "string" },
            tag: { type: "string" },
            title: { type: "string" },
            summaryLine: { type: "string" },
            conclusionBar: { type: "string" },
            startSec: { type: "integer" },
            endSec: { type: "integer" },
            elements: {
              type: "array",
              items: {
                type: "object",
                properties: {
                  heading: { type: "string" },
                  body: { type: "string" },
                  tone: { type: "string", enum: ["blue", "red", "yellow", "black"] },
                  pace: { type: "string", enum: ["fast", "steady", "slow"] }
                },
                required: ["heading", "body", "tone", "pace"]
              }
            },
            beats: {
              type: "array",
              items: {
                type: "object",
                properties: {
                  label: { type: "string" },
                  cue: { type: "string" },
                  pause: { type: "string" },
                  pace: { type: "string", enum: ["fast", "steady", "slow"] },
                  text: { type: "string" },
                  tone: {
                    type: "object",
                    properties: {
                      type: { type: "string", enum: ["deep", "bright"] },
                      text: { type: "string" }
                    },
                    required: ["type", "text"]
                  }
                },
                required: ["label", "cue", "pace", "text"]
              }
            }
          },
          required: ["id", "layout", "block", "title", "startSec", "endSec", "elements", "beats"]
        }
      },
      qaItems: {
        type: "array",
        items: {
          type: "object",
          properties: {
            q: { type: "string" },
            tags: { type: "array", items: { type: "string" } },
            accept: { type: "string" },
            fact: { type: "string" },
            think: { type: "string" }
          },
          required: ["q", "tags", "accept", "fact", "think"]
        }
      }
    },
    required: ["title", "targetDurationSec", "slides", "qaItems"]
  };

  async function generateWithGeminiByok({ apiKey, model, promptText }) {
    const key = String(apiKey || "").trim();
    if (!key) throw new Error("Gemini APIキーを入力してください。");
    const chosenModel = String(model || "gemini-4-carbon").trim();

    const res = await fetch("https://generativelanguage.googleapis.com/v1beta/interactions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": key,
        "Api-Revision": "2026-05-20"
      },
      body: JSON.stringify({
        model: chosenModel,
        input: promptText,
        response_format: {
          type: "text",
          mime_type: "application/json",
          schema: GEMINI_RESPONSE_SCHEMA
        }
      })
    });

    if (!res.ok) {
      let detail = `HTTP ${res.status}`;
      try {
        const errJson = await res.json();
        if (errJson && errJson.error && errJson.error.message) detail = errJson.error.message;
      } catch (e) {}
      throw new Error(`Gemini API 呼び出しに失敗しました: ${detail}`);
    }

    const data = await res.json();
    const text = data.output_text ||
      (Array.isArray(data.outputs) && data.outputs.length > 0 ? (data.outputs[data.outputs.length - 1].text || "") : "");
    if (!text) throw new Error("Gemini API からテキスト出力が返されませんでした。");
    return parseAiJson(text);
  }

  global.PresenterAiBuilder = {
    INLINE_MOTION_CSS,
    SHARED_SLIDE_RUNTIME_SNIPPET,
    buildAiPrompt,
    buildAiRevisionPrompt,
    parseAiJson,
    renderDeclarativeDeckHtml,
    buildLoadedProjectFromAiData,
    generateWithGeminiByok
  };
})(window);
