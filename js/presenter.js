/**
 * presenter.js
 * Generic presentation + speaker console controller.
 * Reads all domain content from an external manifest (project.json)
 * and keeps private decks/scripts strictly separated from the engine.
 */
(function() {
  const DEFAULT_MANIFEST_URL = "samples/demo/project.json";

  let manifest = null;
  let defaultSlides = [];
  let slides = [];
  let deckHtmlMap = {};
  let reflections = [];

  const state = {
    tab: "studio",
    stageMode: "practice",
    deck: "",
    slideIdx: 0,
    beatIdx: 0,
    showQuickNote: false,
    editMode: false,
    dark: false,
    fontSize: 18,
    timerPhase: "present",
    dialogDurationSec: 600,
    dialogTimerSec: 0,
    timerSec: 0,
    slideElapsed: 0,
    beatElapsed: 0,
    timerRunning: false,
    dialogSummaryVisible: false,
    dialogSummary: { theme: "", challenge: "", ask: "" },
    qaQuery: "",
    sourceLabel: ""
  };
  const refState = { cat: "", statusFilter: "open", catFilter: "all" };

  let timerHandle = null;
  let resetArmTimer = null;
  let resetArmed = false;

  const studioFrame = document.getElementById("studioFrame");
  const projectFrame = document.getElementById("projectFrame");
  let obsWin = null;
  let obsChannel = null;

  // Modal focus management
  let activeModal = null;
  let lastTriggerEl = null;

  function nsKey(suffix) {
    const ns = manifest ? manifest.storageNamespace : "presenter_studio";
    return ns + "_" + suffix;
  }

  function getLegacyKey(kind) {
    if (!manifest || !manifest.legacyStorageKeys) return "";
    return manifest.legacyStorageKeys[kind] || "";
  }

  function readStorageItem(primaryKey, legacyKey) {
    try {
      const v = localStorage.getItem(primaryKey);
      if (v !== null) return v;
      if (legacyKey) return localStorage.getItem(legacyKey);
    } catch (e) {}
    return null;
  }

  function fmtSec(sec) {
    const s = Math.max(0, Math.floor(sec));
    return String(Math.floor(s / 60)).padStart(2, "0") + ":" + String(s % 60).padStart(2, "0");
  }
  function fmtShort(sec) {
    return Math.floor(sec / 60) + ":" + String(sec % 60).padStart(2, "0");
  }
  function escapeHtml(str) {
    return String(str || "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  }

  function getDeckLabel(deckId) {
    if (!manifest) return deckId;
    const dk = manifest.decks.find(d => d.id === deckId);
    return dk ? dk.label : deckId;
  }

  function getBeatText(b) {
    if (b.deckTexts && typeof b.deckTexts[state.deck] === "string") {
      return b.deckTexts[state.deck];
    }
    if (state.deck === "summit" && typeof b.summitText === "string") {
      return b.summitText;
    }
    return b.text || "";
  }

  function setBeatText(b, val) {
    if (b.deckTexts && typeof b.deckTexts[state.deck] === "string") {
      b.deckTexts[state.deck] = val;
    } else if (state.deck === "summit" && typeof b.summitText === "string") {
      b.summitText = val;
    } else {
      b.text = val;
    }
  }

  function highlightQuotes(text) {
    return escapeHtml(text)
      .replace(/『([^』]+)』/g, "<strong>『$1』</strong>")
      .replace(/「([^」]+)」/g, "<strong>「$1」</strong>");
  }

  function showToast(msg) {
    const el = document.getElementById("toast");
    if (!el) return;
    el.textContent = msg;
    el.classList.add("show");
    clearTimeout(showToast._t);
    showToast._t = setTimeout(() => el.classList.remove("show"), 2100);
  }

  function saveEdits() {
    try {
      const map = {};
      slides.forEach(s => s.beats.forEach((b, idx) => {
        map[s.id + "_" + idx] = b.text;
        if (typeof b.summitText === "string") map[s.id + "_" + idx + "_summit"] = b.summitText;
        if (b.deckTexts) {
          Object.keys(b.deckTexts).forEach(dk => {
            map[s.id + "_" + idx + "_deck_" + dk] = b.deckTexts[dk];
          });
        }
      }));
      localStorage.setItem(nsKey("edits"), JSON.stringify(map));
    } catch (e) {}
  }

  function loadSavedEdits() {
    try {
      const rawEdits = readStorageItem(nsKey("edits"), getLegacyKey("edits"));
      if (rawEdits) {
        const map = JSON.parse(rawEdits);
        slides.forEach(s => s.beats.forEach((b, idx) => {
          const k = s.id + "_" + idx;
          if (typeof map[k] === "string") b.text = map[k];
          if (typeof map[k + "_summit"] === "string") b.summitText = map[k + "_summit"];
          if (b.deckTexts) {
            Object.keys(b.deckTexts).forEach(dk => {
              if (typeof map[k + "_deck_" + dk] === "string") b.deckTexts[dk] = map[k + "_deck_" + dk];
            });
          }
        }));
      }
      const rawPrefs = readStorageItem(nsKey("prefs"), getLegacyKey("prefs"));
      if (rawPrefs) {
        const p = JSON.parse(rawPrefs);
        if (typeof p.dark === "boolean") state.dark = p.dark;
        if (typeof p.fontSize === "number") state.fontSize = Math.min(28, Math.max(14, p.fontSize));
        if (p.stageMode === "practice" || p.stageMode === "live" || p.stageMode === "prompter") state.stageMode = p.stageMode;
        if (typeof p.dialogDurationSec === "number" && p.dialogDurationSec >= 60 && p.dialogDurationSec <= 3600) {
          state.dialogDurationSec = p.dialogDurationSec;
        }
        if (p.deck && manifest && manifest.decks.some(d => d.id === p.deck)) state.deck = p.deck;
      }
    } catch (e) {}
  }

  function savePrefs() {
    try {
      localStorage.setItem(nsKey("prefs"), JSON.stringify({
        dark: state.dark,
        fontSize: state.fontSize,
        stageMode: state.stageMode,
        dialogDurationSec: state.dialogDurationSec,
        deck: state.deck
      }));
    } catch (e) {}
  }

  function loadDialogSummary() {
    state.dialogSummary = { theme: "", challenge: "", ask: "" };
    state.dialogSummaryVisible = false;
    try {
      const raw = localStorage.getItem(nsKey("dialog_summary"));
      if (raw) {
        const obj = JSON.parse(raw);
        if (obj && typeof obj === "object") {
          state.dialogSummary = {
            theme: String(obj.theme || ""),
            challenge: String(obj.challenge || ""),
            ask: String(obj.ask || "")
          };
        }
      }
    } catch (e) {}
  }

  function saveDialogSummary() {
    try {
      localStorage.setItem(nsKey("dialog_summary"), JSON.stringify(state.dialogSummary));
    } catch (e) {}
  }

  function loadReflections() {
    reflections = [];
    try {
      const raw = readStorageItem(nsKey("reflect"), getLegacyKey("reflect"));
      if (raw) {
        const arr = JSON.parse(raw);
        if (Array.isArray(arr)) reflections = arr;
      }
    } catch (e) {}
  }

  function saveReflections() {
    try {
      localStorage.setItem(nsKey("reflect"), JSON.stringify(reflections));
    } catch (e) {}
  }

  function setupObsChannel() {
    if (obsChannel) { try { obsChannel.close(); } catch (e) {} obsChannel = null; }
    try {
      if (typeof BroadcastChannel !== "undefined") {
        obsChannel = new BroadcastChannel(nsKey("obs_sync"));
      }
    } catch (e) {}
  }

  function buildDeckSwitcher() {
    const group = document.getElementById("deckSwitchGroup");
    if (!group || !manifest) return;
    group.innerHTML = "";
    if (manifest.decks.length <= 1) {
      group.style.display = "none";
      return;
    }
    group.style.display = "inline-flex";
    manifest.decks.forEach(dk => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "seg-btn" + (dk.id === state.deck ? " active" : "");
      btn.dataset.deck = dk.id;
      btn.textContent = dk.label;
      btn.addEventListener("click", () => {
        state.deck = dk.id;
        savePrefs();
        mountDecks();
        renderStudio();
        showToast(dk.label + " スライドへ切替");
      });
      group.appendChild(btn);
    });
  }

  function buildReflectionCategoriesUI() {
    if (!manifest) return;
    const cats = manifest.reflectionCategories;
    if (!cats.includes(refState.cat)) refState.cat = cats[0] || "メモ";

    const dockWrap = document.getElementById("refCatChips");
    if (dockWrap) {
      dockWrap.innerHTML = "";
      cats.forEach(cat => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "ref-cat-chip" + (refState.cat === cat ? " active" : "");
        btn.dataset.refCat = cat;
        btn.textContent = cat;
        btn.addEventListener("click", () => {
          refState.cat = cat;
          dockWrap.querySelectorAll(".ref-cat-chip").forEach(b => b.classList.toggle("active", b === btn));
        });
        dockWrap.appendChild(btn);
      });
    }

    const filterWrap = document.getElementById("refStatusFilters");
    if (filterWrap) {
      filterWrap.querySelectorAll("[data-dynamic-fcat]").forEach(el => el.remove());
      cats.forEach(cat => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "ref-cat-chip" + (refState.catFilter === cat ? " active" : "");
        btn.dataset.refFcat = cat;
        btn.setAttribute("data-dynamic-fcat", "1");
        btn.textContent = cat;
        btn.addEventListener("click", () => {
          refState.catFilter = cat;
          filterWrap.querySelectorAll("[data-ref-fcat]").forEach(b => b.classList.toggle("active", b === btn));
          renderReflectionsView();
        });
        filterWrap.appendChild(btn);
      });
      // Append special quick-flag filter chip at end
      const flagChip = document.createElement("button");
      flagChip.type = "button";
      flagChip.className = "ref-cat-chip" + (refState.catFilter === "要確認フラグ" ? " active" : "");
      flagChip.dataset.refFcat = "要確認フラグ";
      flagChip.setAttribute("data-dynamic-fcat", "1");
      flagChip.textContent = "要確認フラグ";
      flagChip.addEventListener("click", () => {
        refState.catFilter = "要確認フラグ";
        filterWrap.querySelectorAll("[data-ref-fcat]").forEach(b => b.classList.toggle("active", b === flagChip));
        renderReflectionsView();
      });
      filterWrap.appendChild(flagChip);
    }
  }

  function buildTimelineLegend() {
    const leg = document.getElementById("tlLegend");
    if (!leg || !manifest) return;
    leg.innerHTML = "";
    let blocks = manifest.timelineBlocks;
    if (!blocks) {
      const grouped = [];
      slides.forEach(sl => {
        const dur = Math.max(1, sl.endSec - sl.startSec);
        const last = grouped[grouped.length - 1];
        if (last && last.label === sl.block) last.durationSec += dur;
        else grouped.push({ label: sl.block, durationSec: dur });
      });
      blocks = grouped.slice(0, 6);
    }
    blocks.forEach(tb => {
      const sp = document.createElement("span");
      sp.textContent = tb.label + " " + fmtShort(tb.durationSec);
      leg.appendChild(sp);
    });
  }

  function applyManifestToShell() {
    if (!manifest) return;
    document.title = manifest.title;
    const brandTitle = document.getElementById("brandTitle");
    if (brandTitle) brandTitle.textContent = manifest.title;

    const obsTargetName = document.getElementById("obsTargetWindowName");
    if (obsTargetName) obsTargetName.textContent = manifest.obsWindowTitle;

    const qBtn = document.getElementById("btnQuickNoteToggle");
    if (qBtn) {
      if (manifest.quickNote) {
        qBtn.style.display = "inline-flex";
        qBtn.textContent = manifest.quickNote.buttonLabel;
      } else {
        qBtn.style.display = "none";
      }
    }

    const qaTitle = document.getElementById("qaViewTitle");
    const qaSub = document.getElementById("qaViewSub");
    const qaSearch = document.getElementById("qaSearch");
    const qaFw = document.getElementById("qaFramework");
    if (manifest.qa) {
      if (qaTitle) qaTitle.textContent = manifest.qa.title;
      if (qaSub) qaSub.textContent = manifest.qa.subtitle;
      if (qaSearch) qaSearch.placeholder = manifest.qa.searchPlaceholder;
      if (qaFw) {
        qaFw.style.display = "grid";
        qaFw.innerHTML = "";
        manifest.qa.framework.forEach(box => {
          const div = document.createElement("div");
          div.className = "qa-step-box";
          div.innerHTML = "<h4>" + escapeHtml(box.title) + "</h4><p>" + escapeHtml(box.desc) + "</p>";
          qaFw.appendChild(div);
        });
      }
    } else {
      if (qaTitle) qaTitle.textContent = "対話・質疑応答 Q&A";
      if (qaSub) qaSub.textContent = "この案件には Q&A データが登録されていません。";
      if (qaFw) qaFw.style.display = "none";
    }

    const projLbl = document.getElementById("currentProjectSourceLabel");
    if (projLbl) projLbl.textContent = manifest.title + "（読込元: " + state.sourceLabel + "）";

    buildDeckSwitcher();
    buildReflectionCategoriesUI();
    buildTimelineLegend();
    syncTopbarHeight();
  }

  let imageItems = [];
  const BYOK_SESSION_KEY = "presenter_studio_gemini_byok_v1";

  function applyLoadedProject(loaded, opts = {}) {
    manifest = loaded.manifest;
    defaultSlides = JSON.parse(JSON.stringify(manifest.slides));
    slides = JSON.parse(JSON.stringify(manifest.slides));
    deckHtmlMap = loaded.deckHtmlMap;
    state.sourceLabel = loaded.sourceLabel || "";
    state.deck = manifest.decks[0].id;
    state.slideIdx = 0;
    state.beatIdx = 0;
    state.showQuickNote = false;
    state.editMode = false;
    state.qaQuery = "";
    const qaSearch = document.getElementById("qaSearch");
    if (qaSearch) qaSearch.value = "";
    resetTimer();

    setupObsChannel();
    loadSavedEdits();
    loadReflections();
    loadDialogSummary();
    applyManifestToShell();
    applyStageMode();
    applyThemeAndFont();
    renderDialogSummaryOverlays();
    mountDecks();

    if (window.PresenterAudio) {
      window.PresenterAudio.loadAllAudioTakes();
    } else {
      renderStudio();
    }
    if (state.tab === "full") renderFullScript();
    if (state.tab === "qa") renderQA();
    if (state.tab === "reflect") renderReflectionsView();

    if (opts.persistRecent && window.PresenterProjectStore) {
      window.PresenterProjectStore.saveRecentProject({
        manifest: { ...manifest, slides },
        deckHtmlMap,
        sourceLabel: state.sourceLabel
      }).then(renderRecentProjectsList);
    }
  }

  function mountDecks() {
    if (!manifest || !deckHtmlMap[state.deck]) return;
    const html = deckHtmlMap[state.deck];
    studioFrame.srcdoc = html;
    projectFrame.srcdoc = html;

    document.querySelectorAll("[data-deck]").forEach(btn => {
      btn.classList.toggle("active", btn.dataset.deck === state.deck);
    });

    const deckBadge = document.getElementById("sDeckBadge");
    if (deckBadge) {
      if (manifest.decks.length > 1) {
        deckBadge.style.display = "inline-flex";
        deckBadge.textContent = getDeckLabel(state.deck);
      } else {
        deckBadge.style.display = "none";
      }
    }
    if (obsWin && !obsWin.closed) {
      writeObsWindowContent();
    }
  }

  function syncFrames(type = "sync") {
    const s = slides[state.slideIdx];
    if (!s) return;
    const msg = {
      type,
      deck: state.deck,
      slideIdx: state.slideIdx,
      beatIdx: state.beatIdx,
      beatTotal: s.beats.length,
      ts: Date.now()
    };
    [studioFrame, projectFrame].forEach(fr => {
      try {
        if (fr && fr.contentWindow) fr.contentWindow.postMessage(msg, "*");
      } catch (e) {}
    });
    if (obsWin && !obsWin.closed) {
      try { obsWin.postMessage(msg, "*"); } catch (e) {}
    } else {
      updateObsStatusUI();
    }
    try { if (obsChannel) obsChannel.postMessage(msg); } catch (e) {}
    try { localStorage.setItem(nsKey("obs_state"), JSON.stringify(msg)); } catch (e) {}
  }

  function updateObsStatusUI() {
    const connected = !!(obsWin && !obsWin.closed);
    const btn = document.getElementById("btnObsOpen");
    const badge = document.getElementById("obsConnBadge");
    if (btn) btn.classList.toggle("connected", connected);
    if (badge) {
      badge.textContent = connected ? "接続中・連動ON" : "未接続";
      badge.className = "badge " + (connected ? "badge-blue" : "badge-neutral");
    }
  }

  function writeObsWindowContent() {
    if (!obsWin || obsWin.closed || !manifest) return;
    const safeTitle = escapeHtml(manifest.obsWindowTitle);
    const deckHtml = deckHtmlMap[state.deck] || "";
    const wrapperHtml =
      "<!DOCTYPE html><html lang=\"ja\"><head><meta charset=\"utf-8\"><title>" + safeTitle + "</title>" +
      "<style>" +
      "html,body{margin:0;padding:0;width:100%;height:100%;border:0;overflow:hidden;background:#111111;font-family:\"Hiragino Kaku Gothic ProN\",\"Yu Gothic UI\",sans-serif;}" +
      "iframe{width:100%;height:100%;border:0;display:block;}" +
      "#obsDialogOverlay{position:fixed;inset:0;display:none;flex-direction:column;justify-content:space-between;padding:5.5vw 6vw 4.5vw;background:#162235;color:#FFFFFF;box-sizing:border-box;z-index:20;}" +
      "#obsDialogOverlay.active{display:flex;}" +
      ".ds-kicker{display:inline-block;align-self:flex-start;padding:0.45vw 1.3vw;border-radius:999px;background:#E8C547;color:#1F1F1F;font-size:clamp(12px,1.5vw,22px);font-weight:800;margin-bottom:1.4vw;}" +
      ".ds-theme{font-size:clamp(18px,3.2vw,46px);font-weight:900;line-height:1.32;color:#FFFFFF;}" +
      ".ds-grid{display:grid;grid-template-columns:1fr 1fr;gap:2.2vw;margin-top:2.6vw;}" +
      ".ds-card{background:rgba(255,255,255,0.09);border:1px solid rgba(255,255,255,0.24);border-left:0.5vw solid #6496E0;border-radius:1vw;padding:1.8vw 2vw;}" +
      ".ds-card.ask{border-left-color:#E8C547;}" +
      ".ds-lbl{font-size:clamp(11px,1.4vw,20px);font-weight:800;color:#CBD5E1;margin-bottom:0.8vw;}" +
      ".ds-body{font-size:clamp(14px,1.9vw,26px);font-weight:700;line-height:1.5;white-space:pre-wrap;}" +
      ".ds-foot{font-size:clamp(10px,1.2vw,16px);color:rgba(255,255,255,0.65);text-align:right;font-weight:700;}" +
      "</style></head>" +
      "<body><iframe id=\"obsSlideFrame\" sandbox=\"allow-scripts\" title=\"OBS出力スライド\"></iframe>" +
      "<div id=\"obsDialogOverlay\"><div><span class=\"ds-kicker\">対話・質疑応答タイム</span><div class=\"ds-theme\" id=\"obsDsTheme\"></div>" +
      "<div class=\"ds-grid\"><div class=\"ds-card\"><div class=\"ds-lbl\">今の課題・迷っていること</div><div class=\"ds-body\" id=\"obsDsChallenge\"></div></div>" +
      "<div class=\"ds-card ask\"><div class=\"ds-lbl\">聞きたいこと・相談したいこと</div><div class=\"ds-body\" id=\"obsDsAsk\"></div></div></div></div>" +
      "<div class=\"ds-foot\">お気軽にご質問・ご意見をお聞かせください</div></div>" +
      "<script>" +
      "const fr=document.getElementById('obsSlideFrame');" +
      "const ov=document.getElementById('obsDialogOverlay');" +
      "window.addEventListener('message',function(e){" +
      "const d=e.data;if(!d||typeof d!=='object')return;" +
      "if(d.type==='dialog-overlay'){" +
      "ov.classList.toggle('active',Boolean(d.visible));" +
      "if(d.data){document.getElementById('obsDsTheme').textContent=d.data.theme||'';document.getElementById('obsDsChallenge').textContent=d.data.challenge||'';document.getElementById('obsDsAsk').textContent=d.data.ask||'';}" +
      "return;}" +
      "if(fr&&fr.contentWindow){fr.contentWindow.postMessage(d,'*');}" +
      "});" +
      "window.addEventListener('dblclick',function(){try{if(!document.fullscreenElement){document.documentElement.requestFullscreen();}else{document.exitFullscreen();}}catch(e){}});" +
      "window.addEventListener('keydown',function(e){if(e.key==='f'||e.key==='F'){try{if(!document.fullscreenElement){document.documentElement.requestFullscreen();}else{document.exitFullscreen();}}catch(err){}}});" +
      "<\/script></body></html>";
    try {
      obsWin.document.open();
      obsWin.document.write(wrapperHtml);
      obsWin.document.close();
      const fr = obsWin.document.getElementById("obsSlideFrame");
      if (fr) fr.srcdoc = deckHtml;
      setTimeout(() => { syncFrames("sync"); syncDialogOverlayToObs(); }, 160);
      setTimeout(() => { syncFrames("sync"); syncDialogOverlayToObs(); }, 450);
    } catch (e) {}
    updateObsStatusUI();
  }

  function launchObsWindow() {
    const warn = document.getElementById("obsPopupWarn");
    try {
      obsWin = window.open("", "presenter_obs_output", "width=1280,height=720,menubar=no,toolbar=no,location=no,status=no,resizable=yes");
    } catch (e) {
      obsWin = null;
    }
    if (!obsWin || obsWin.closed) {
      if (warn) warn.classList.add("show");
      showToast("別ウィンドウが開けませんでした（下の案内をご確認ください）");
      updateObsStatusUI();
      return;
    }
    if (warn) warn.classList.remove("show");
    writeObsWindowContent();
    showToast(manifest.obsWindowTitle + " ウィンドウを起動しました");
  }

  function setObsClean(flag) {
    document.body.classList.toggle("obs-clean", flag);
    if (flag) {
      showToast("OBSクリーン投影中（H または Esc でUI復帰）");
    }
  }

  function renderDialogSummaryOverlays() {
    const theme = state.dialogSummary.theme || (manifest ? manifest.title.replace(/｜発表者UI$/, "") : "本日のテーマ");
    const challenge = state.dialogSummary.challenge || "（対話画面ボタンから編集できます）";
    const ask = state.dialogSummary.ask || "（気になった点やアドバイスをお聞かせください）";
    const html =
      '<div>' +
        '<span class="ds-kicker">対話・質疑応答タイム</span>' +
        '<div class="ds-theme">' + escapeHtml(theme) + '</div>' +
        '<div class="ds-grid">' +
          '<div class="ds-card"><div class="ds-card-label">今の課題・迷っていること</div><div class="ds-card-body">' + escapeHtml(challenge) + '</div></div>' +
          '<div class="ds-card ask"><div class="ds-card-label">聞きたいこと・相談したいこと</div><div class="ds-card-body">' + escapeHtml(ask) + '</div></div>' +
        '</div>' +
      '</div>' +
      '<div class="ds-foot">お気軽にご質問・ご意見をお聞かせください</div>';

    ["studioDialogOverlay", "projectDialogOverlay"].forEach(id => {
      const el = document.getElementById(id);
      if (!el) return;
      el.innerHTML = html;
      el.classList.toggle("active", state.dialogSummaryVisible);
      el.setAttribute("aria-hidden", state.dialogSummaryVisible ? "false" : "true");
    });

    const toggleBtn = document.getElementById("btnDialogSummaryToggle");
    if (toggleBtn) {
      toggleBtn.classList.toggle("active", state.dialogSummaryVisible);
      toggleBtn.textContent = state.dialogSummaryVisible ? "対話画面: ON" : "対話画面";
    }
    syncDialogOverlayToObs();
  }

  function syncDialogOverlayToObs() {
    const payload = {
      type: "dialog-overlay",
      visible: state.dialogSummaryVisible,
      data: {
        theme: state.dialogSummary.theme || (manifest ? manifest.title.replace(/｜発表者UI$/, "") : ""),
        challenge: state.dialogSummary.challenge || "",
        ask: state.dialogSummary.ask || ""
      }
    };
    if (obsWin && !obsWin.closed) {
      try { obsWin.postMessage(payload, "*"); } catch (e) {}
    }
    try { if (obsChannel) obsChannel.postMessage(payload); } catch (e) {}
  }

  function updatePrompterBar() {
    const s = slides[state.slideIdx];
    if (!s) return;
    const b = s.beats[state.beatIdx] || s.beats[0];
    const badge = document.getElementById("prompterSlideBadge");
    const txt = document.getElementById("prompterScriptText");
    const hint = document.getElementById("prompterNextHint");
    if (badge) badge.textContent = "SLIDE " + String(s.id).padStart(2, "0") + " / Step " + (state.beatIdx + 1) + (b && b.label ? "：" + b.label : "");
    if (txt && b) txt.innerHTML = highlightQuotes(getBeatText(b));
    if (hint) {
      if (state.beatIdx < s.beats.length - 1) {
        const nb = s.beats[state.beatIdx + 1];
        hint.textContent = "次ステップ：" + (nb.label || "") + " 「" + getBeatText(nb).split("\n")[0].slice(0, 40) + "」";
      } else if (slides[state.slideIdx + 1]) {
        const ns = slides[state.slideIdx + 1];
        hint.textContent = "次スライド：SLIDE " + String(ns.id).padStart(2, "0") + " " + ns.title;
      } else {
        hint.textContent = "最終ステップです（対話画面ボタン・対話タイマーへ切替可能）";
      }
    }
  }

  function applyStageMode() {
    const isLive = state.stageMode === "live";
    const isPrompter = state.stageMode === "prompter";
    document.body.classList.toggle("stage-live", isLive);
    document.body.classList.toggle("stage-prompter", isPrompter);
    document.querySelectorAll("[data-stage-mode]").forEach(btn => {
      btn.classList.toggle("active", btn.dataset.stageMode === state.stageMode);
    });
    if ((isLive || isPrompter) && state.editMode) {
      state.editMode = false;
      applyThemeAndFont();
      renderStudio();
    }
    if (isPrompter) updatePrompterBar();
    syncTopbarHeight();
  }

  function setStageMode(mode) {
    const valid = mode === "live" || mode === "prompter" ? mode : "practice";
    state.stageMode = valid;
    savePrefs();
    applyStageMode();
    const msgMap = {
      practice: "練習モード：録音・メモを表示します",
      live: "本番モード：台本とタイマーに集中します",
      prompter: "目線モード：画面上部に現在ステップ台本を大きく表示します"
    };
    showToast(msgMap[valid]);
  }

  function applyThemeAndFont() {
    document.documentElement.setAttribute("data-theme", state.dark ? "dark" : "light");
    document.documentElement.style.setProperty("--script-size", state.fontSize + "px");
    const btnTheme = document.getElementById("btnTheme");
    if (btnTheme) {
      btnTheme.textContent = state.dark ? "明転" : "暗転";
      btnTheme.classList.toggle("active", state.dark);
    }
    const btnEdit = document.getElementById("btnEdit");
    if (btnEdit) {
      btnEdit.textContent = state.editMode ? "編集終了" : "編集";
      btnEdit.classList.toggle("active", state.editMode);
    }
  }

  function getPartClass(sl, idx) {
    if (sl.partClass) return sl.partClass;
    if (sl.isMa) return "p-ma";
    const ratio = slides.length > 1 ? idx / (slides.length - 1) : 0;
    if (ratio < 0.25) return "p-intro";
    if (ratio < 0.65) return "p-do";
    if (ratio < 0.8) return "p-wave";
    if (ratio < 0.92) return "p-become";
    return "p-next";
  }

  function getBeatTargetSec(slide, beatIdx) {
    const slideDur = Math.max(1, slide.endSec - slide.startSec);
    const lens = slide.beats.map(b => Math.max(12, getBeatText(b).replace(/\s+/g, "").length));
    const totalLen = lens.reduce((a, x) => a + x, 0) || 1;
    return Math.max(4, Math.round((lens[beatIdx] / totalLen) * slideDur));
  }

  function calcScriptPaceInfo(slide) {
    const CHARS_PER_SEC = 5; // 300 chars/min standard Japanese speaking speed
    const chars = slide.beats.reduce((sum, b) => sum + getBeatText(b).replace(/\s+/g, "").length, 0);
    const estSec = chars > 0 ? Math.max(1, Math.round(chars / CHARS_PER_SEC)) : 0;
    const slideDur = Math.max(1, slide.endSec - slide.startSec);
    const overSec = estSec - slideDur;
    const isOver = estSec > Math.round(slideDur * 1.15) && overSec >= 5;
    return { chars, estSec, slideDur, overSec, isOver };
  }

  function updateScriptPaceMeta(slide) {
    const el = document.getElementById("scriptPaceMeta");
    if (!el || !slide) return;
    const info = calcScriptPaceInfo(slide);
    el.classList.toggle("over", info.isOver);
    if (info.chars === 0) {
      el.textContent = "台本文字数：0字（設定目安 " + fmtSec(info.slideDur) + "）";
    } else if (info.isOver) {
      el.textContent = "▲ 台本尺オーバー注意：推定 " + fmtSec(info.estSec) + "（" + info.chars + "字・300字/分基準） / 設定目安 " + fmtSec(info.slideDur) + "（約" + info.overSec + "秒超過）";
    } else {
      el.textContent = "台本目安：推定 " + fmtSec(info.estSec) + "（" + info.chars + "字・300字/分基準）";
    }
  }

  function buildSlideNotesList() {
    return slides.map(s => {
      const lines = [];
      if (s.purpose) lines.push("【ねらい】" + s.purpose);
      s.beats.forEach((b, idx) => {
        const hdr = `[Step ${idx + 1}: ${b.label || ""}]` + (b.cue ? ` (${b.cue})` : "") + (b.pause ? ` [${b.pause}]` : "");
        lines.push(hdr);
        const txt = getBeatText(b).trim();
        if (txt) lines.push(txt);
      });
      if (manifest && manifest.quickNote && s.showQuickNote) {
        lines.push("");
        lines.push(`【${manifest.quickNote.title}】${manifest.quickNote.body}`);
      }
      return lines.join("\n");
    });
  }

  function renderTimeline() {
    const bar = document.getElementById("timelineBar");
    if (!bar || !manifest) return;
    const TARGET = manifest.targetDurationSec;
    const playhead = document.getElementById("tlPlayhead");
    bar.querySelectorAll(".tl-seg").forEach(el => el.remove());
    slides.forEach((sl, idx) => {
      const seg = document.createElement("div");
      const dur = Math.max(1, sl.endSec - sl.startSec);
      seg.className = "tl-seg " + getPartClass(sl, idx) + (idx === state.slideIdx ? " active-seg" : "");
      seg.style.width = ((dur / TARGET) * 100) + "%";
      seg.title = "SLIDE " + String(sl.id).padStart(2, "0") + "：" + sl.title + "（" + dur + "秒）";
      seg.addEventListener("click", () => {
        state.slideIdx = idx;
        state.beatIdx = 0;
        state.slideElapsed = 0;
        state.beatElapsed = 0;
        renderStudio();
      });
      bar.insertBefore(seg, playhead);
    });
  }

  function setTimerPhase(phase) {
    const nextPhase = phase === "dialog" ? "dialog" : "present";
    if (state.timerPhase === nextPhase) return;
    if (state.timerRunning) {
      clearInterval(timerHandle);
      timerHandle = null;
      state.timerRunning = false;
    }
    state.timerPhase = nextPhase;
    updateTimerUI();
    showToast(nextPhase === "dialog" ? "対話タイマーへ切替（カウントダウン・サイレント通知）" : "発表タイマーへ切替");
  }

  function setDialogDurationSec(sec) {
    state.dialogDurationSec = Math.max(60, Math.min(3600, Math.round(sec)));
    state.dialogTimerSec = 0;
    savePrefs();
    updateTimerUI();
    showToast("対話タイマーを " + Math.round(state.dialogDurationSec / 60) + "分 に設定しました");
  }

  function updateTimerUI() {
    if (!manifest) return;
    const s = slides[state.slideIdx];
    if (!s) return;

    const disp = document.getElementById("timerDisplay");
    const rem = document.getElementById("timerRemain");
    const st = document.getElementById("paceStatus");
    const playhead = document.getElementById("tlPlayhead");
    const slideFill = document.getElementById("slidePaceFill");
    const slideLbl = document.getElementById("slidePaceLabel");
    const beatHint = document.getElementById("beatPaceHint");
    const beatBar = document.getElementById("activeBeatBar");
    const pTimerBadge = document.getElementById("prompterTimerBadge");
    const pPaceTag = document.getElementById("prompterPaceTag");
    const dialogDurRow = document.getElementById("dialogDurRow");

    document.querySelectorAll("[data-timer-phase]").forEach(btn => {
      btn.classList.toggle("active", btn.dataset.timerPhase === state.timerPhase);
    });
    if (dialogDurRow) {
      dialogDurRow.style.display = state.timerPhase === "dialog" ? "flex" : "none";
      dialogDurRow.querySelectorAll("[data-dialog-sec]").forEach(btn => {
        btn.classList.toggle("active", Number(btn.dataset.dialogSec) === state.dialogDurationSec);
      });
    }

    document.getElementById("btnTimerToggle").textContent = state.timerRunning ? "一時停止 (T)" : "開始 (T)";
    disp.classList.remove("warn", "over");

    if (state.timerPhase === "dialog") {
      const remainFloat = state.dialogDurationSec - state.dialogTimerSec;
      const remainInt = Math.ceil(remainFloat);
      const isOver = state.dialogTimerSec >= state.dialogDurationSec;
      const is1m = !isOver && remainInt <= 60 && (state.timerRunning || state.dialogTimerSec > 0);
      const is2m = !isOver && !is1m && remainInt <= 120 && (state.timerRunning || state.dialogTimerSec > 0);

      disp.textContent = isOver ? "+" + fmtSec(state.dialogTimerSec - state.dialogDurationSec) : fmtSec(Math.max(0, remainInt));
      rem.textContent = isOver
        ? "対話 時間超過（設定 " + fmtShort(state.dialogDurationSec) + "）"
        : "対話 残り時間（設定 " + fmtShort(state.dialogDurationSec) + "・無音通知）";
      if (isOver) disp.classList.add("over");
      else if (is1m || is2m) disp.classList.add("warn");

      if (playhead) {
        playhead.style.left = Math.min(100, (state.dialogTimerSec / Math.max(1, state.dialogDurationSec)) * 100) + "%";
      }

      document.body.classList.toggle("timer-edge-over", isOver);
      document.body.classList.toggle("timer-edge-dialog-1m", is1m);
      document.body.classList.toggle("timer-edge-warn", is2m);

      let pTagCls = "ok";
      let pTagTxt = "対話中";
      if (state.dialogTimerSec === 0 && !state.timerRunning) {
        st.innerHTML = '<span class="pace-tag ok">対話待機</span><span>開始 (T) で残り2分・1分に枠が無音で光ります</span>';
        pTagTxt = "対話待機";
      } else if (isOver) {
        st.innerHTML = '<span class="pace-tag over">! 対話終了</span><span>結びの一言へ進んでください</span>';
        pTagCls = "over"; pTagTxt = "対話終了";
      } else if (is1m) {
        st.innerHTML = '<span class="pace-tag over">▲ 残り1分</span><span>まとめに入ってください（無音警告）</span>';
        pTagCls = "over"; pTagTxt = "残り1分";
      } else if (is2m) {
        st.innerHTML = '<span class="pace-tag warn">! 残り2分</span><span>終盤です（無音警告）</span>';
        pTagCls = "warn"; pTagTxt = "残り2分";
      } else {
        st.innerHTML = '<span class="pace-tag ok">● 対話進行中</span><span>残り ' + fmtSec(remainInt) + '</span>';
      }
      if (pTimerBadge) pTimerBadge.textContent = "対話 " + disp.textContent;
      if (pPaceTag) { pPaceTag.className = "pace-tag " + pTagCls; pPaceTag.textContent = pTagTxt; }
      return;
    }

    document.body.classList.remove("timer-edge-dialog-1m");
    const TARGET = manifest.targetDurationSec;
    const warnAt = TARGET - manifest.warnBeforeSec;
    const slideDur = Math.max(1, s.endSec - s.startSec);
    const beatDur = getBeatTargetSec(s, state.beatIdx);

    const secInt = Math.floor(state.timerSec);
    disp.textContent = fmtSec(secInt);
    const winTxt = "（目安 " + fmtShort(s.startSec) + "〜" + fmtShort(s.endSec) + "）";

    if (secInt >= TARGET) {
      disp.classList.add("over");
      rem.textContent = "超過 +" + fmtSec(secInt - TARGET) + winTxt;
    } else if (secInt >= warnAt) {
      disp.classList.add("warn");
      rem.textContent = "残り " + fmtSec(TARGET - secInt) + winTxt;
    } else {
      rem.textContent = "残り " + fmtSec(TARGET - secInt) + winTxt;
    }

    if (playhead) {
      playhead.style.left = Math.min(100, (state.timerSec / TARGET) * 100) + "%";
    }

    const slidePct = Math.min(100, (state.slideElapsed / slideDur) * 100);
    if (slideFill) {
      slideFill.style.width = slidePct + "%";
      slideFill.classList.toggle("over", state.slideElapsed > slideDur);
      slideFill.classList.toggle("warn", state.slideElapsed <= slideDur && slidePct >= 80);
    }
    if (slideLbl) {
      slideLbl.textContent = "現在スライド：" + fmtSec(state.slideElapsed) + " / 目安 " + fmtSec(slideDur);
    }

    const beatPct = Math.min(100, (state.beatElapsed / beatDur) * 100);
    if (beatBar) {
      beatBar.style.width = beatPct + "%";
      beatBar.style.opacity = beatPct > 0.2 ? "1" : "0";
      beatBar.classList.toggle("over", state.beatElapsed > beatDur);
      beatBar.classList.toggle("warn", state.beatElapsed <= beatDur && beatPct >= 82);
    }
    if (beatHint) {
      if (!state.timerRunning && state.timerSec === 0) {
        beatHint.textContent = "Tキーで各ステップ目安バーが動きます";
        beatHint.style.color = "var(--ink-muted)";
      } else if (state.beatElapsed > beatDur) {
        beatHint.textContent = "次ステップへ進む目安 →（+" + Math.floor(state.beatElapsed - beatDur) + "秒）";
        beatHint.style.color = "var(--red)";
      } else if (beatPct >= 82) {
        beatHint.textContent = "そろそろ次ステップ（残り " + Math.max(0, Math.ceil(beatDur - state.beatElapsed)) + "秒）";
        beatHint.style.color = "var(--yellow-ink)";
      } else {
        beatHint.textContent = "現ステップ目安 " + Math.floor(state.beatElapsed) + " / " + beatDur + "秒";
        beatHint.style.color = "var(--blue)";
      }
    }

    if (pTimerBadge) pTimerBadge.textContent = disp.textContent + " / 残り " + fmtSec(Math.max(0, TARGET - secInt));

    if (state.timerSec === 0 && !state.timerRunning) {
      document.body.classList.remove("timer-edge-warn", "timer-edge-over");
      st.innerHTML = '<span class="pace-tag ok">待機中</span><span>Tキーまたは開始で全体・スライド・ステップ目安が連動</span>';
      if (pPaceTag) { pPaceTag.className = "pace-tag ok"; pPaceTag.textContent = "待機中"; }
      return;
    }

    const isOverTotal = secInt >= TARGET;
    const isWarnTotal = !isOverTotal && secInt >= warnAt;
    document.body.classList.toggle("timer-edge-over", isOverTotal);
    document.body.classList.toggle("timer-edge-warn", isWarnTotal);

    if (secInt > TARGET + 15) {
      st.innerHTML = '<span class="pace-tag over">! 目標超過 +' + fmtSec(secInt - TARGET) + '</span><span>結びへ進んでください</span>';
      if (pPaceTag) { pPaceTag.className = "pace-tag over"; pPaceTag.textContent = "超過 +" + fmtSec(secInt - TARGET); }
    } else if (secInt >= TARGET) {
      st.innerHTML = '<span class="pace-tag over">! 目標時間到達 +' + fmtSec(secInt - TARGET) + '</span><span>まとめに入ってください</span>';
      if (pPaceTag) { pPaceTag.className = "pace-tag over"; pPaceTag.textContent = "到達 +" + fmtSec(secInt - TARGET); }
    } else if (secInt > s.endSec + 10) {
      st.innerHTML = '<span class="pace-tag over">▲ +' + fmtSec(secInt - s.endSec) + ' 押し</span><span>全体予定より遅れ気味</span>';
      if (pPaceTag) { pPaceTag.className = "pace-tag over"; pPaceTag.textContent = "+" + fmtSec(secInt - s.endSec) + " 押し"; }
    } else if (secInt < s.startSec - 10) {
      st.innerHTML = '<span class="pace-tag ahead">▼ -' + fmtSec(s.startSec - secInt) + ' 巻き</span><span>全体予定より早め</span>';
      if (pPaceTag) { pPaceTag.className = "pace-tag ahead"; pPaceTag.textContent = "-" + fmtSec(s.startSec - secInt) + " 巻き"; }
    } else if (isWarnTotal) {
      st.innerHTML = '<span class="pace-tag warn">! 残り ' + fmtSec(TARGET - secInt) + '</span><span>終盤です・予定ペース内</span>';
      if (pPaceTag) { pPaceTag.className = "pace-tag warn"; pPaceTag.textContent = "残り " + fmtSec(TARGET - secInt); }
    } else {
      st.innerHTML = '<span class="pace-tag ok">● 順調</span><span>目安ペース内（' + fmtShort(s.startSec) + '〜' + fmtShort(s.endSec) + '）</span>';
      if (pPaceTag) { pPaceTag.className = "pace-tag ok"; pPaceTag.textContent = "順調"; }
    }
  }

  function toggleTimer() {
    if (state.timerRunning) {
      clearInterval(timerHandle);
      timerHandle = null;
      state.timerRunning = false;
    } else {
      clearInterval(timerHandle);
      state.timerRunning = true;
      let lastTs = performance.now();
      timerHandle = setInterval(() => {
        const now = performance.now();
        const dt = (now - lastTs) / 1000;
        lastTs = now;
        if (state.timerPhase === "dialog") {
          state.dialogTimerSec += dt;
        } else {
          state.timerSec += dt;
          state.slideElapsed += dt;
          state.beatElapsed += dt;
        }
        updateTimerUI();
      }, 100);
    }
    updateTimerUI();
    if (window.PresenterAudio) window.PresenterAudio.updateAudioDockUI();
  }

  function resetTimer() {
    clearInterval(timerHandle);
    timerHandle = null;
    state.timerRunning = false;
    if (state.timerPhase === "dialog") {
      state.dialogTimerSec = 0;
    } else {
      state.timerSec = 0;
      state.slideElapsed = 0;
      state.beatElapsed = 0;
    }
    updateTimerUI();
    if (window.PresenterAudio) window.PresenterAudio.updateAudioDockUI();
  }

  function updateReflectBadges() {
    const openCount = reflections.filter(r => !r.resolved).length;
    const tabBadge = document.getElementById("refTabBadge");
    if (tabBadge) {
      tabBadge.textContent = String(openCount);
      tabBadge.style.display = openCount > 0 ? "inline-flex" : "none";
    }
    const s = slides[state.slideIdx];
    const lbl = document.getElementById("refTargetLabel");
    if (lbl && s) {
      const deckSuffix = manifest && manifest.decks.length > 1 ? "（" + getDeckLabel(state.deck) + "）" : "";
      lbl.textContent = "リフレクション対象：SLIDE " + String(s.id).padStart(2, "0") + "・Step " + (state.beatIdx + 1) + deckSuffix;
    }
  }

  function addReflection(text, catOverride) {
    const s = slides[state.slideIdx];
    if (!s) return;
    const b = s.beats[state.beatIdx];
    const clean = (text || "").trim();
    if (!clean) return;
    const item = {
      id: "ref_" + Date.now() + "_" + Math.random().toString(36).slice(2, 6),
      slideId: s.id,
      slideIdx: state.slideIdx,
      beatIdx: state.beatIdx,
      beatLabel: b ? b.label : "",
      deck: state.deck,
      cat: catOverride || refState.cat,
      text: clean,
      timeSec: state.timerSec > 0 ? Math.floor(state.timerSec) : null,
      resolved: false,
      createdAt: Date.now()
    };
    reflections.push(item);
    saveReflections();
    updateReflectBadges();
    renderStudio();
    if (state.tab === "reflect") renderReflectionsView();
    showToast("SLIDE " + String(s.id).padStart(2, "0") + "・Step " + (state.beatIdx + 1) + " に記録しました");
  }

  function toggleResolveRef(id) {
    const it = reflections.find(r => r.id === id);
    if (!it) return;
    it.resolved = !it.resolved;
    saveReflections();
    updateReflectBadges();
    renderStudio();
    if (state.tab === "reflect") renderReflectionsView();
  }

  function deleteRef(id) {
    reflections = reflections.filter(r => r.id !== id);
    saveReflections();
    updateReflectBadges();
    renderStudio();
    if (state.tab === "reflect") renderReflectionsView();
  }

  function copyReflectionsPrompt() {
    const open = reflections.filter(r => !r.resolved).sort((a, b) => (a.slideId - b.slideId) || (a.beatIdx - b.beatIdx));
    if (open.length === 0) {
      showToast("未解決のリフレクションメモはありません");
      return;
    }
    const deckLabel = manifest && manifest.decks.length > 1 ? "（" + getDeckLabel(state.deck) + "）" : "";
    const lines = ["【" + (manifest ? manifest.title : "プレゼン") + " 修正リフレクション" + deckLabel + "】"];
    const audioTakes = window.PresenterAudio ? window.PresenterAudio.audioTakes : new Map();
    open.forEach(r => {
      const tStr = r.timeSec !== null ? " (@" + fmtSec(r.timeSec) + ")" : "";
      const audT = window.PresenterAudio ? audioTakes.get(window.PresenterAudio.audioKey(r.slideId, r.beatIdx)) : null;
      const durNote = audT ? "（実測 " + window.PresenterAudio.fmtAudioSec(audT.durationSec) + "）" : "";
      lines.push("- SLIDE " + String(r.slideId).padStart(2, "0") + " / Step " + (r.beatIdx + 1) + " [" + r.cat + "]" + tStr + durNote + "：" + r.text);
    });
    const out = lines.join("\n");
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(out).then(() => showToast("未解決メモ " + open.length + "件をコピーしました")).catch(() => fallbackCopy(out));
    } else {
      fallbackCopy(out);
    }
  }

  function renderStudio() {
    if (!slides.length) return;
    const s = slides[state.slideIdx];
    const dur = Math.max(1, s.endSec - s.startSec);

    document.getElementById("sSlideBadge").textContent = "SLIDE " + String(s.id).padStart(2, "0") + " / " + slides.length;
    document.getElementById("sStepBadge").textContent = "Step " + (state.beatIdx + 1) + " / " + s.beats.length;
    document.getElementById("sBlockBadge").textContent = s.block;
    document.getElementById("sTimeBadge").textContent = fmtShort(s.startSec) + "〜" + fmtShort(s.endSec) + "（" + dur + "秒）";
    document.getElementById("sSlideTitle").textContent = s.title;
    document.getElementById("projStatus").textContent =
      String(s.id).padStart(2, "0") + "/" + slides.length + " ・ Step " + (state.beatIdx + 1) + "/" + s.beats.length;

    // Slide strip
    const strip = document.getElementById("slideStrip");
    strip.style.setProperty("--slide-cols", String(Math.min(Math.max(slides.length, 1), 16)));
    strip.innerHTML = "";
    const audioTakes = window.PresenterAudio ? window.PresenterAudio.audioTakes : new Map();
    slides.forEach((sl, idx) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "slide-pill" + (sl.isMa ? " is-ma" : "") + (idx === state.slideIdx ? " active" : "");
      b.textContent = String(sl.id).padStart(2, "0");
      b.title = sl.title;
      const openOnSlide = reflections.filter(r => r.slideId === sl.id && !r.resolved).length;
      if (openOnSlide > 0) {
        const dot = document.createElement("span");
        dot.className = "pill-ref-dot";
        dot.textContent = String(openOnSlide);
        b.appendChild(dot);
      }
      if (window.PresenterAudio && sl.beats.some((_, bi) => audioTakes.has(window.PresenterAudio.audioKey(sl.id, bi)))) {
        const adot = document.createElement("span");
        adot.className = "pill-audio-dot";
        adot.title = "録音あり";
        b.appendChild(adot);
      }
      b.addEventListener("click", () => {
        state.slideIdx = idx;
        state.beatIdx = 0;
        state.slideElapsed = 0;
        state.beatElapsed = 0;
        renderStudio();
      });
      strip.appendChild(b);
    });

    // Step chips
    const chips = document.getElementById("sStepChips");
    chips.innerHTML = "";
    s.beats.forEach((b, idx) => {
      const c = document.createElement("button");
      c.type = "button";
      c.className = "step-chip" + (idx === state.beatIdx ? " current" : idx < state.beatIdx ? " done" : "");
      c.textContent = (idx + 1) + ". " + b.label;
      const stepTake = window.PresenterAudio ? audioTakes.get(window.PresenterAudio.audioKey(s.id, idx)) : null;
      if (stepTake) {
        const tag = document.createElement("span");
        tag.className = "step-audio-tag";
        tag.textContent = "♪" + Math.round(stepTake.durationSec) + "s";
        c.appendChild(tag);
      }
      c.addEventListener("click", () => {
        state.beatIdx = idx;
        state.beatElapsed = 0;
        renderStudio();
      });
      chips.appendChild(c);
    });

    // Quick note box (generic replacement for domain explainer)
    const kBtn = document.getElementById("btnQuickNoteToggle");
    const kSlot = document.getElementById("quickNoteSlot");
    if (manifest && manifest.quickNote) {
      const showQuick = state.showQuickNote || !!s.showQuickNote;
      if (kBtn) kBtn.classList.toggle("active", state.showQuickNote);
      if (showQuick) {
        kSlot.innerHTML =
          '<div class="quick-note-box">' +
            '<b>' + escapeHtml(manifest.quickNote.title) + '</b>：' + escapeHtml(manifest.quickNote.body) +
          '</div>';
      } else {
        kSlot.innerHTML = "";
      }
    } else if (kSlot) {
      kSlot.innerHTML = "";
    }

    // Beat cards
    const list = document.getElementById("sBeatList");
    list.innerHTML = "";
    let activeEl = null;
    s.beats.forEach((b, idx) => {
      const card = document.createElement("div");
      const toneCls = b.tone ? (b.tone.type === "deep" ? " has-tone-deep" : " has-tone-bright") : "";
      card.className = "beat-card" + toneCls + (idx === state.beatIdx ? " active" : idx < state.beatIdx ? " past" : "");
      if (idx === state.beatIdx) activeEl = card;
      card.addEventListener("click", (e) => {
        if (e.target.tagName === "TEXTAREA") return;
        if (state.beatIdx !== idx) {
          state.beatIdx = idx;
          renderStudio();
        }
      });

      const head = document.createElement("div");
      head.className = "beat-head";
      const bDur = getBeatTargetSec(s, idx);
      const pauseHtml = b.pause ? '<span class="pause-pill">' + escapeHtml(b.pause) + '</span>' : '';
      const cueHtml = b.cue ? '<span class="beat-cue">' + escapeHtml(b.cue) + '</span>' : '';
      head.innerHTML =
        '<span class="beat-tag"><span class="step-num">Step ' + (idx + 1) + '</span>' + escapeHtml(b.label) + '</span>' +
        '<span style="display:inline-flex;align-items:center;gap:5px;flex-wrap:wrap;justify-content:flex-end;">' + pauseHtml + '<span class="beat-sec-pill" data-beat-sec="' + idx + '">目安 ' + bDur + '秒</span>' + cueHtml + '</span>';
      card.appendChild(head);

      if (b.tone && b.tone.text) {
        const tb = document.createElement("div");
        const isDeep = b.tone.type === "deep";
        tb.className = "tone-banner " + (isDeep ? "tone-deep" : "tone-bright");
        tb.innerHTML = '<span class="tone-badge-mini">' + (isDeep ? '感情トーン' : '声のトーン') + '</span><span>' + escapeHtml(b.tone.text) + '</span>';
        card.appendChild(tb);
      }

      if (state.editMode) {
        const ta = document.createElement("textarea");
        ta.className = "beat-editor";
        ta.value = getBeatText(b);
        ta.addEventListener("input", () => {
          setBeatText(b, ta.value);
          saveEdits();
          updateScriptPaceMeta(s);
        });
        card.appendChild(ta);
      } else {
        const p = document.createElement("div");
        p.className = "beat-text";
        p.innerHTML = highlightQuotes(getBeatText(b));
        card.appendChild(p);
      }
      if (idx === state.beatIdx) {
        const bar = document.createElement("div");
        bar.className = "beat-pace-bar";
        bar.id = "activeBeatBar";
        card.appendChild(bar);
      }
      const beatRefs = reflections.filter(r => r.slideId === s.id && r.beatIdx === idx);
      if (beatRefs.length > 0) {
        const rList = document.createElement("div");
        rList.className = "beat-ref-list";
        beatRefs.forEach(r => {
          const row = document.createElement("div");
          row.className = "beat-ref-item" + (r.resolved ? " resolved" : "");
          const txtWrap = document.createElement("div");
          txtWrap.innerHTML = '<span class="beat-ref-cat">' + escapeHtml(r.cat) + '</span>' + escapeHtml(r.text);
          const acts = document.createElement("div");
          acts.className = "beat-ref-actions";
          const bOk = document.createElement("button");
          bOk.type = "button";
          bOk.className = "beat-ref-act";
          bOk.textContent = r.resolved ? "戻す" : "✓";
          bOk.title = r.resolved ? "未解決に戻す" : "解決済みにする";
          bOk.addEventListener("click", (ev) => { ev.stopPropagation(); toggleResolveRef(r.id); });
          const bDel = document.createElement("button");
          bDel.type = "button";
          bDel.className = "beat-ref-act";
          bDel.textContent = "×";
          bDel.title = "メモを削除";
          bDel.addEventListener("click", (ev) => { ev.stopPropagation(); deleteRef(r.id); });
          acts.appendChild(bOk);
          acts.appendChild(bDel);
          row.appendChild(txtWrap);
          row.appendChild(acts);
          rList.appendChild(row);
        });
        card.appendChild(rList);
      }
      list.appendChild(card);
    });

    updateReflectBadges();
    renderTimeline();

    if (activeEl && !state.editMode) {
      activeEl.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }

    const nextSlide = slides[state.slideIdx + 1];
    if (nextSlide) {
      document.getElementById("sNextTitle").textContent = "SLIDE " + String(nextSlide.id).padStart(2, "0") + "｜" + nextSlide.title;
      document.getElementById("sNextLine").textContent = "入り：「" + getBeatText(nextSlide.beats[0]).split("\n")[0] + "」";
    } else {
      document.getElementById("sNextTitle").textContent = "発表終了 → 対話Q&Aへ";
      document.getElementById("sNextLine").textContent = "一礼して拍手を受け、上部の「対話Q&A」タブへ切り替えられます。";
    }

    if (window.PresenterAudio) {
      window.PresenterAudio.handleStepChangeWhileRecording();
      window.PresenterAudio.updateAudioDockUI();
    }
    updateScriptPaceMeta(s);
    updatePrompterBar();
    updateTimerUI();
    syncFrames("sync");
  }

  function renderFullScript() {
    if (!manifest) return;
    const totalChars = slides.reduce((a, s) => a + s.beats.reduce((x, b) => x + getBeatText(b).replace(/\s+/g, "").length, 0), 0);
    const fullHeading = document.getElementById("fullHeading");
    if (fullHeading) fullHeading.textContent = "全" + slides.length + "スライド トークスクリプト一覧";
    document.getElementById("fullMetaSub").textContent =
      "全" + slides.length + "スライド合計 " + totalChars + "字（ゆったり300字/分目安 約" + (totalChars / 300).toFixed(1) + "分／目標 " + fmtShort(manifest.targetDurationSec) + "）";

    const wrap = document.getElementById("fullScriptContainer");
    wrap.innerHTML = "";
    slides.forEach((s, sIdx) => {
      const card = document.createElement("article");
      card.className = "card full-slide-card";
      const paceInfo = calcScriptPaceInfo(s);
      const paceBadge = paceInfo.isOver
        ? '<span class="pace-tag over" title="300字/分基準で設定時間を超過">▲ 推定 ' + fmtSec(paceInfo.estSec) + ' / 目安 ' + fmtSec(paceInfo.slideDur) + '</span>'
        : '<span class="badge badge-neutral">推定 ' + fmtSec(paceInfo.estSec) + '（' + paceInfo.chars + '字）</span>';
      let html =
        '<div class="full-slide-head">' +
          '<div><span class="badge badge-blue" style="margin-right:8px;">SLIDE ' + String(s.id).padStart(2, "0") + '</span><span style="font-size:15.5px;font-weight:800;">' + escapeHtml(s.title) + '</span></div>' +
          '<div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">' + paceBadge + '<span class="badge badge-yellow">' + fmtShort(s.startSec) + '〜' + fmtShort(s.endSec) + '</span></div>' +
        '</div>';
      s.beats.forEach((b, bIdx) => {
        html +=
          '<div class="full-beat-row">' +
            '<div class="full-beat-meta">Step ' + (bIdx + 1) + '：' + escapeHtml(b.label) + (b.cue ? '　｜　' + escapeHtml(b.cue) : '') + '</div>' +
            '<div class="full-beat-txt">' + highlightQuotes(getBeatText(b)).replace(/\n/g, "<br>") + '</div>' +
          '</div>';
      });
      card.innerHTML = html;
      card.addEventListener("dblclick", () => {
        state.slideIdx = sIdx;
        state.beatIdx = 0;
        switchTab("studio");
      });
      wrap.appendChild(card);
    });
  }

  function renderQA() {
    const wrap = document.getElementById("qaContainer");
    if (!wrap) return;
    wrap.innerHTML = "";
    const items = (manifest && manifest.qa && manifest.qa.items) ? manifest.qa.items : [];
    if (items.length === 0) {
      wrap.innerHTML = '<div class="card qa-card" style="text-align:center;color:var(--ink-sub);">登録された Q&amp;A はありません（AI作成またはファイル読込時に追加できます）。</div>';
      return;
    }
    const q = state.qaQuery.trim().toLowerCase();
    const filtered = items.filter(item => {
      if (!q) return true;
      return (item.q + " " + item.accept + " " + item.fact + " " + item.think + " " + item.tags.join(" ")).toLowerCase().includes(q);
    });
    if (!filtered.length) {
      wrap.innerHTML = '<div class="card qa-card" style="text-align:center;color:var(--ink-sub);">該当するQ&amp;Aがありません。</div>';
      return;
    }
    filtered.forEach((item, idx) => {
      const card = document.createElement("article");
      card.className = "card qa-card";
      card.innerHTML =
        '<div class="qa-q"><span class="qa-q-badge">Q' + (idx + 1) + '</span><span>' + escapeHtml(item.q) + '</span></div>' +
        '<div class="qa-part"><span class="qa-part-label lbl-accept">1. 受け止める</span>' + escapeHtml(item.accept) + '</div>' +
        '<div class="qa-part"><span class="qa-part-label lbl-fact">2. 具体で返す</span>' + escapeHtml(item.fact) + '</div>' +
        '<div class="qa-part"><span class="qa-part-label lbl-think">3. 考えを足す</span>' + escapeHtml(item.think) + '</div>';
      wrap.appendChild(card);
    });
  }

  function renderReflectionsView() {
    if (window.PresenterAudio) window.PresenterAudio.updateRefAudioReviewBar();
    const wrap = document.getElementById("reflectListContainer");
    const sum = document.getElementById("refSummaryText");
    if (!wrap) return;
    const openCnt = reflections.filter(r => !r.resolved).length;
    const resCnt = reflections.length - openCnt;
    if (sum) sum.textContent = "未解決 " + openCnt + "件 / 解決済み " + resCnt + "件（SLIDEボタンで該当箇所へジャンプ）";

    const list = reflections
      .filter(r => {
        if (refState.statusFilter === "open" && r.resolved) return false;
        if (refState.statusFilter === "resolved" && !r.resolved) return false;
        if (refState.catFilter !== "all" && r.cat !== refState.catFilter) return false;
        return true;
      })
      .sort((a, b) => (a.slideId - b.slideId) || (a.beatIdx - b.beatIdx) || (a.createdAt - b.createdAt));

    wrap.innerHTML = "";
    if (list.length === 0) {
      wrap.innerHTML = '<div class="ref-empty">該当するリフレクションメモはありません。<br>発表者UIで練習しながら <strong>Bキー（要確認フラグ）</strong> または <strong>Mキー（メモ入力）</strong> を押すと、該当スライド・ステップに自動で紐づいて記録されます。</div>';
      return;
    }

    const audioTakes = window.PresenterAudio ? window.PresenterAudio.audioTakes : new Map();
    list.forEach(r => {
      const card = document.createElement("div");
      card.className = "ref-card" + (r.resolved ? " resolved" : "");
      const head = document.createElement("div");
      head.className = "ref-card-head";

      const left = document.createElement("div");
      left.style.display = "flex";
      left.style.alignItems = "center";
      left.style.gap = "7px";
      left.style.flexWrap = "wrap";

      const jumpBtn = document.createElement("button");
      jumpBtn.type = "button";
      jumpBtn.className = "ref-jump-btn";
      jumpBtn.textContent = "SLIDE " + String(r.slideId).padStart(2, "0") + " / Step " + (r.beatIdx + 1) + " へ移動";
      jumpBtn.addEventListener("click", () => {
        const sIdx = Math.max(0, Math.min(slides.length - 1, r.slideId - 1));
        const bIdx = Math.max(0, Math.min(slides[sIdx].beats.length - 1, r.beatIdx));
        state.slideIdx = sIdx;
        state.beatIdx = bIdx;
        state.slideElapsed = 0;
        state.beatElapsed = 0;
        switchTab("studio");
      });
      left.appendChild(jumpBtn);

      const catEl = document.createElement("span");
      catEl.className = "beat-ref-cat";
      catEl.textContent = r.cat;
      left.appendChild(catEl);

      const cardAudioKey = window.PresenterAudio ? window.PresenterAudio.audioKey(r.slideId, r.beatIdx) : "";
      const cardTake = cardAudioKey ? audioTakes.get(cardAudioKey) : null;
      if (cardTake && window.PresenterAudio) {
        const playInline = document.createElement("button");
        playInline.type = "button";
        const isPlayingThis = window.PresenterAudio.partAudioPlayer && !window.PresenterAudio.partAudioPlayer.paused &&
          false;
        playInline.className = "aud-btn play-btn";
        playInline.textContent = "▶ 録音再生 (" + window.PresenterAudio.fmtAudioSec(cardTake.durationSec) + ")";
        playInline.addEventListener("click", () => {
          window.PresenterAudio.playTakeByKey(cardAudioKey);
          renderReflectionsView();
        });
        left.appendChild(playInline);
      }

      if (r.timeSec !== null) {
        const tm = document.createElement("span");
        tm.style.fontSize = "11.5px";
        tm.style.color = "var(--ink-muted)";
        tm.textContent = "@" + fmtSec(r.timeSec);
        left.appendChild(tm);
      }

      const right = document.createElement("div");
      right.className = "beat-ref-actions";

      const resBtn = document.createElement("button");
      resBtn.type = "button";
      resBtn.className = "beat-ref-act";
      resBtn.textContent = r.resolved ? "未解決に戻す" : "✓ 解決済み";
      resBtn.addEventListener("click", () => toggleResolveRef(r.id));
      right.appendChild(resBtn);

      const delBtn = document.createElement("button");
      delBtn.type = "button";
      delBtn.className = "beat-ref-act";
      delBtn.textContent = "削除";
      delBtn.addEventListener("click", () => deleteRef(r.id));
      right.appendChild(delBtn);

      head.appendChild(left);
      head.appendChild(right);
      card.appendChild(head);

      const body = document.createElement("div");
      body.style.fontSize = "14px";
      body.style.fontWeight = "600";
      body.style.lineHeight = "1.6";
      body.textContent = r.text;
      card.appendChild(body);

      if (r.beatLabel) {
        const meta = document.createElement("div");
        meta.style.fontSize = "11.5px";
        meta.style.color = "var(--ink-muted)";
        const dkTxt = manifest && manifest.decks.length > 1 ? "（" + getDeckLabel(r.deck) + "）" : "";
        meta.textContent = "ステップ：" + r.beatLabel + dkTxt;
        card.appendChild(meta);
      }
      wrap.appendChild(card);
    });
  }

  function syncTopbarHeight() {
    const tb = document.querySelector(".topbar");
    if (!tb) return;
    const h = Math.ceil(tb.getBoundingClientRect().height);
    if (h > 0) document.documentElement.style.setProperty("--topbar-h", h + "px");
  }

  function switchTab(tab) {
    state.tab = tab;
    document.querySelectorAll("[data-tab]").forEach(btn => btn.classList.toggle("active", btn.dataset.tab === tab));
    document.querySelectorAll(".view").forEach(v => v.classList.remove("active"));
    document.getElementById("view-" + tab).classList.add("active");
    syncTopbarHeight();
    if (tab === "full") renderFullScript();
    if (tab === "qa") renderQA();
    if (tab === "reflect") renderReflectionsView();
    if (tab === "studio" || tab === "project") {
      renderStudio();
      setTimeout(() => syncFrames("sync"), 60);
    }
  }

  function stepNext() {
    const s = slides[state.slideIdx];
    if (!s) return;
    if (state.beatIdx < s.beats.length - 1) {
      state.beatIdx++;
      state.beatElapsed = 0;
      renderStudio();
    } else if (state.slideIdx < slides.length - 1) {
      state.slideIdx++;
      state.beatIdx = 0;
      state.slideElapsed = 0;
      state.beatElapsed = 0;
      renderStudio();
    } else {
      showToast("最終ステップです（対話Q&Aタブへ切替可能）");
    }
  }

  function stepPrev() {
    if (state.beatIdx > 0) {
      state.beatIdx--;
      state.beatElapsed = 0;
      renderStudio();
    } else if (state.slideIdx > 0) {
      state.slideIdx--;
      state.beatIdx = slides[state.slideIdx].beats.length - 1;
      state.slideElapsed = 0;
      state.beatElapsed = 0;
      renderStudio();
    }
  }

  function slideNext() {
    if (state.slideIdx < slides.length - 1) {
      state.slideIdx++;
      state.beatIdx = 0;
      state.slideElapsed = 0;
      state.beatElapsed = 0;
      renderStudio();
    } else {
      switchTab("qa");
    }
  }

  function slidePrev() {
    if (state.slideIdx > 0) {
      state.slideIdx--;
      state.beatIdx = 0;
      state.slideElapsed = 0;
      state.beatElapsed = 0;
      renderStudio();
    }
  }

  function copyFullText() {
    const lines = [];
    slides.forEach(s => {
      lines.push("【Slide " + String(s.id).padStart(2, "0") + "】" + s.title + "（" + fmtShort(s.startSec) + "〜" + fmtShort(s.endSec) + "）");
      s.beats.forEach((b, i) => { lines.push("[Step " + (i + 1) + "：" + b.label + "]"); lines.push(getBeatText(b)); });
      lines.push("");
    });
    const text = lines.join("\n");
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(() => showToast("台本全文をコピーしました")).catch(() => fallbackCopy(text));
    } else {
      fallbackCopy(text);
    }
  }

  function copyTextToClipboard(text, successMsg) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(() => showToast(successMsg)).catch(() => fallbackCopy(text, successMsg));
    } else {
      fallbackCopy(text, successMsg);
    }
  }

  function fallbackCopy(text, successMsg = "コピーしました") {
    const ta = document.createElement("textarea");
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand("copy"); showToast(successMsg); } catch (e) {}
    document.body.removeChild(ta);
  }

  function copyAiRevisionPrompt() {
    if (!manifest || !window.PresenterAiBuilder) return;
    const promptText = window.PresenterAiBuilder.buildAiRevisionPrompt({
      title: manifest.title,
      slides,
      reflections
    });
    copyTextToClipboard(promptText, "AI修正用プロンプトをコピーしました");
  }

  function saveCurrentPresenterFile() {
    if (!manifest || !window.PresenterProjectLoader || !window.PresenterAudio) return;
    const jsonText = window.PresenterProjectLoader.buildPortableBundle(manifest, deckHtmlMap, slides);
    const blob = new Blob([jsonText], { type: "application/json" });
    const fname = manifest.exportPrefix + ".presenter.json";
    window.PresenterAudio.triggerBlobDownload(blob, fname);
    if (window.PresenterProjectStore) {
      window.PresenterProjectStore.saveRecentProject({
        manifest: { ...manifest, slides },
        deckHtmlMap,
        sourceLabel: state.sourceLabel || "ファイル保存"
      }).then(renderRecentProjectsList);
    }
    showToast(fname + " を保存しました");
  }

  function switchModalTab(tabName) {
    document.querySelectorAll("[data-modal-tab]").forEach(btn => {
      btn.classList.toggle("active", btn.dataset.modalTab === tabName);
    });
    document.querySelectorAll(".modal-panel").forEach(p => {
      p.classList.toggle("active", p.id === "modalPanel-" + tabName);
    });
    setProjectModalError("");
  }

  async function renderRecentProjectsList() {
    const wrap = document.getElementById("recentProjectsList");
    if (!wrap || !window.PresenterProjectStore) return;
    const list = await window.PresenterProjectStore.listRecentProjects();
    wrap.innerHTML = "";
    if (list.length === 0) {
      wrap.innerHTML = '<p style="font-size:12px;color:var(--ink-muted);">まだ履歴はありません（AI・画像から作成したりファイル保存するとここに表示されます）。</p>';
      return;
    }
    list.forEach(rec => {
      const row = document.createElement("div");
      row.className = "recent-row";
      const d = new Date(rec.updatedAt || Date.now());
      const dateStr = (d.getMonth() + 1) + "/" + d.getDate() + " " + String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0");
      row.innerHTML =
        '<div style="min-width:0;flex:1;">' +
          '<div class="recent-title">' + escapeHtml(rec.title) + '</div>' +
          '<div class="recent-meta">' + escapeHtml(rec.slideCount + "スライド・目標 " + fmtShort(rec.targetDurationSec) + "・" + dateStr) + '</div>' +
        '</div>' +
        '<div class="btn-group">' +
          '<button type="button" class="btn-secondary" data-recent-open="' + escapeHtml(rec.id) + '">開く</button>' +
          '<button type="button" class="ref-btn-sm" data-recent-del="' + escapeHtml(rec.id) + '">削除</button>' +
        '</div>';
      row.querySelector("[data-recent-open]").addEventListener("click", () => {
        applyLoadedProject({
          manifest: window.PresenterProjectLoader.validateManifest(rec.manifest),
          deckHtmlMap: rec.deckHtmlMap,
          sourceLabel: rec.sourceLabel || "最近の履歴"
        });
        closeActiveModal();
        showToast("履歴から読み込みました：" + rec.title);
      });
      row.querySelector("[data-recent-del]").addEventListener("click", async () => {
        await window.PresenterProjectStore.deleteRecentProject(rec.id);
        renderRecentProjectsList();
      });
      wrap.appendChild(row);
    });
  }

  function renderImageDeckList() {
    const wrap = document.getElementById("imgDeckList");
    const btnCreate = document.getElementById("btnCreateFromImages");
    const btnClear = document.getElementById("btnClearImages");
    if (!wrap) return;
    wrap.innerHTML = "";
    if (btnCreate) btnCreate.disabled = imageItems.length === 0;
    if (btnClear) btnClear.style.display = imageItems.length > 0 ? "inline-flex" : "none";

    imageItems.forEach((item, idx) => {
      const row = document.createElement("div");
      row.className = "img-deck-row";
      row.innerHTML =
        '<img class="img-thumb" src="' + item.dataUrl + '" alt="">' +
        '<div style="display:flex;flex-direction:column;gap:5px;min-width:0;">' +
          '<input type="text" class="field-input" data-img-title="' + idx + '" value="' + escapeHtml(item.title) + '" placeholder="スライド見出し" />' +
          '<input type="text" class="field-input" data-img-script="' + idx + '" value="' + escapeHtml(item.scriptText) + '" placeholder="話す台本（後からでも編集できます）" />' +
        '</div>' +
        '<div class="btn-group" style="flex-direction:column;">' +
          '<button type="button" class="ref-btn-sm" data-img-up="' + idx + '"' + (idx === 0 ? ' disabled' : '') + '>↑</button>' +
          '<button type="button" class="ref-btn-sm" data-img-down="' + idx + '"' + (idx === imageItems.length - 1 ? ' disabled' : '') + '>↓</button>' +
          '<button type="button" class="ref-btn-sm" data-img-del="' + idx + '">×</button>' +
        '</div>';

      row.querySelector("[data-img-title]").addEventListener("input", (e) => { item.title = e.target.value; });
      row.querySelector("[data-img-script]").addEventListener("input", (e) => { item.scriptText = e.target.value; });
      row.querySelector("[data-img-up]").addEventListener("click", () => {
        if (idx === 0) return;
        const tmp = imageItems[idx - 1]; imageItems[idx - 1] = imageItems[idx]; imageItems[idx] = tmp;
        renderImageDeckList();
      });
      row.querySelector("[data-img-down]").addEventListener("click", () => {
        if (idx >= imageItems.length - 1) return;
        const tmp = imageItems[idx + 1]; imageItems[idx + 1] = imageItems[idx]; imageItems[idx] = tmp;
        renderImageDeckList();
      });
      row.querySelector("[data-img-del]").addEventListener("click", () => {
        imageItems.splice(idx, 1);
        renderImageDeckList();
      });
      wrap.appendChild(row);
    });
  }

  // 5-Point Accessible Modal Helpers
  function openModal(modalEl, triggerEl) {
    if (!modalEl) return;
    lastTriggerEl = triggerEl || document.activeElement;
    activeModal = modalEl;
    modalEl.classList.add("open");
    document.body.classList.add("modal-open");
    const firstFocusable = modalEl.querySelector("button, input, [href], [tabindex]:not([tabindex='-1'])");
    if (firstFocusable) firstFocusable.focus();
  }

  function closeActiveModal() {
    if (!activeModal) return;
    activeModal.classList.remove("open");
    document.body.classList.remove("modal-open");
    const prevTrigger = lastTriggerEl;
    activeModal = null;
    lastTriggerEl = null;
    if (prevTrigger && typeof prevTrigger.focus === "function") {
      prevTrigger.focus();
    }
  }

  function handleModalFocusTrap(e) {
    if (!activeModal || e.key !== "Tab") return;
    const focusables = Array.from(activeModal.querySelectorAll("button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), summary, [href], [tabindex]:not([tabindex='-1'])"));
    if (focusables.length === 0) return;
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  }

  // Project Loader UI Helpers
  function setProjectModalError(msg) {
    const el = document.getElementById("projectLoadError");
    if (!el) return;
    if (!msg) {
      el.textContent = "";
      el.classList.remove("show");
    } else {
      el.textContent = msg;
      el.classList.add("show");
    }
  }

  async function tryLoadUrlAndActivate(url, closeModalOnSuccess = true) {
    setProjectModalError("");
    try {
      const loaded = await window.PresenterProjectLoader.loadFromUrl(url);
      applyLoadedProject(loaded);
      try {
        const nextUrl = new URL(window.location.href);
        nextUrl.searchParams.set("project", url);
        window.history.replaceState({}, "", nextUrl.toString());
      } catch (e) {}
      if (closeModalOnSuccess) closeActiveModal();
      showToast("案件を読み込みました：" + loaded.manifest.title);
    } catch (err) {
      setProjectModalError(err && err.message ? err.message : "読込中にエラーが発生しました。");
    }
  }

  async function tryLoadFilesAndActivate(fileList) {
    setProjectModalError("");
    try {
      const loaded = await window.PresenterProjectLoader.loadFromFileList(fileList);
      applyLoadedProject(loaded, { persistRecent: true });
      closeActiveModal();
      showToast("発表を読み込みました：" + loaded.manifest.title);
    } catch (err) {
      setProjectModalError(err && err.message ? err.message : "ファイル読込中にエラーが発生しました。");
    }
  }

  function checkObsReceiverMode() {
    try {
      const params = new URLSearchParams(window.location.search);
      if (params.get("mode") !== "obs") return false;
      if (manifest) document.title = manifest.obsWindowTitle;
      switchTab("project");
      setObsClean(true);
      const applyIncoming = (d) => {
        if (!d || typeof d !== "object") return;
        if (d.type === "dialog-overlay") {
          state.dialogSummaryVisible = Boolean(d.visible);
          if (d.data && typeof d.data === "object") {
            state.dialogSummary = {
              theme: String(d.data.theme || ""),
              challenge: String(d.data.challenge || ""),
              ask: String(d.data.ask || "")
            };
          }
          renderDialogSummaryOverlays();
          return;
        }
        if (d.deck && manifest && manifest.decks.some(dk => dk.id === d.deck) && d.deck !== state.deck) {
          state.deck = d.deck;
          mountDecks();
        }
        if (typeof d.slideIdx === "number") state.slideIdx = d.slideIdx;
        if (typeof d.beatIdx === "number") state.beatIdx = d.beatIdx;
        try {
          if (projectFrame && projectFrame.contentWindow) projectFrame.contentWindow.postMessage(d, "*");
        } catch (err) {}
      };
      if (obsChannel) obsChannel.onmessage = (ev) => applyIncoming(ev.data);
      window.addEventListener("storage", (ev) => {
        if (ev.key === nsKey("obs_state") && ev.newValue) {
          try { applyIncoming(JSON.parse(ev.newValue)); } catch (err) {}
        }
      });
      return true;
    } catch (e) {
      return false;
    }
  }

  function bindAllEvents() {
    studioFrame.addEventListener("load", () => syncFrames("sync"));
    projectFrame.addEventListener("load", () => syncFrames("sync"));
    window.addEventListener("message", (e) => {
      if (e.data && e.data.type === "deck-ready") syncFrames("sync");
    });

    document.querySelectorAll("[data-tab]").forEach(btn => btn.addEventListener("click", () => switchTab(btn.dataset.tab)));
    document.querySelectorAll("[data-stage-mode]").forEach(btn => {
      btn.addEventListener("click", () => setStageMode(btn.dataset.stageMode));
    });
    document.querySelectorAll("[data-timer-phase]").forEach(btn => {
      btn.addEventListener("click", () => setTimerPhase(btn.dataset.timerPhase));
    });
    document.querySelectorAll("[data-dialog-sec]").forEach(btn => {
      btn.addEventListener("click", () => setDialogDurationSec(Number(btn.dataset.dialogSec)));
    });

    const btnPrompterPrev = document.getElementById("btnPrompterPrev");
    const btnPrompterNext = document.getElementById("btnPrompterNext");
    const btnPrompterExit = document.getElementById("btnPrompterExit");
    if (btnPrompterPrev) btnPrompterPrev.addEventListener("click", stepPrev);
    if (btnPrompterNext) btnPrompterNext.addEventListener("click", stepNext);
    if (btnPrompterExit) btnPrompterExit.addEventListener("click", () => setStageMode("practice"));

    const dialogModal = document.getElementById("dialogSummaryModal");
    const openDialogSummaryModal = (triggerEl) => {
      if (!dialogModal) return;
      const tInp = document.getElementById("dsThemeInput");
      const cInp = document.getElementById("dsChallengeInput");
      const aInp = document.getElementById("dsAskInput");
      if (tInp) tInp.value = state.dialogSummary.theme || (manifest ? manifest.title.replace(/｜発表者UI$/, "") : "");
      if (cInp) cInp.value = state.dialogSummary.challenge || "";
      if (aInp) aInp.value = state.dialogSummary.ask || "";
      openModal(dialogModal, triggerEl);
    };
    const btnDsToggle = document.getElementById("btnDialogSummaryToggle");
    if (btnDsToggle && dialogModal) {
      btnDsToggle.addEventListener("click", (e) => {
        if (state.dialogSummaryVisible) {
          state.dialogSummaryVisible = false;
          renderDialogSummaryOverlays();
          showToast("対話画面を閉じ、スライド表示へ戻しました");
        } else {
          openDialogSummaryModal(e.currentTarget);
        }
      });
      document.getElementById("btnDialogSummaryClose")?.addEventListener("click", closeActiveModal);
      dialogModal.addEventListener("click", (e) => { if (e.target === dialogModal) closeActiveModal(); });
      document.getElementById("btnDialogSummaryHide")?.addEventListener("click", () => {
        state.dialogSummaryVisible = false;
        renderDialogSummaryOverlays();
        closeActiveModal();
        showToast("スライド表示へ戻しました");
      });
      document.getElementById("dialogSummaryForm")?.addEventListener("submit", (e) => {
        e.preventDefault();
        state.dialogSummary = {
          theme: (document.getElementById("dsThemeInput")?.value || "").trim(),
          challenge: (document.getElementById("dsChallengeInput")?.value || "").trim(),
          ask: (document.getElementById("dsAskInput")?.value || "").trim()
        };
        saveDialogSummary();
        state.dialogSummaryVisible = true;
        renderDialogSummaryOverlays();
        closeActiveModal();
        showToast("対話用サマリー画面を投影へ表示しました");
      });
    }

    const audioMoreBtn = document.getElementById("btnAudioMore");
    const audioMoreMenu = document.getElementById("audioMoreMenu");
    if (audioMoreBtn && audioMoreMenu) {
      const closeAudioMore = () => {
        audioMoreMenu.classList.remove("open");
        audioMoreBtn.setAttribute("aria-expanded", "false");
      };
      audioMoreBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        const nextOpen = !audioMoreMenu.classList.contains("open");
        audioMoreMenu.classList.toggle("open", nextOpen);
        audioMoreBtn.setAttribute("aria-expanded", nextOpen ? "true" : "false");
      });
      audioMoreMenu.addEventListener("click", () => closeAudioMore());
      document.addEventListener("click", (e) => {
        if (!audioMoreMenu.contains(e.target) && e.target !== audioMoreBtn) closeAudioMore();
      });
      document.addEventListener("keydown", (e) => {
        if (e.key === "Escape" && audioMoreMenu.classList.contains("open")) closeAudioMore();
      });
    }

    document.getElementById("btnNextStep").addEventListener("click", stepNext);
    document.getElementById("btnPrevStep").addEventListener("click", stepPrev);
    document.getElementById("btnNextSlide").addEventListener("click", slideNext);
    document.getElementById("btnPrevSlide").addEventListener("click", slidePrev);
    document.getElementById("btnJumpNext").addEventListener("click", slideNext);

    document.getElementById("btnProjPrev").addEventListener("click", stepPrev);
    document.getElementById("btnProjNext").addEventListener("click", stepNext);
    document.getElementById("btnProjExit").addEventListener("click", () => switchTab("studio"));

    document.getElementById("btnCompleteSlide").addEventListener("click", () => {
      if (!slides[state.slideIdx]) return;
      state.beatIdx = slides[state.slideIdx].beats.length - 1;
      renderStudio();
      syncFrames("complete");
    });
    document.getElementById("btnReplaySlide").addEventListener("click", () => {
      state.beatIdx = 0;
      renderStudio();
      syncFrames("replay");
    });

    document.getElementById("btnTimerToggle").addEventListener("click", toggleTimer);
    document.getElementById("btnTimerRecSync").addEventListener("click", () => {
      if (window.PresenterAudio) window.PresenterAudio.toggleTimerAndRecording();
    });
    document.getElementById("btnTimerReset").addEventListener("click", resetTimer);
    document.getElementById("btnQuickNoteToggle").addEventListener("click", () => {
      state.showQuickNote = !state.showQuickNote;
      renderStudio();
    });

    document.getElementById("btnFontUp").addEventListener("click", () => { state.fontSize = Math.min(28, state.fontSize + 2); applyThemeAndFont(); savePrefs(); });
    document.getElementById("btnFontDown").addEventListener("click", () => { state.fontSize = Math.max(14, state.fontSize - 2); applyThemeAndFont(); savePrefs(); });
    document.getElementById("btnTheme").addEventListener("click", () => { state.dark = !state.dark; applyThemeAndFont(); savePrefs(); });
    document.getElementById("btnEdit").addEventListener("click", () => {
      if (state.stageMode === "live") {
        setStageMode("practice");
      }
      state.editMode = !state.editMode;
      applyThemeAndFont();
      renderStudio();
      showToast(state.editMode ? "編集モード：台本を直接書き換えられます" : "編集内容を保存しました");
    });

    const shortcutModal = document.getElementById("shortcutModal");
    const btnShortcutOpen = document.getElementById("btnShortcutOpen");
    const btnShortcutClose = document.getElementById("btnShortcutClose");
    if (shortcutModal && btnShortcutOpen) {
      btnShortcutOpen.addEventListener("click", (e) => openModal(shortcutModal, e.currentTarget));
      if (btnShortcutClose) btnShortcutClose.addEventListener("click", closeActiveModal);
      shortcutModal.addEventListener("click", (e) => { if (e.target === shortcutModal) closeActiveModal(); });
    }

    document.getElementById("btnCopyAll").addEventListener("click", copyFullText);
    document.getElementById("btnPrintFull").addEventListener("click", () => window.print());

    const btnResetEdits = document.getElementById("btnResetEdits");
    btnResetEdits.addEventListener("click", () => {
      if (!resetArmed) {
        resetArmed = true;
        btnResetEdits.textContent = "本当に初期化？（もう一度クリック）";
        btnResetEdits.classList.add("btn-danger-outline");
        clearTimeout(resetArmTimer);
        resetArmTimer = setTimeout(() => {
          resetArmed = false;
          btnResetEdits.textContent = "編集を初期化";
          btnResetEdits.classList.remove("btn-danger-outline");
        }, 4000);
        return;
      }
      resetArmed = false;
      clearTimeout(resetArmTimer);
      btnResetEdits.textContent = "編集を初期化";
      btnResetEdits.classList.remove("btn-danger-outline");
      slides = JSON.parse(JSON.stringify(defaultSlides));
      try { localStorage.removeItem(nsKey("edits")); } catch (e) {}
      renderFullScript();
      renderStudio();
      showToast("台本を初期状態に戻しました");
    });

    document.getElementById("qaSearch").addEventListener("input", (e) => { state.qaQuery = e.target.value; renderQA(); });

    // Reflection bindings
    document.getElementById("btnAddRef").addEventListener("click", () => {
      const inp = document.getElementById("refInput");
      if (!inp) return;
      addReflection(inp.value);
      inp.value = "";
    });
    document.getElementById("refInput").addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        const inp = document.getElementById("refInput");
        addReflection(inp.value);
        inp.value = "";
      } else if (e.key === "Escape") {
        e.target.blur();
      }
    });
    document.getElementById("btnQuickFlag").addEventListener("click", () => {
      addReflection("要確認（言い回し・間・配置をチェック）", "要確認フラグ");
    });
    document.getElementById("btnDockCopy").addEventListener("click", copyReflectionsPrompt);
    document.getElementById("btnDockAiRevision").addEventListener("click", copyAiRevisionPrompt);
    document.getElementById("btnOpenReflectTab").addEventListener("click", () => switchTab("reflect"));
    document.getElementById("btnCopyReflections").addEventListener("click", copyReflectionsPrompt);
    document.getElementById("btnCopyAiRevision").addEventListener("click", copyAiRevisionPrompt);
    document.getElementById("btnClearResolved").addEventListener("click", () => {
      const before = reflections.length;
      reflections = reflections.filter(r => !r.resolved);
      saveReflections();
      updateReflectBadges();
      renderStudio();
      renderReflectionsView();
      showToast("解決済みメモ " + (before - reflections.length) + "件を削除しました");
    });
    document.querySelectorAll("[data-ref-status]").forEach(btn => {
      btn.addEventListener("click", () => {
        refState.statusFilter = btn.dataset.refStatus;
        document.querySelectorAll("[data-ref-status]").forEach(b => b.classList.toggle("active", b === btn));
        renderReflectionsView();
      });
    });
    document.querySelectorAll("[data-ref-fcat]").forEach(btn => {
      btn.addEventListener("click", () => {
        refState.catFilter = btn.dataset.refFcat;
        document.querySelectorAll("[data-ref-fcat]").forEach(b => b.classList.toggle("active", b === btn));
        renderReflectionsView();
      });
    });

    // OBS Modal bindings
    const obsModal = document.getElementById("obsModal");
    document.getElementById("btnObsOpen").addEventListener("click", (e) => {
      updateObsStatusUI();
      openModal(obsModal, e.currentTarget);
    });
    document.getElementById("btnObsClose").addEventListener("click", closeActiveModal);
    obsModal.addEventListener("click", (e) => { if (e.target === obsModal) closeActiveModal(); });
    document.getElementById("btnLaunchObsWin").addEventListener("click", launchObsWindow);
    document.getElementById("btnResyncObs").addEventListener("click", () => {
      if (obsWin && !obsWin.closed) {
        syncFrames("sync");
        showToast("OBS出力ウィンドウを再同期しました");
      } else {
        launchObsWindow();
      }
    });
    document.getElementById("btnProjClean").addEventListener("click", () => setObsClean(true));
    document.getElementById("btnEnterObsClean").addEventListener("click", () => {
      closeActiveModal();
      switchTab("project");
      setObsClean(true);
    });

    // Project Create / Open Modal bindings
    const projectModal = document.getElementById("projectModal");
    document.getElementById("btnProjectOpen").addEventListener("click", (e) => {
      setProjectModalError("");
      renderRecentProjectsList();
      openModal(projectModal, e.currentTarget);
    });
    document.getElementById("btnSaveProject").addEventListener("click", saveCurrentPresenterFile);
    document.getElementById("btnModalSaveFile").addEventListener("click", saveCurrentPresenterFile);

    // Export Modal (PDF / PPTX) bindings
    const exportModal = document.getElementById("exportModal");
    function setExportError(msg, targetErrId) {
      const el = document.getElementById(targetErrId || "exportModalError");
      if (!el) return;
      el.textContent = msg || "";
      el.classList.toggle("visible", Boolean(msg));
    }
    function updateExportTargetInfo() {
      const infoEl = document.getElementById("exportTargetInfo");
      if (!infoEl) return;
      const deckObj = manifest && Array.isArray(manifest.decks) ? manifest.decks.find(d => d.id === state.deck) : null;
      const deckLabel = deckObj ? deckObj.label : "標準版";
      infoEl.textContent = `出力対象：${manifest ? manifest.title : "現在の発表"}（${deckLabel}・全${slides.length}枚）※モーション無し・発表者台本は含みません`;
    }
    async function runDeckExport(format, triggerBtn, errorElId) {
      setExportError("", errorElId);
      if (!window.PresenterExporter) {
        setExportError("書き出しモジュールが読み込まれていません。", errorElId);
        return;
      }
      const rawHtml = deckHtmlMap[state.deck];
      if (!rawHtml) {
        setExportError("出力対象のスライドHTMLが見つかりません。", errorElId);
        return;
      }
      const origTxt = triggerBtn ? triggerBtn.textContent : "";
      if (triggerBtn) {
        triggerBtn.disabled = true;
        triggerBtn.textContent = format === "pptx" ? "PPTX生成中…" : "PDF準備中…";
      }
      try {
        if (format === "pdf") {
          const res = await window.PresenterExporter.exportSlidePdf(rawHtml, manifest ? manifest.exportPrefix : "slides");
          showToast(`PDF印刷プレビューを開きました（${res.slidesCount}枚・送信先で「PDFに保存」を選択）`);
        } else {
          const deckSuffix = (manifest && Array.isArray(manifest.decks) && manifest.decks.length > 1) ? ("_" + state.deck) : "";
          const prefix = (manifest ? manifest.exportPrefix : "presentation") + deckSuffix;
          const notesList = buildSlideNotesList();
          const res = await window.PresenterExporter.exportPptx(rawHtml, prefix, notesList);
          showToast(`${res.filename} をダウンロードしました（${res.slidesCount}枚・発表者ノート付き）`);
        }
      } catch (err) {
        setExportError(err && err.message ? err.message : "書き出し中にエラーが発生しました。", errorElId);
      } finally {
        if (triggerBtn) {
          triggerBtn.disabled = false;
          triggerBtn.textContent = origTxt;
        }
      }
    }
    document.getElementById("btnExportOpen").addEventListener("click", (e) => {
      setExportError("");
      updateExportTargetInfo();
      openModal(exportModal, e.currentTarget);
    });
    document.getElementById("btnExportClose").addEventListener("click", closeActiveModal);
    exportModal.addEventListener("click", (e) => { if (e.target === exportModal) closeActiveModal(); });
    document.getElementById("btnExportSlidePdf").addEventListener("click", (e) => runDeckExport("pdf", e.currentTarget, "exportModalError"));
    document.getElementById("btnExportPptx").addEventListener("click", (e) => runDeckExport("pptx", e.currentTarget, "exportModalError"));
    document.getElementById("btnModalExportPdf").addEventListener("click", (e) => runDeckExport("pdf", e.currentTarget, "projectLoadError"));
    document.getElementById("btnModalExportPptx").addEventListener("click", (e) => runDeckExport("pptx", e.currentTarget, "projectLoadError"));
    document.getElementById("btnProjectClose").addEventListener("click", closeActiveModal);
    projectModal.addEventListener("click", (e) => { if (e.target === projectModal) closeActiveModal(); });

    document.querySelectorAll("[data-modal-tab]").forEach(btn => {
      btn.addEventListener("click", () => switchModalTab(btn.dataset.modalTab));
    });
    document.querySelectorAll("[data-ai-sec]").forEach(btn => {
      btn.addEventListener("click", () => {
        const inp = document.getElementById("aiDurationInput");
        if (inp) inp.value = btn.dataset.aiSec;
      });
    });

    const AI_EXAMPLES = {
      proposal: {
        title: "チームの情報共有をシンプルにする提案",
        audience: "チームメンバー（5分で背景・提案・試し方を共有）",
        durationSec: 300,
        slideCount: 7,
        notes: "・現状の困りごと：チャットや資料が散らばり、最新の予定がすぐ見つからない\n・提案内容：大事な決定事項だけを週1回1ページにまとめる\n・期待できる効果：確認にかかる時間を減らし、休んだ人もすぐ追いつける\n・進め方：まずは来週から2週間お試しで運用して振り返る"
      },
      book: {
        title: "『読んだ内容を仕事・日常に活かすメモ術』シェア",
        audience: "勉強会・コミュニティの参加者（初心者向け）",
        durationSec: 300,
        slideCount: 7,
        notes: "・導入：本や記事を読んでも、翌週には内容を忘れてしまう悩み\n・要点1：すべてまとめようとせず「使いたい1つ」だけ抜き出す\n・要点2：見返しやすい同じ場所・同じ形式で1行だけ残す\n・実践まとめ：今日読んだ記事から1つだけ行動を決めて試してみる"
      },
      event: {
        title: "週末ワークショップ・企画イベントのご案内",
        audience: "はじめて参加する方・興味を持ってくれた友人",
        durationSec: 180,
        slideCount: 6,
        notes: "・問いかけ：休日の2時間で、新しい趣味や仲間と出会ってみませんか？\n・イベント概要：初心者歓迎の体験会＋気軽な交流タイム\n・当日の流れ：自己紹介15分 → 体験ワーク60分 → 質問・歓談\n・参加方法：手ぶら参加OK、申込みフォームから1分で完了"
      }
    };
    document.querySelectorAll("[data-ai-example]").forEach(btn => {
      btn.addEventListener("click", () => {
        const preset = AI_EXAMPLES[btn.dataset.aiExample];
        if (!preset) return;
        const setVal = (id, val) => { const el = document.getElementById(id); if (el) el.value = val; };
        setVal("aiTitleInput", preset.title);
        setVal("aiAudienceInput", preset.audience);
        setVal("aiDurationInput", String(preset.durationSec));
        setVal("aiSlideCountInput", String(preset.slideCount));
        setVal("aiNotesInput", preset.notes);
        setProjectModalError("");
        showToast("一般向けの入力例をセットしました（自由に書き換えて使えます）");
      });
    });

    const byokInp = document.getElementById("byokKeyInput");
    try {
      const savedSessionKey = sessionStorage.getItem(BYOK_SESSION_KEY);
      if (savedSessionKey && byokInp) byokInp.value = savedSessionKey;
    } catch (e) {}
    if (byokInp) {
      byokInp.addEventListener("input", () => {
        try {
          if (byokInp.value.trim()) sessionStorage.setItem(BYOK_SESSION_KEY, byokInp.value.trim());
          else sessionStorage.removeItem(BYOK_SESSION_KEY);
        } catch (e) {}
      });
    }

    function readAiFormInputs() {
      const title = document.getElementById("aiTitleInput").value.trim();
      const audience = document.getElementById("aiAudienceInput").value.trim();
      const targetDurationSec = Math.max(60, Math.min(3600, parseInt(document.getElementById("aiDurationInput").value || "300", 10)));
      const slideCount = Math.max(3, Math.min(20, parseInt(document.getElementById("aiSlideCountInput").value || "8", 10)));
      const notes = document.getElementById("aiNotesInput").value.trim();
      if (!title && !notes) {
        throw new Error("発表タイトルまたは話したい内容・メモを入力してください。");
      }
      return { title: title || "新しいプレゼン", targetDurationSec, audience, slideCount, notes };
    }

    document.getElementById("btnGenAiPrompt").addEventListener("click", () => {
      setProjectModalError("");
      try {
        const form = readAiFormInputs();
        const prompt = window.PresenterAiBuilder.buildAiPrompt(form);
        const outEl = document.getElementById("aiPromptOut");
        const wrap = document.getElementById("aiPromptPreviewWrap");
        if (outEl) outEl.value = prompt;
        if (wrap) wrap.style.display = "block";
        copyTextToClipboard(prompt, "AI用プロンプトをコピーしました（AIに貼り付けてください）");
      } catch (err) {
        setProjectModalError(err && err.message ? err.message : "プロンプト作成に失敗しました。");
      }
    });

    document.getElementById("btnImportAiJson").addEventListener("click", () => {
      setProjectModalError("");
      try {
        const rawText = document.getElementById("aiJsonInput").value;
        const aiData = window.PresenterAiBuilder.parseAiJson(rawText);
        const loaded = window.PresenterAiBuilder.buildLoadedProjectFromAiData(aiData, "AI作成（JSON貼付）");
        applyLoadedProject(loaded, { persistRecent: true });
        closeActiveModal();
        showToast("AI出力から発表を作成しました：" + loaded.manifest.title);
      } catch (err) {
        setProjectModalError(err && err.message ? err.message : "AI出力の読み取りに失敗しました。");
      }
    });

    const byokModelSel = document.getElementById("byokModelSelect");
    const byokCustomWrap = document.getElementById("byokCustomModelWrap");
    if (byokModelSel && byokCustomWrap) {
      byokModelSel.addEventListener("change", () => {
        byokCustomWrap.style.display = byokModelSel.value === "custom" ? "flex" : "none";
      });
    }

    document.getElementById("btnGeminiDirectGenerate").addEventListener("click", async () => {
      setProjectModalError("");
      const btn = document.getElementById("btnGeminiDirectGenerate");
      const origTxt = btn.textContent;
      try {
        const form = readAiFormInputs();
        const apiKey = document.getElementById("byokKeyInput").value.trim();
        const selVal = document.getElementById("byokModelSelect").value;
        const customModel = (document.getElementById("byokCustomModelInput")?.value || "").trim();
        const model = selVal === "custom" ? customModel : selVal;
        if (!model) throw new Error("カスタムモデルIDを入力してください。");
        const promptText = window.PresenterAiBuilder.buildAiPrompt(form);
        btn.disabled = true;
        btn.textContent = "生成中…（10〜20秒ほどお待ちください）";
        const aiData = await window.PresenterAiBuilder.generateWithGeminiByok({ apiKey, model, promptText });
        const loaded = window.PresenterAiBuilder.buildLoadedProjectFromAiData(aiData, "Gemini直接生成");
        applyLoadedProject(loaded, { persistRecent: true });
        closeActiveModal();
        showToast("Geminiで発表を作成しました：" + loaded.manifest.title);
      } catch (err) {
        setProjectModalError(err && err.message ? err.message : "Gemini API生成に失敗しました。");
      } finally {
        btn.disabled = false;
        btn.textContent = origTxt;
      }
    });

    // Image / PDF Slides Builder bindings
    function setPdfProgress(msg) {
      const el = document.getElementById("pdfProgressNote");
      if (!el) return;
      el.textContent = msg || "";
      el.classList.toggle("visible", Boolean(msg));
    }

    let pdfImporting = false;
    async function addPdfFile(file) {
      if (pdfImporting || !file) return;
      setProjectModalError("");
      if (!window.PresenterPdfImporter) {
        setProjectModalError("PDF取り込みモジュールが読み込まれていません。");
        return;
      }
      const btnPdf = document.getElementById("btnPickPdf");
      const btnImg = document.getElementById("btnPickImages");
      pdfImporting = true;
      if (btnPdf) btnPdf.disabled = true;
      if (btnImg) btnImg.disabled = true;
      try {
        const curBytes = imageItems.reduce((a, x) => a + (x.size || 0), 0);
        const res = await window.PresenterPdfImporter.pdfFileToImageItems(file, {
          currentCount: imageItems.length,
          currentBytes: curBytes,
          onProgress: (_done, _total, msg) => setPdfProgress(msg)
        });
        imageItems = imageItems.concat(res.items);
        const titleInp = document.getElementById("imgDeckTitleInput");
        if (titleInp && !titleInp.value.trim() && res.baseTitle) {
          titleInp.value = res.baseTitle;
        }
        renderImageDeckList();
        showToast(`PDFから ${res.items.length} 枚のスライドを取り込みました`);
      } catch (err) {
        setProjectModalError(err && err.message ? err.message : "PDFの取り込みに失敗しました。");
      } finally {
        pdfImporting = false;
        setPdfProgress("");
        if (btnPdf) btnPdf.disabled = false;
        if (btnImg) btnImg.disabled = false;
      }
    }

    async function addImageFiles(fileList) {
      setProjectModalError("");
      try {
        const curBytes = imageItems.reduce((a, x) => a + (x.size || 0), 0);
        const added = await window.PresenterImageBuilder.filesToImageItems(fileList, imageItems.length, curBytes);
        imageItems = imageItems.concat(added);
        const titleInp = document.getElementById("imgDeckTitleInput");
        if (titleInp && !titleInp.value.trim() && imageItems.length > 0) {
          titleInp.value = imageItems[0].title;
        }
        renderImageDeckList();
      } catch (err) {
        setProjectModalError(err && err.message ? err.message : "画像の追加に失敗しました。");
      }
    }

    const btnPickPdf = document.getElementById("btnPickPdf");
    const pdfFileInput = document.getElementById("pdfFileInput");
    if (btnPickPdf && pdfFileInput) {
      btnPickPdf.addEventListener("click", () => pdfFileInput.click());
      pdfFileInput.addEventListener("change", (e) => {
        if (e.target.files && e.target.files.length > 0) addPdfFile(e.target.files[0]);
        e.target.value = "";
      });
    }

    document.getElementById("btnPickImages").addEventListener("click", () => {
      document.getElementById("imgFilesInput").click();
    });
    document.getElementById("imgFilesInput").addEventListener("change", (e) => {
      if (e.target.files && e.target.files.length > 0) addImageFiles(e.target.files);
      e.target.value = "";
    });
    const imgDropZone = document.getElementById("imgDropZone");
    imgDropZone.addEventListener("dragover", (e) => { e.preventDefault(); imgDropZone.classList.add("drag-over"); });
    imgDropZone.addEventListener("dragleave", () => imgDropZone.classList.remove("drag-over"));
    imgDropZone.addEventListener("drop", async (e) => {
      e.preventDefault();
      imgDropZone.classList.remove("drag-over");
      if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length > 0) {
        const files = Array.from(e.dataTransfer.files);
        const pdfFiles = files.filter(f => f.type === "application/pdf" || /\.pdf$/i.test(f.name || ""));
        const imgFiles = files.filter(f => !(f.type === "application/pdf" || /\.pdf$/i.test(f.name || "")));
        if (pdfFiles.length > 0) await addPdfFile(pdfFiles[0]);
        if (imgFiles.length > 0) await addImageFiles(imgFiles);
      }
    });
    document.getElementById("btnClearImages").addEventListener("click", () => {
      imageItems = [];
      renderImageDeckList();
    });
    document.getElementById("btnCreateFromImages").addEventListener("click", () => {
      setProjectModalError("");
      try {
        const title = document.getElementById("imgDeckTitleInput").value.trim();
        const targetDurationSec = parseInt(document.getElementById("imgDeckDurationInput").value || "300", 10);
        const loaded = window.PresenterImageBuilder.buildLoadedProjectFromImages({
          title,
          targetDurationSec,
          items: imageItems
        });
        applyLoadedProject(loaded, { persistRecent: true });
        closeActiveModal();
        showToast("画像から発表を作成しました：" + loaded.manifest.title);
      } catch (err) {
        setProjectModalError(err && err.message ? err.message : "画像スライド作成に失敗しました。");
      }
    });

    document.getElementById("btnPickFolder").addEventListener("click", () => {
      document.getElementById("projectFolderInput").click();
    });
    document.getElementById("projectFolderInput").addEventListener("change", (e) => {
      if (e.target.files && e.target.files.length > 0) tryLoadFilesAndActivate(e.target.files);
      e.target.value = "";
    });

    document.getElementById("btnPickBundle").addEventListener("click", () => {
      document.getElementById("projectBundleInput").click();
    });
    document.getElementById("projectBundleInput").addEventListener("change", (e) => {
      if (e.target.files && e.target.files.length > 0) tryLoadFilesAndActivate(e.target.files);
      e.target.value = "";
    });

    const dropZone = document.getElementById("projectDropZone");
    dropZone.addEventListener("dragover", (e) => { e.preventDefault(); dropZone.classList.add("drag-over"); });
    dropZone.addEventListener("dragleave", () => dropZone.classList.remove("drag-over"));
    dropZone.addEventListener("drop", (e) => {
      e.preventDefault();
      dropZone.classList.remove("drag-over");
      if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length > 0) {
        tryLoadFilesAndActivate(e.dataTransfer.files);
      }
    });

    document.getElementById("projectUrlForm").addEventListener("submit", (e) => {
      e.preventDefault();
      const val = document.getElementById("projectUrlInput").value.trim();
      if (!val) {
        setProjectModalError("ファイルのパスまたはURLを入力してください。");
        return;
      }
      tryLoadUrlAndActivate(val, true);
    });
    document.getElementById("btnLoadDemoSample").addEventListener("click", () => {
      tryLoadUrlAndActivate(DEFAULT_MANIFEST_URL, true);
    });

    // Global Keyboard shortcuts
    document.addEventListener("keydown", (e) => {
      if (activeModal) {
        handleModalFocusTrap(e);
        if (e.key === "Escape") {
          e.preventDefault();
          closeActiveModal();
        }
        return;
      }
      const tag = (e.target && e.target.tagName) || "";
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;

      if (e.key === "ArrowRight" || e.key === " ") {
        if (state.tab === "studio" || state.tab === "project") { e.preventDefault(); stepNext(); }
      } else if (e.key === "ArrowLeft") {
        if (state.tab === "studio" || state.tab === "project") { e.preventDefault(); stepPrev(); }
      } else if (e.key === "PageDown") {
        if (state.tab === "studio" || state.tab === "project") { e.preventDefault(); slideNext(); }
      } else if (e.key === "PageUp") {
        if (state.tab === "studio" || state.tab === "project") { e.preventDefault(); slidePrev(); }
      } else if (e.key === "t" || e.key === "T") {
        e.preventDefault(); toggleTimer();
      } else if (e.key === "d" || e.key === "D") {
        e.preventDefault(); state.dark = !state.dark; applyThemeAndFont(); savePrefs();
      } else if (e.key === "l" || e.key === "L") {
        if (state.tab === "studio") {
          e.preventDefault();
          const order = ["practice", "live", "prompter"];
          const nextIdx = (order.indexOf(state.stageMode) + 1) % order.length;
          setStageMode(order[nextIdx]);
        }
      } else if (e.key === "g" || e.key === "G") {
        e.preventDefault();
        if (state.dialogSummaryVisible) {
          state.dialogSummaryVisible = false;
          renderDialogSummaryOverlays();
          showToast("スライド表示へ戻しました");
        } else if (state.dialogSummary.theme || state.dialogSummary.challenge || state.dialogSummary.ask) {
          state.dialogSummaryVisible = true;
          renderDialogSummaryOverlays();
          showToast("対話用サマリー画面を表示しました");
        } else {
          document.getElementById("btnDialogSummaryToggle")?.click();
        }
      } else if (e.key === "?" || (e.key === "/" && e.shiftKey)) {
        e.preventDefault();
        const sm = document.getElementById("shortcutModal");
        if (sm) openModal(sm, document.getElementById("btnShortcutOpen"));
      } else if (e.key === "e" || e.key === "E") {
        if (state.tab === "studio" || state.tab === "project") {
          state.beatIdx = slides[state.slideIdx].beats.length - 1;
          renderStudio();
          syncFrames("complete");
        }
      } else if (e.key === "r" || e.key === "R") {
        if (state.tab === "studio" || state.tab === "project") {
          state.beatIdx = 0;
          renderStudio();
          syncFrames("replay");
        }
      } else if (e.key === "f" || e.key === "F") {
        e.preventDefault();
        switchTab(state.tab === "project" ? "studio" : "project");
      } else if (e.key === "h" || e.key === "H") {
        if (state.tab === "project") {
          e.preventDefault();
          setObsClean(!document.body.classList.contains("obs-clean"));
        }
      } else if ((e.key === "s" || e.key === "S") && !e.ctrlKey && !e.metaKey && !e.altKey) {
        if (state.tab === "studio") { e.preventDefault(); window.PresenterAudio.toggleTimerAndRecording(); }
      } else if (e.key === "v" || e.key === "V") {
        if (state.tab === "studio") { e.preventDefault(); window.PresenterAudio.toggleMicRecording(); }
      } else if (e.key === "p" || e.key === "P") {
        if (state.tab === "studio") { e.preventDefault(); window.PresenterAudio.togglePlayCurrentPart(); }
      } else if (e.key === "b" || e.key === "B") {
        if (state.tab === "studio" || state.tab === "project") {
          e.preventDefault();
          addReflection("要確認（言い回し・間・配置をチェック）", "要確認フラグ");
        }
      } else if (e.key === "m" || e.key === "M") {
        if (state.tab === "studio") {
          e.preventDefault();
          const inp = document.getElementById("refInput");
          if (inp) inp.focus();
        }
      } else if (e.key === "Escape") {
        if (document.body.classList.contains("obs-clean")) {
          setObsClean(false);
        } else if (state.tab === "project") {
          switchTab("studio");
        }
      }
    });

    syncTopbarHeight();
    window.addEventListener("resize", syncTopbarHeight);
    if (typeof ResizeObserver !== "undefined") {
      const tbEl = document.querySelector(".topbar");
      if (tbEl) new ResizeObserver(syncTopbarHeight).observe(tbEl);
    }
  }

  async function bootstrap() {
    if (window.PresenterAudio) {
      window.PresenterAudio.init({
        getAudioDbName: () => nsKey("audio"),
        getLegacyAudioDbName: () => getLegacyKey("audio"),
        getExportPrefix: () => manifest ? manifest.exportPrefix : "presentation",
        getProjectTitle: () => manifest ? manifest.title : "プレゼン",
        getCurrentSlide: () => slides[state.slideIdx],
        getSlides: () => slides,
        getState: () => state,
        getReflections: () => reflections,
        getBeatText,
        getBeatTargetSec,
        showToast,
        toggleTimer,
        updateTimerUI,
        focusSlideBeat: (slideId, beatIdx, switchToStudio = false) => {
          const sIdx = slides.findIndex(sl => sl.id === slideId);
          if (sIdx !== -1) {
            state.slideIdx = sIdx;
            state.beatIdx = Math.max(0, Math.min(slides[sIdx].beats.length - 1, beatIdx));
            state.slideElapsed = 0;
            state.beatElapsed = 0;
            if (switchToStudio) switchTab("studio");
            else renderStudio();
          }
        },
        onAudioChanged: () => {
          renderStudio();
          if (state.tab === "reflect") renderReflectionsView();
        }
      });
    }

    bindAllEvents();
    updateObsStatusUI();

    const params = new URLSearchParams(window.location.search);
    const requestedProject = params.get("project") || DEFAULT_MANIFEST_URL;
    try {
      const loaded = await window.PresenterProjectLoader.loadFromUrl(requestedProject);
      applyLoadedProject(loaded);
      checkObsReceiverMode();
    } catch (err) {
      // Fallback gracefully if ?project= failed (e.g., opened via file:// or missing file)
      if (requestedProject !== DEFAULT_MANIFEST_URL) {
        showToast("指定した発表を読み込めませんでした。「つくる・開く」から読み込めます");
      }
      const modal = document.getElementById("projectModal");
      switchModalTab("files");
      openModal(modal);
      setProjectModalError(
        (err && err.message ? err.message + " " : "") +
        "ファイル直開き（file://）の場合は「ファイル・履歴から開く」から発表ファイルを選択してください。"
      );
    }
  }

  bootstrap();
})();
