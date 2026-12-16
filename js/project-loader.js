/**
 * project-loader.js
 * Loads external presentation manifests (project.json), resolves decks,
 * injects the presenter BRIDGE_JS at runtime when needed, and supports
 * local folder selection / portable bundle JSON import without server upload.
 */
(function(global) {
  const MAX_PROJECT_BYTES = 50 * 1024 * 1024; // 50 MB safety cap

  const BRIDGE_JS = `
  document.body.classList.add('capture-mode');
  function fitEmbedded() {
    const availW = Math.max(240, window.innerWidth);
    const availH = Math.max(135, window.innerHeight);
    const scale = Math.min(availW / 1280, availH / 720);
    shell.style.top = '50%';
    shell.style.left = '50%';
    shell.style.transform = 'translate(-50%, -50%) scale(' + scale + ')';
  }
  window.addEventListener('resize', fitEmbedded);
  if (typeof ResizeObserver !== 'undefined') new ResizeObserver(fitEmbedded).observe(document.body);
  fitEmbedded();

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
    fitEmbedded();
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
  if (window.parent && window.parent !== window) {
    window.parent.postMessage({ type: 'deck-ready' }, '*');
  }
`;

  function sanitizeNamespace(raw) {
    const cleaned = String(raw || "default_project").replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 64);
    return cleaned || "default_project";
  }

  function injectBaseHref(html, baseUrl) {
    if (!baseUrl || /<base\b/i.test(html)) return html;
    const safeHref = String(baseUrl).replace(/"/g, "&quot;");
    const headMatch = html.match(/<head\b[^>]*>/i);
    if (!headMatch) return html;
    const idx = headMatch.index + headMatch[0].length;
    return html.slice(0, idx) + `\n<base href="${safeHref}">` + html.slice(idx);
  }

  function injectBridgeIntoDeckHtml(html, baseUrl) {
    let out = String(html || "");
    if (baseUrl) {
      out = injectBaseHref(out, baseUrl);
    }
    // Skip if deck already embeds syncToBeat or references slide-runtime.js
    if (out.includes("syncToBeat") || /slide-runtime\.js/i.test(out)) {
      return out;
    }
    const iifeEndIdx = out.lastIndexOf("})();");
    if (iifeEndIdx !== -1) {
      return out.slice(0, iifeEndIdx) + "\n" + BRIDGE_JS + "\n" + out.slice(iifeEndIdx);
    }
    return out;
  }

  function validateManifest(raw) {
    if (!raw || typeof raw !== "object") {
      throw new Error("project.json の形式が不正です（JSONオブジェクトではありません）。");
    }
    if (!Array.isArray(raw.slides) || raw.slides.length === 0) {
      throw new Error("slides 配列が空、または定義されていません。");
    }
    if (!Array.isArray(raw.decks) || raw.decks.length === 0) {
      throw new Error("decks 配列に1つ以上のスライドHTML定義が必要です。");
    }
    if (raw.decks.length > 5) {
      throw new Error("decks は最大5個までです。");
    }

    const targetSec = Math.max(10, Math.min(7200, Math.round(Number(raw.targetDurationSec) || 300)));
    const warnBeforeSec = Math.max(5, Math.min(targetSec, Math.round(Number(raw.warnBeforeSec) || 60)));
    const ns = sanitizeNamespace(raw.storageNamespace || raw.projectId || "default_project");

    const slides = raw.slides.map((sl, idx) => {
      const id = Number.isFinite(Number(sl.id)) ? Number(sl.id) : idx + 1;
      const startSec = Math.max(0, Number(sl.startSec) || 0);
      const endSec = Math.max(startSec + 1, Number(sl.endSec) || startSec + 30);
      const beats = Array.isArray(sl.beats) && sl.beats.length > 0
        ? sl.beats.map((b, bIdx) => ({
            label: String(b.label || ("Step " + (bIdx + 1))),
            cue: String(b.cue || ""),
            pause: b.pause ? String(b.pause) : "",
            text: String(b.text || ""),
            deckTexts: (b.deckTexts && typeof b.deckTexts === "object") ? { ...b.deckTexts } : null,
            summitText: typeof b.summitText === "string" ? b.summitText : undefined,
            tone: (b.tone && b.tone.text) ? { type: b.tone.type === "deep" ? "deep" : "bright", text: String(b.tone.text) } : null
          }))
        : [{ label: "Step 1", cue: "", pause: "", text: "", deckTexts: null, tone: null }];

      return {
        id,
        isMa: Boolean(sl.isMa),
        block: String(sl.block || "セクション"),
        partClass: sl.partClass ? String(sl.partClass) : "",
        title: String(sl.title || ("スライド " + id)),
        purpose: String(sl.purpose || ""),
        startSec,
        endSec,
        showQuickNote: Boolean(sl.showQuickNote || sl.hasKyotoExplainer),
        beats
      };
    });

    const reflectionCategories = Array.isArray(raw.reflectionCategories) && raw.reflectionCategories.length > 0
      ? raw.reflectionCategories.map(c => String(c))
      : ["台本・言い回し", "ステップ分割", "配置・図解", "間・テンポ", "声・印象", "事実・時系列"];

    const timelineBlocks = Array.isArray(raw.timelineBlocks) && raw.timelineBlocks.length > 0
      ? raw.timelineBlocks.map(tb => ({
          id: String(tb.id || ""),
          label: String(tb.label || ""),
          durationSec: Math.max(1, Number(tb.durationSec) || 60),
          colorClass: String(tb.colorClass || "p-do")
        }))
      : null;

    const quickNote = (raw.quickNote && (raw.quickNote.body || raw.quickNote.title))
      ? {
          buttonLabel: String(raw.quickNote.buttonLabel || "補足メモ"),
          title: String(raw.quickNote.title || "補足メモ"),
          body: String(raw.quickNote.body || "")
        }
      : null;

    const qaRaw = raw.qa && typeof raw.qa === "object" ? raw.qa : null;
    const qa = qaRaw
      ? {
          title: String(qaRaw.title || "対話・質疑応答 Q&A"),
          subtitle: String(qaRaw.subtitle || "3ステップ回答法（受け止める → 具体で返す → 考えを足す）で整理しています。"),
          searchPlaceholder: String(qaRaw.searchPlaceholder || "キーワードで絞り込み"),
          framework: Array.isArray(qaRaw.framework) && qaRaw.framework.length === 3
            ? qaRaw.framework.map(f => ({ title: String(f.title || ""), desc: String(f.desc || "") }))
            : [
                { title: "1. 受け止める（5秒）", desc: "「ありがとうございます。そこは私も悩んだ点です。」と肯定して間を取る。" },
                { title: "2. 具体で返す（30秒）", desc: "実際の場面・数字・相手の発言など、事実を1つ明確に述べる。" },
                { title: "3. 考えを足す（20秒）", desc: "「だから今はこう考えています」と自分の解釈で締める。" }
              ],
          items: Array.isArray(qaRaw.items)
            ? qaRaw.items.map((item, qIdx) => ({
                id: String(item.id || ("q" + qIdx)),
                q: String(item.q || ""),
                tags: Array.isArray(item.tags) ? item.tags.map(t => String(t)) : [],
                accept: String(item.accept || ""),
                fact: String(item.fact || ""),
                think: String(item.think || "")
              }))
            : []
        }
      : null;

    return {
      schemaVersion: String(raw.schemaVersion || "1.0"),
      projectId: String(raw.projectId || ns),
      storageNamespace: ns,
      legacyStorageKeys: (raw.legacyStorageKeys && typeof raw.legacyStorageKeys === "object") ? { ...raw.legacyStorageKeys } : null,
      title: String(raw.title || "プレゼン資料＋発表者UI"),
      obsWindowTitle: String(raw.obsWindowTitle || "[OBS出力] スライド"),
      exportPrefix: sanitizeNamespace(raw.exportPrefix || raw.projectId || "presentation"),
      targetDurationSec: targetSec,
      warnBeforeSec,
      timelineBlocks,
      quickNote,
      reflectionCategories,
      decks: raw.decks.map((dk, dIdx) => ({
        id: String(dk.id || ("deck_" + dIdx)),
        label: String(dk.label || ("デッキ " + (dIdx + 1))),
        htmlPath: dk.htmlPath ? String(dk.htmlPath) : "",
        inlineHtml: typeof dk.inlineHtml === "string" ? dk.inlineHtml : ""
      })),
      slides,
      qa
    };
  }

  async function inlineRemoteAssets(html, deckAbs) {
    let out = html;
    const linkMatches = [...out.matchAll(/<link\b[^>]*rel=["']stylesheet["'][^>]*href=["']([^"']+)["'][^>]*>/gi)];
    for (const m of linkMatches) {
      const href = m[1];
      if (/^(https?:|data:|blob:)/i.test(href)) continue;
      try {
        const assetUrl = new URL(href, deckAbs);
        const r = await fetch(assetUrl.href, { cache: "no-store" });
        if (r.ok) {
          const cssText = await r.text();
          out = out.replace(m[0], `<style>\n${cssText}\n</style>`);
        }
      } catch (e) {}
    }
    const scriptMatches = [...out.matchAll(/<script\b[^>]*src=["']([^"']+)["'][^>]*><\/script>/gi)];
    for (const m of scriptMatches) {
      const src = m[1];
      if (/^(https?:|data:|blob:)/i.test(src)) continue;
      try {
        const assetUrl = new URL(src, deckAbs);
        const r = await fetch(assetUrl.href, { cache: "no-store" });
        if (r.ok) {
          const jsText = await r.text();
          out = out.replace(m[0], `<script>\n${jsText}\n<\/script>`);
        }
      } catch (e) {}
    }
    return out;
  }

  async function loadFromUrl(projectJsonUrl) {
    const manifestAbs = new URL(projectJsonUrl, window.location.href);
    const res = await fetch(manifestAbs.href, { cache: "no-store" });
    if (!res.ok) {
      throw new Error(`設定ファイル (${projectJsonUrl}) を読み込めませんでした (HTTP ${res.status})。`);
    }
    const raw = await res.json();
    const manifest = validateManifest(raw);
    const deckHtmlMap = {};

    const results = await Promise.allSettled(
      manifest.decks.map(async (dk) => {
        if (dk.inlineHtml) {
          deckHtmlMap[dk.id] = injectBridgeIntoDeckHtml(dk.inlineHtml, manifestAbs.href);
          return;
        }
        if (!dk.htmlPath) {
          throw new Error(`デッキ "${dk.label}" に htmlPath または inlineHtml がありません。`);
        }
        const deckAbs = new URL(dk.htmlPath, manifestAbs);
        const deckRes = await fetch(deckAbs.href, { cache: "no-store" });
        if (!deckRes.ok) {
          throw new Error(`スライドHTML (${dk.htmlPath}) を読み込めませんでした (HTTP ${deckRes.status})。`);
        }
        const rawHtml = await deckRes.text();
        const inlinedHtml = await inlineRemoteAssets(rawHtml, deckAbs);
        const baseDir = new URL("./", deckAbs).href;
        deckHtmlMap[dk.id] = injectBridgeIntoDeckHtml(inlinedHtml, baseDir);
      })
    );

    const failed = results.find(r => r.status === "rejected");
    if (failed) throw failed.reason;

    return { manifest, deckHtmlMap, sourceLabel: projectJsonUrl };
  }

  function normalizeRelPath(p) {
    return String(p || "").replace(/\\/g, "/").replace(/^\.\//, "");
  }

  async function inlineLocalAssets(html, deckDirPrefix, fileMap) {
    let out = html;
    // Inline local CSS <link rel="stylesheet" href="..."> if present in selected folder
    const linkMatches = [...out.matchAll(/<link\b[^>]*rel=["']stylesheet["'][^>]*href=["']([^"']+)["'][^>]*>/gi)];
    for (const m of linkMatches) {
      const href = m[1];
      if (/^(https?:|data:|blob:)/i.test(href)) continue;
      const key = normalizeRelPath(deckDirPrefix + href);
      const file = fileMap.get(key) || fileMap.get(normalizeRelPath(href));
      if (file) {
        const cssText = await file.text();
        out = out.replace(m[0], `<style>\n${cssText}\n</style>`);
      }
    }
    // Inline local JS <script src="..."></script> if present in selected folder
    const scriptMatches = [...out.matchAll(/<script\b[^>]*src=["']([^"']+)["'][^>]*><\/script>/gi)];
    for (const m of scriptMatches) {
      const src = m[1];
      if (/^(https?:|data:|blob:)/i.test(src)) continue;
      const key = normalizeRelPath(deckDirPrefix + src);
      const file = fileMap.get(key) || fileMap.get(normalizeRelPath(src));
      if (file) {
        const jsText = await file.text();
        out = out.replace(m[0], `<script>\n${jsText}\n<\/script>`);
      }
    }
    return out;
  }

  async function loadFromFileList(fileList) {
    const files = Array.from(fileList || []);
    if (files.length === 0) throw new Error("ファイルが選択されていません。");

    let totalBytes = 0;
    for (const f of files) totalBytes += f.size || 0;
    if (totalBytes > MAX_PROJECT_BYTES) {
      throw new Error("選択されたファイル合計サイズが上限 (50MB) を超えています。");
    }

    // Single .html standalone slide file
    if (files.length === 1 && /\.html?$/i.test(files[0].name)) {
      const rawHtml = await files[0].text();
      const doc = new DOMParser().parseFromString(rawHtml, "text/html");
      const docTitle = (doc.querySelector("title") && doc.querySelector("title").textContent.trim()) || files[0].name.replace(/\.html?$/i, "");
      const slideEls = Array.from(doc.querySelectorAll(".slide"));
      if (slideEls.length === 0) {
        throw new Error("選択したHTML内に `.slide` 要素が見つかりませんでした。");
      }
      const sliceSec = 30;
      const slides = slideEls.map((el, idx) => {
        const titleEl = el.querySelector(".title, .ma-main, h1, h2");
        const stitle = titleEl ? titleEl.textContent.replace(/\s+/g, " ").trim() : ("スライド " + (idx + 1));
        const delays = new Set();
        el.querySelectorAll(".anim, .fade-in, .seg, .bar-fill, .draw, .strike").forEach(a => {
          delays.add(parseInt(a.getAttribute("data-delay") || "0", 10));
        });
        const stepCount = Math.max(1, delays.size);
        const beats = Array.from({ length: stepCount }, (_, bi) => ({
          label: stepCount === 1 ? stitle.slice(0, 24) : ("ステップ " + (bi + 1)),
          cue: "スライド連動",
          text: bi === 0 ? stitle : ""
        }));
        return {
          id: idx + 1,
          isMa: el.classList.contains("slide-ma"),
          block: "スライド " + String(idx + 1).padStart(2, "0"),
          title: stitle,
          startSec: idx * sliceSec,
          endSec: (idx + 1) * sliceSec,
          beats
        };
      });
      const deckHtml = injectBridgeIntoDeckHtml(rawHtml, null);
      const manifest = validateManifest({
        schemaVersion: "1.0",
        projectId: sanitizeNamespace(docTitle),
        title: docTitle + "｜発表者UI",
        obsWindowTitle: "[OBS出力] " + docTitle,
        targetDurationSec: slides.length * sliceSec,
        decks: [{ id: "main", label: "標準版", inlineHtml: deckHtml }],
        slides,
        qa: null
      });
      return { manifest, deckHtmlMap: { main: deckHtml }, sourceLabel: files[0].name };
    }

    // Single .json bundle file
    if (files.length === 1 && files[0].name.toLowerCase().endsWith(".json")) {
      const text = await files[0].text();
      const raw = JSON.parse(text);
      const manifest = validateManifest(raw);
      const deckHtmlMap = {};
      for (const dk of manifest.decks) {
        if (!dk.inlineHtml) {
          throw new Error(`このJSONファイルにはスライドHTMLが同梱されていません。フォルダ一括選択、または「この発表を保存」で書き出したファイルをご利用ください。`);
        }
        deckHtmlMap[dk.id] = injectBridgeIntoDeckHtml(dk.inlineHtml, null);
      }
      return { manifest, deckHtmlMap, sourceLabel: files[0].name };
    }

    // Folder or multi-file selection
    const fileMap = new Map();
    let jsonFile = null;
    let jsonPrefix = "";

    for (const f of files) {
      const rel = normalizeRelPath(f.webkitRelativePath || f.name);
      fileMap.set(rel, f);
      if (f.name.toLowerCase() === "project.json" && (!jsonFile || rel.length < (jsonPrefix + "project.json").length)) {
        jsonFile = f;
        const slashIdx = rel.lastIndexOf("/");
        jsonPrefix = slashIdx >= 0 ? rel.slice(0, slashIdx + 1) : "";
      }
    }

    if (!jsonFile) {
      throw new Error("選択したファイル群の中に project.json が見つかりません。");
    }

    const raw = JSON.parse(await jsonFile.text());
    const manifest = validateManifest(raw);
    const deckHtmlMap = {};

    for (const dk of manifest.decks) {
      if (dk.inlineHtml) {
        deckHtmlMap[dk.id] = injectBridgeIntoDeckHtml(dk.inlineHtml, null);
        continue;
      }
      const targetRel = normalizeRelPath(jsonPrefix + dk.htmlPath);
      const deckFile = fileMap.get(targetRel) || fileMap.get(normalizeRelPath(dk.htmlPath));
      if (!deckFile) {
        throw new Error(`デッキHTML (${dk.htmlPath}) が選択フォルダ内に見つかりません。`);
      }
      const deckDir = targetRel.includes("/") ? targetRel.slice(0, targetRel.lastIndexOf("/") + 1) : "";
      let html = await deckFile.text();
      html = await inlineLocalAssets(html, deckDir, fileMap);
      deckHtmlMap[dk.id] = injectBridgeIntoDeckHtml(html, null);
    }

    return { manifest, deckHtmlMap, sourceLabel: jsonPrefix ? jsonPrefix.replace(/\/$/, "") : "ローカルフォルダ" };
  }

  function buildPortableBundle(manifest, deckHtmlMap, currentSlides) {
    const bundle = {
      ...manifest,
      slides: Array.isArray(currentSlides) ? currentSlides : manifest.slides,
      decks: manifest.decks.map(dk => ({
        id: dk.id,
        label: dk.label,
        inlineHtml: deckHtmlMap[dk.id] || dk.inlineHtml || ""
      }))
    };
    return JSON.stringify(bundle, null, 2);
  }

  global.PresenterProjectLoader = {
    BRIDGE_JS,
    injectBridgeIntoDeckHtml,
    validateManifest,
    loadFromUrl,
    loadFromFileList,
    buildPortableBundle
  };
})(window);
