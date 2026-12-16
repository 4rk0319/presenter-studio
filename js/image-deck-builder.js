/**
 * image-deck-builder.js
 * Converts multiple image files (PNG/JPG/WebP/SVG) exported from PowerPoint,
 * Canva, or Google Slides into a self-contained 16:9 deck + manifest.
 */
(function(global) {
  const MAX_FILES = 50;
  const MAX_SINGLE_BYTES = 10 * 1024 * 1024; // 10 MB
  const MAX_TOTAL_BYTES = 50 * 1024 * 1024;  // 50 MB
  const ALLOWED_EXT_RE = /\.(png|jpe?g|webp|svg)$/i;

  function escapeHtml(str) {
    return String(str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function sanitizeId(raw) {
    return String(raw || "image_slides").replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 48) || "image_slides";
  }

  function readFileAsDataUrl(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ""));
      reader.onerror = () => reject(new Error(`画像 "${file.name}" の読込に失敗しました。`));
      reader.readAsDataURL(file);
    });
  }

  function naturalNameCompare(a, b) {
    return a.name.localeCompare(b.name, "ja", { numeric: true, sensitivity: "base" });
  }

  async function filesToImageItems(fileList, currentCount = 0, currentBytes = 0) {
    const incoming = Array.from(fileList || []).filter(f =>
      (f.type && f.type.startsWith("image/")) || ALLOWED_EXT_RE.test(f.name)
    );
    if (incoming.length === 0) {
      throw new Error("対応している画像ファイル（PNG / JPG / WebP / SVG）が見つかりませんでした。");
    }
    if (currentCount + incoming.length > MAX_FILES) {
      throw new Error(`画像は最大 ${MAX_FILES} 枚までです。`);
    }

    let addedBytes = 0;
    for (const f of incoming) {
      if (f.size > MAX_SINGLE_BYTES) {
        throw new Error(`画像 "${f.name}" が1枚の上限（10MB）を超えています。`);
      }
      addedBytes += f.size;
    }
    if (currentBytes + addedBytes > MAX_TOTAL_BYTES) {
      throw new Error("画像の合計サイズが上限（50MB）を超えています。");
    }

    incoming.sort(naturalNameCompare);
    const results = await Promise.allSettled(
      incoming.map(async (file) => {
        const dataUrl = await readFileAsDataUrl(file);
        const cleanTitle = file.name.replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ").trim() || "スライド";
        return {
          id: "img_" + Date.now() + "_" + Math.random().toString(36).slice(2, 6),
          name: file.name,
          size: file.size,
          dataUrl,
          title: cleanTitle,
          scriptText: `${cleanTitle} について説明します。`
        };
      })
    );

    const failed = results.find(r => r.status === "rejected");
    if (failed) throw failed.reason;
    return results.map(r => r.value);
  }

  function renderImageDeckHtml(title, items) {
    const aiMod = global.PresenterAiBuilder;
    const motionCss = aiMod ? aiMod.INLINE_MOTION_CSS : "";
    const runtimeJs = aiMod ? aiMod.SHARED_SLIDE_RUNTIME_SNIPPET : "";

    const sections = items.map((item, idx) => {
      const activeCls = idx === 0 ? " active" : "";
      const numLabel = String(idx + 1).padStart(2, "0") + " / " + String(items.length).padStart(2, "0");
      return `
  <section class="slide img-slide${activeCls}" data-slide="${idx + 1}" style="padding:0;background:#111317;justify-content:center;align-items:center;">
    <img class="anim pace-steady" data-delay="100" src="${item.dataUrl}" alt="${escapeHtml(item.title)}" style="width:100%;height:100%;object-fit:contain;display:block;"/>
    <div style="position:absolute;top:14px;right:18px;font-size:12px;font-weight:800;color:rgba(255,255,255,0.72);background:rgba(0,0,0,0.45);padding:3px 9px;border-radius:999px;">${numLabel}</div>
  </section>`;
    }).join("\n");

    return `<!DOCTYPE html>
<html lang="ja">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width, initial-scale=1.0"/>
<title>${escapeHtml(title)}</title>
<style>${motionCss}</style>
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
    <span id="slide-counter">01 / ${String(items.length).padStart(2, "0")}</span>
    <span id="step-badge">Step 1/1</span>
    <button class="ctrl-btn active" id="btn-mode" type="button">ステップ</button>
    <button class="ctrl-btn" id="btn-replay" type="button">再生</button>
    <button class="ctrl-btn" id="btn-complete" type="button">完成</button>
  </div>
</div>
<script>${runtimeJs}<\/script>
</body>
</html>`;
  }

  function buildLoadedProjectFromImages({ title, targetDurationSec, items }) {
    if (!Array.isArray(items) || items.length === 0) {
      throw new Error("スライド画像を1枚以上追加してください。");
    }
    const cleanTitle = String(title || "画像スライド発表").trim() || "画像スライド発表";
    const totalDur = Math.max(30, Math.min(7200, Math.round(Number(targetDurationSec) || items.length * 45)));
    const slug = sanitizeId(cleanTitle) + "_" + Date.now().toString(36).slice(-4);
    const deckHtml = renderImageDeckHtml(cleanTitle, items);

    let cursor = 0;
    const slides = items.map((item, idx) => {
      const startSec = cursor;
      const isLast = idx === items.length - 1;
      const slice = Math.max(5, Math.round(totalDur / items.length));
      const endSec = isLast ? Math.max(startSec + 5, totalDur) : (startSec + slice);
      cursor = endSec;
      return {
        id: idx + 1,
        isMa: false,
        block: "スライド " + String(idx + 1).padStart(2, "0"),
        title: item.title || ("スライド " + (idx + 1)),
        purpose: "",
        startSec,
        endSec,
        beats: [
          {
            label: item.title || ("スライド " + (idx + 1)),
            cue: "画像スライド表示",
            text: item.scriptText || ""
          }
        ]
      };
    });

    const rawManifest = {
      schemaVersion: "1.0",
      projectId: slug,
      storageNamespace: slug,
      title: cleanTitle + "｜発表者UI",
      obsWindowTitle: "[OBS出力] " + cleanTitle,
      exportPrefix: slug,
      targetDurationSec: slides[slides.length - 1].endSec,
      warnBeforeSec: Math.min(60, Math.round(totalDur * 0.15)),
      decks: [
        { id: "main", label: "標準版", inlineHtml: deckHtml }
      ],
      slides,
      qa: null
    };

    const manifest = global.PresenterProjectLoader.validateManifest(rawManifest);
    return { manifest, deckHtmlMap: { main: deckHtml }, sourceLabel: "画像取込 (" + items.length + "枚)" };
  }

  global.PresenterImageBuilder = {
    MAX_FILES,
    MAX_SINGLE_BYTES,
    MAX_TOTAL_BYTES,
    filesToImageItems,
    buildLoadedProjectFromImages
  };
})(window);
