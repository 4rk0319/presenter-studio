/**
 * pdf-deck-importer.js
 * Lazy-loads bundled PDF.js (vendor/pdf.min.js) only when the user imports a PDF,
 * renders each page to an offscreen canvas inside the browser (zero server upload),
 * and returns items compatible with PresenterImageBuilder.
 */
(function(global) {
  const PDFJS_SCRIPT_SRC = "vendor/pdf.min.js";
  const PDFJS_WORKER_SRC = "vendor/pdf.worker.min.js";
  const MAX_PDF_BYTES = 50 * 1024 * 1024; // 50 MB

  let pdfJsPromise = null;

  function loadPdfJs() {
    if (global.pdfjsLib && typeof global.pdfjsLib.getDocument === "function") {
      return Promise.resolve(global.pdfjsLib);
    }
    if (pdfJsPromise) return pdfJsPromise;

    pdfJsPromise = new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = PDFJS_SCRIPT_SRC;
      script.async = true;
      script.onload = () => {
        if (!global.pdfjsLib || typeof global.pdfjsLib.getDocument !== "function") {
          pdfJsPromise = null;
          reject(new Error("PDF解析ライブラリの初期化に失敗しました。"));
          return;
        }
        try {
          global.pdfjsLib.GlobalWorkerOptions.workerSrc = PDFJS_WORKER_SRC;
        } catch (e) {}
        resolve(global.pdfjsLib);
      };
      script.onerror = () => {
        pdfJsPromise = null;
        reject(new Error("PDF解析ライブラリ（vendor/pdf.min.js）を読み込めませんでした。"));
      };
      document.head.appendChild(script);
    });

    return pdfJsPromise;
  }

  function estimateDataUrlBytes(dataUrl) {
    const idx = dataUrl.indexOf(",");
    const bodyLen = idx >= 0 ? (dataUrl.length - idx - 1) : dataUrl.length;
    return Math.round(bodyLen * 0.75);
  }

  function canvasToCompactDataUrl(canvas) {
    try {
      const webp = canvas.toDataURL("image/webp", 0.9);
      if (webp && webp.startsWith("data:image/webp")) return webp;
    } catch (e) {}
    return canvas.toDataURL("image/jpeg", 0.9);
  }

  async function openPdfDocument(pdfjsLib, uint8Data) {
    const isFileProto = global.location && global.location.protocol === "file:";
    if (!isFileProto) {
      try {
        return await pdfjsLib.getDocument({ data: uint8Data.slice() }).promise;
      } catch (err) {
        // Fallback to main-thread mode if worker fails (e.g., strict CSP or sandboxed origin)
      }
    }
    return await pdfjsLib.getDocument({ data: uint8Data, disableWorker: true }).promise;
  }

  async function pdfFileToImageItems(file, opts = {}) {
    if (!file) throw new Error("PDFファイルが選択されていません。");
    const isPdf = file.type === "application/pdf" || /\.pdf$/i.test(file.name || "");
    if (!isPdf) {
      throw new Error("PDFファイル（.pdf）を選択してください。");
    }
    if (file.size > MAX_PDF_BYTES) {
      throw new Error("PDFファイルサイズが上限（50MB）を超えています。");
    }

    const currentCount = Number(opts.currentCount || 0);
    const currentBytes = Number(opts.currentBytes || 0);
    const imgBuilder = global.PresenterImageBuilder;
    const maxFiles = imgBuilder ? imgBuilder.MAX_FILES : 50;
    const maxTotalBytes = imgBuilder ? imgBuilder.MAX_TOTAL_BYTES : (50 * 1024 * 1024);
    const onProgress = typeof opts.onProgress === "function" ? opts.onProgress : null;

    if (onProgress) onProgress(0, 0, "PDFライブラリを読み込み中…");
    const pdfjsLib = await loadPdfJs();

    const buffer = await file.arrayBuffer();
    const uint8Data = new Uint8Array(buffer);
    const pdfDoc = await openPdfDocument(pdfjsLib, uint8Data);
    const numPages = pdfDoc.numPages || 0;

    if (numPages === 0) {
      throw new Error("PDFにページが含まれていません。");
    }
    if (currentCount + numPages > maxFiles) {
      throw new Error(`スライドは最大 ${maxFiles} 枚までです（現在 ${currentCount} 枚＋PDF ${numPages} ページ）。`);
    }

    const baseTitle = (file.name || "スライド").replace(/\.pdf$/i, "").replace(/[_-]+/g, " ").trim() || "PDFスライド";
    const items = [];
    let addedBytes = 0;

    for (let pageNum = 1; pageNum <= numPages; pageNum++) {
      if (onProgress) onProgress(pageNum, numPages, `PDFをスライド画像へ変換中…（${pageNum} / ${numPages} ページ）`);
      const page = await pdfDoc.getPage(pageNum);
      const baseVp = page.getViewport({ scale: 1 });
      const scale = Math.min(2.6, Math.max(1.2, 1920 / Math.max(1, baseVp.width)));
      const vp = page.getViewport({ scale });

      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(vp.width));
      canvas.height = Math.max(1, Math.round(vp.height));
      const ctx = canvas.getContext("2d", { alpha: false });
      if (!ctx) throw new Error("ブラウザのCanvas描画コンテキストを取得できませんでした。");
      ctx.fillStyle = "#FFFFFF";
      ctx.fillRect(0, 0, canvas.width, canvas.height);

      await page.render({ canvasContext: ctx, viewport: vp }).promise;
      const dataUrl = canvasToCompactDataUrl(canvas);
      const byteSize = estimateDataUrlBytes(dataUrl);
      addedBytes += byteSize;

      if (currentBytes + addedBytes > maxTotalBytes) {
        throw new Error("変換後の画像合計サイズが上限（50MB）を超えました。ページ数を減らしてお試しください。");
      }

      const pageTitle = `${baseTitle} (${pageNum}/${numPages})`;
      items.push({
        id: "pdf_" + Date.now() + "_" + pageNum + "_" + Math.random().toString(36).slice(2, 6),
        name: `${baseTitle}_p${String(pageNum).padStart(2, "0")}.webp`,
        size: byteSize,
        dataUrl,
        title: pageTitle,
        scriptText: `スライド ${pageNum} について説明します。`
      });

      // Release temporary canvas memory immediately
      canvas.width = 0;
      canvas.height = 0;
      if (typeof page.cleanup === "function") {
        try { page.cleanup(); } catch (e) {}
      }
    }

    if (typeof pdfDoc.destroy === "function") {
      try { await pdfDoc.destroy(); } catch (e) {}
    }
    return { baseTitle, items };
  }

  global.PresenterPdfImporter = {
    MAX_PDF_BYTES,
    pdfFileToImageItems
  };
})(window);
