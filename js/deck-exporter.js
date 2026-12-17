/**
 * deck-exporter.js
 * Script-isolated static slide PDF print export and client-side OpenXML (.pptx)
 * editable presentation export without motion. Reuses PresenterAudio.buildZipBlob.
 */
(function(global) {
  const STAGE_W = 1280;
  const STAGE_H = 720;
  const SLIDE_EMU_W = 9144000;
  const SLIDE_EMU_H = 5143500;
  const EMU_PER_PX = SLIDE_EMU_W / STAGE_W;
  const MAX_SLIDES = 100;
  const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

  function pxToEmu(px) {
    return Math.round(Number(px || 0) * EMU_PER_PX);
  }

  function escapeXml(str) {
    return String(str || "")
      .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&apos;");
  }

  function parseRgba(cssColor) {
    if (!cssColor || cssColor === "transparent") return { hex: null, alpha: 0 };
    const m = String(cssColor).match(/rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)/i);
    if (!m) return { hex: null, alpha: 0 };
    const r = Math.max(0, Math.min(255, Math.round(Number(m[1]))));
    const g = Math.max(0, Math.min(255, Math.round(Number(m[2]))));
    const b = Math.max(0, Math.min(255, Math.round(Number(m[3]))));
    const a = m[4] !== undefined ? Number(m[4]) : 1;
    const hex = [r, g, b].map(v => v.toString(16).padStart(2, "0")).join("").toUpperCase();
    return { hex, alpha: a };
  }

  function buildStaticExportHtml(rawHtml, title) {
    const doc = new DOMParser().parseFromString(String(rawHtml || ""), "text/html");
    // Security: strip all executable script tags and inline event handlers
    doc.querySelectorAll("script").forEach(el => el.remove());
    doc.querySelectorAll("#controls, .controls").forEach(el => el.remove());
    doc.querySelectorAll("*").forEach(el => {
      for (const attr of Array.from(el.attributes)) {
        const name = attr.name.toLowerCase();
        if (name.startsWith("on")) {
          el.removeAttribute(attr.name);
        } else if ((name === "href" || name === "src") && /^\s*javascript:/i.test(attr.value)) {
          el.removeAttribute(attr.name);
        }
      }
    });

    // Snap countup numbers and reveal classes to final static state
    doc.querySelectorAll(".countup").forEach(el => {
      const target = el.getAttribute("data-target");
      if (target) {
        const prefix = el.getAttribute("data-prefix") || "";
        const suffix = el.getAttribute("data-suffix") || "";
        el.textContent = prefix + target + suffix;
      }
    });
    doc.querySelectorAll(".anim, .fade-in, .seg, .bar-fill, .draw, .strike, [data-delay]").forEach(el => {
      el.classList.add("shown");
    });

    if (title) {
      let titleEl = doc.querySelector("title");
      if (!titleEl) {
        titleEl = doc.createElement("title");
        doc.head.appendChild(titleEl);
      }
      titleEl.textContent = String(title);
    }

    const staticStyle = doc.createElement("style");
    staticStyle.textContent = `
      @page { size: 1280px 720px; margin: 0; }
      html, body {
        width: 1280px !important;
        height: auto !important;
        min-height: 0 !important;
        margin: 0 !important;
        padding: 0 !important;
        overflow: visible !important;
        background: #FFFFFF !important;
        -webkit-print-color-adjust: exact !important;
        print-color-adjust: exact !important;
      }
      #app, #viewport-shell {
        position: static !important;
        transform: none !important;
        top: auto !important;
        left: auto !important;
        width: 1280px !important;
        height: auto !important;
        overflow: visible !important;
        background: transparent !important;
        box-shadow: none !important;
      }
      #rail, #controls, .controls {
        display: none !important;
      }
      .slide {
        position: relative !important;
        display: flex !important;
        width: 1280px !important;
        height: 720px !important;
        page-break-after: always !important;
        break-after: page !important;
        overflow: hidden !important;
      }
      .slide:last-of-type {
        page-break-after: auto !important;
        break-after: auto !important;
      }
      .anim, .fade-in, .seg, .bar-fill, .draw, .strike, [data-delay] {
        opacity: 1 !important;
        transform: none !important;
        transition: none !important;
        animation: none !important;
      }
    `;
    doc.head.appendChild(staticStyle);

    return "<!DOCTYPE html>\n" + doc.documentElement.outerHTML;
  }

  function waitForDocumentAssets(doc) {
    const imgs = Array.from(doc.querySelectorAll("img"));
    const pending = imgs.map(img => {
      if (img.complete) return Promise.resolve();
      return new Promise(resolve => {
        img.addEventListener("load", resolve, { once: true });
        img.addEventListener("error", resolve, { once: true });
        setTimeout(resolve, 2500);
      });
    });
    const fontsReady = (doc.fonts && doc.fonts.ready) ? doc.fonts.ready.catch(() => {}) : Promise.resolve();
    return Promise.all([Promise.all(pending), fontsReady]);
  }

  async function exportSlidePdf(rawHtml, title) {
    if (!rawHtml) throw new Error("スライドデータが読み込まれていません。");
    const staticHtml = buildStaticExportHtml(rawHtml, title || "slides");

    const old = document.getElementById("printExportFrame");
    if (old) old.remove();

    const frame = document.createElement("iframe");
    frame.id = "printExportFrame";
    frame.title = "スライドPDF印刷プレビュー";
    frame.style.cssText = "position:fixed;width:1280px;height:720px;left:-9999px;top:0;border:0;opacity:0;pointer-events:none;";

    const loaded = new Promise(resolve => {
      frame.addEventListener("load", resolve, { once: true });
    });
    frame.srcdoc = staticHtml;
    document.body.appendChild(frame);
    await loaded;

    const frameWin = frame.contentWindow;
    const frameDoc = frame.contentDocument;
    if (!frameWin || !frameDoc) {
      frame.remove();
      throw new Error("印刷プレビューを生成できませんでした。");
    }

    await waitForDocumentAssets(frameDoc);
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));

    const slidesCount = frameDoc.querySelectorAll(".slide").length;
    if (slidesCount === 0) {
      frame.remove();
      throw new Error("書き出し対象の `.slide` 要素が見つかりませんでした。");
    }

    const cleanup = () => {
      setTimeout(() => { if (frame.parentNode) frame.remove(); }, 500);
    };
    frameWin.addEventListener("afterprint", cleanup, { once: true });
    setTimeout(cleanup, 60000);

    frameWin.focus();
    frameWin.print();
    return { slidesCount };
  }

  function decodeDataUrlBytes(dataUrl) {
    const m = String(dataUrl || "").match(/^data:([^;,]+)?(?:;charset=[^;,]+)?(;base64)?,(.*)$/i);
    if (!m) return null;
    const mime = (m[1] || "application/octet-stream").toLowerCase();
    const isB64 = Boolean(m[2]);
    const body = m[3] || "";
    let bytes;
    if (isB64) {
      const bin = atob(body);
      bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    } else {
      bytes = new TextEncoder().encode(decodeURIComponent(body));
    }
    return { mime, bytes };
  }

  async function rasterizeElementToPng(imgOrSvg, targetW, targetH) {
    const scale = 2;
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(2, Math.round(targetW * scale));
    canvas.height = Math.max(2, Math.round(targetH * scale));
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;

    if (imgOrSvg.tagName.toLowerCase() === "svg") {
      const clone = imgOrSvg.cloneNode(true);
      clone.setAttribute("xmlns", "http://www.w3.org/2000/svg");
      clone.setAttribute("width", String(Math.round(targetW)));
      clone.setAttribute("height", String(Math.round(targetH)));
      const xml = new XMLSerializer().serializeToString(clone);
      const blob = new Blob([xml], { type: "image/svg+xml;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      try {
        const tmpImg = new Image();
        await new Promise((res, rej) => {
          tmpImg.onload = res;
          tmpImg.onerror = rej;
          tmpImg.src = url;
        });
        ctx.drawImage(tmpImg, 0, 0, canvas.width, canvas.height);
      } finally {
        URL.revokeObjectURL(url);
      }
    } else {
      ctx.drawImage(imgOrSvg, 0, 0, canvas.width, canvas.height);
    }

    const dataUrl = canvas.toDataURL("image/png");
    const decoded = decodeDataUrlBytes(dataUrl);
    if (!decoded) return null;
    return { ext: "png", bytes: decoded.bytes };
  }

  async function extractImageAsset(el, rect) {
    const tag = el.tagName.toLowerCase();
    if (tag === "img") {
      const src = el.getAttribute("src") || "";
      if (src.startsWith("data:image/png") || src.startsWith("data:image/jpeg") || src.startsWith("data:image/jpg")) {
        const decoded = decodeDataUrlBytes(src);
        if (decoded && decoded.bytes.length <= MAX_IMAGE_BYTES) {
          return {
            ext: decoded.mime.includes("png") ? "png" : "jpg",
            bytes: decoded.bytes
          };
        }
      }
      try {
        const png = await rasterizeElementToPng(el, rect.width, rect.height);
        if (png && png.bytes.length <= MAX_IMAGE_BYTES) return png;
      } catch (e) {}
      return null;
    }
    if (tag === "svg") {
      try {
        const png = await rasterizeElementToPng(el, rect.width, rect.height);
        if (png && png.bytes.length <= MAX_IMAGE_BYTES) return png;
      } catch (e) {}
    }
    return null;
  }

  function hasBlockLikeChildren(el, win) {
    for (const child of el.children) {
      const disp = win.getComputedStyle(child).display;
      if (!disp || disp === "none") continue;
      if (disp !== "inline" && disp !== "inline-block") return true;
      if (disp === "inline-block" && child.tagName.toLowerCase() !== "span") return true;
      if (hasBlockLikeChildren(child, win)) return true;
    }
    return false;
  }

  function getDirectVisualText(el, win) {
    const style = win.getComputedStyle(el);
    if (style.display === "none" || style.visibility === "hidden" || Number(style.opacity) === 0) return "";
    // Prefer innerText so CSS line breaks and white-space are respected cleanly
    const raw = (el.innerText || el.textContent || "").replace(/\r\n/g, "\n");
    return raw.replace(/\n{3,}/g, "\n\n").trim();
  }

  async function measureSlidesForPptx(rawHtml) {
    const staticHtml = buildStaticExportHtml(rawHtml, "pptx-measure");

    const old = document.getElementById("pptxMeasureFrame");
    if (old) old.remove();

    const frame = document.createElement("iframe");
    frame.id = "pptxMeasureFrame";
    frame.style.cssText = "position:fixed;width:1280px;height:720px;left:-9999px;top:0;border:0;visibility:hidden;pointer-events:none;";

    const loaded = new Promise(resolve => {
      frame.addEventListener("load", resolve, { once: true });
    });
    frame.srcdoc = staticHtml;
    document.body.appendChild(frame);
    await loaded;

    const win = frame.contentWindow;
    const doc = frame.contentDocument;
    if (!win || !doc) {
      frame.remove();
      throw new Error("スライド計測用の領域を作成できませんでした。");
    }

    await waitForDocumentAssets(doc);

    try {
      const slideEls = Array.from(doc.querySelectorAll(".slide"));
      if (slideEls.length === 0) {
        throw new Error("書き出し対象の `.slide` 要素が見つかりませんでした。");
      }
      if (slideEls.length > MAX_SLIDES) {
        throw new Error("PPTX出力の上限（100スライド）を超えています。");
      }

      // Inspect #rail-fill if visible progress bar exists
      const slidesOut = [];

      for (let i = 0; i < slideEls.length; i++) {
        // Show strictly 1 slide inside 1280x720 stage for accurate measurement
        slideEls.forEach((s, idx) => {
          s.style.setProperty("display", idx === i ? "flex" : "none", "important");
          s.style.setProperty("position", "relative", "important");
        });
        await new Promise(r => requestAnimationFrame(r));

        const slideEl = slideEls[i];
        const stageRect = slideEl.getBoundingClientRect();
        const slideBg = parseRgba(win.getComputedStyle(slideEl).backgroundColor);
        const bgHex = (slideBg.alpha > 0.1 && slideBg.hex) ? slideBg.hex : "FFFFFF";

        const items = [];
        const walk = async (el, inheritedBgHex) => {
          const tag = el.tagName.toLowerCase();
          if (tag === "script" || tag === "style" || tag === "noscript") return;
          const st = win.getComputedStyle(el);
          if (st.display === "none" || st.visibility === "hidden" || Number(st.opacity) === 0) return;

          const rect = el.getBoundingClientRect();
          if (rect.width < 1 || rect.height < 1) return;
          const relX = rect.left - stageRect.left;
          const relY = rect.top - stageRect.top;
          if (relX > STAGE_W + 40 || relY > STAGE_H + 40 || relX + rect.width < -40 || relY + rect.height < -40) return;

          // Atomic rasterizable nodes: <img> and <svg>
          if (tag === "img" || tag === "svg") {
            const media = await extractImageAsset(el, rect);
            if (media) {
              items.push({
                kind: "image",
                x: relX, y: relY, w: rect.width, h: rect.height,
                ext: media.ext, bytes: media.bytes
              });
              return;
            }
            if (tag === "img") return;
          }

          // Shape/container borders & backgrounds
          const bg = parseRgba(st.backgroundColor);
          const hasFill = el !== slideEl && bg.alpha > 0.08 && bg.hex && bg.hex !== inheritedBgHex;
          const bTop = parseFloat(st.borderTopWidth) || 0;
          const bRight = parseFloat(st.borderRightWidth) || 0;
          const bBottom = parseFloat(st.borderBottomWidth) || 0;
          const bLeft = parseFloat(st.borderLeftWidth) || 0;
          const cTop = parseRgba(st.borderTopColor);
          const cBottom = parseRgba(st.borderBottomColor);
          const cLeft = parseRgba(st.borderLeftColor);
          const cRight = parseRgba(st.borderRightColor);

          const hasFullBorder = bTop >= 0.75 && bRight >= 0.75 && bBottom >= 0.75 && bLeft >= 0.75 && cTop.alpha > 0.08;
          const nextBgHex = hasFill ? bg.hex : inheritedBgHex;

          const isLeafText = el !== slideEl && !hasBlockLikeChildren(el, win);
          const leafTxt = isLeafText ? getDirectVisualText(el, win) : "";

          if (hasFill || hasFullBorder) {
            const fillHex = hasFill ? bg.hex : null;
            const borderHex = hasFullBorder ? cTop.hex : null;
            const borderPt = hasFullBorder ? Math.max(0.75, bTop * 0.75) : 0;
            // If this element is both a solid card/tag AND a leaf text element (e.g. .tag pill or .summary-bar), attach text inside it
            if (isLeafText && leafTxt) {
              const txtClr = parseRgba(st.color).hex || "1F1F1F";
              const fontPx = parseFloat(st.fontSize) || 16;
              const bold = (parseInt(st.fontWeight, 10) || 400) >= 600 || st.fontWeight === "bold";
              const align = st.textAlign === "center" ? "ctr" : (st.textAlign === "right" ? "r" : "l");
              items.push({
                kind: "textbox",
                x: relX, y: relY, w: rect.width, h: rect.height,
                fillHex, borderHex, borderPt,
                text: leafTxt,
                colorHex: txtClr,
                fontPt: Math.max(8, Math.round(fontPx * 0.75)),
                bold,
                align,
                padLeft: parseFloat(st.paddingLeft) || 0,
                padRight: parseFloat(st.paddingRight) || 0,
                padTop: parseFloat(st.paddingTop) || 0,
                padBottom: parseFloat(st.paddingBottom) || 0,
                vCenter: st.display === "flex" || st.display === "inline-flex"
              });
              // Draw accent left bar if distinctly thicker than full border
              if (bLeft >= 3 && bLeft > bTop && cLeft.alpha > 0.08 && cLeft.hex !== borderHex) {
                items.push({ kind: "rect", x: relX, y: relY, w: bLeft, h: rect.height, fillHex: cLeft.hex, borderHex: null, borderPt: 0 });
              }
              return;
            }
            items.push({
              kind: "rect",
              x: relX, y: relY, w: rect.width, h: rect.height,
              fillHex, borderHex, borderPt
            });
          }

          // Side-only borders (e.g. .head-row bottom hairline or .lead-box/.plain-item left bar)
          if (!hasFullBorder) {
            if (bBottom >= 0.75 && cBottom.alpha > 0.08 && bTop < 0.5) {
              items.push({ kind: "rect", x: relX, y: relY + rect.height - bBottom, w: rect.width, h: Math.max(1.2, bBottom), fillHex: cBottom.hex, borderHex: null, borderPt: 0 });
            }
            if (bLeft >= 2 && cLeft.alpha > 0.08 && bRight < 0.5) {
              items.push({ kind: "rect", x: relX, y: relY, w: bLeft, h: rect.height, fillHex: cLeft.hex, borderHex: null, borderPt: 0 });
            }
          } else if (bLeft >= 3 && bLeft > bTop && cLeft.alpha > 0.08 && cLeft.hex !== cTop.hex) {
            items.push({ kind: "rect", x: relX, y: relY, w: bLeft, h: rect.height, fillHex: cLeft.hex, borderHex: null, borderPt: 0 });
          }

          if (isLeafText && leafTxt) {
            const txtClr = parseRgba(st.color).hex || "1F1F1F";
            const fontPx = parseFloat(st.fontSize) || 16;
            const bold = (parseInt(st.fontWeight, 10) || 400) >= 600 || st.fontWeight === "bold";
            const align = st.textAlign === "center" ? "ctr" : (st.textAlign === "right" ? "r" : "l");
            items.push({
              kind: "textbox",
              x: relX, y: relY, w: rect.width, h: rect.height,
              fillHex: null, borderHex: null, borderPt: 0,
              text: leafTxt,
              colorHex: txtClr,
              fontPt: Math.max(8, Math.round(fontPx * 0.75)),
              bold,
              align,
              padLeft: parseFloat(st.paddingLeft) || 0,
              padRight: parseFloat(st.paddingRight) || 0,
              padTop: parseFloat(st.paddingTop) || 0,
              padBottom: parseFloat(st.paddingBottom) || 0,
              vCenter: false
            });
            return;
          }

          // Flex/grid row whose children are inline spans (e.g. .choice-box with 2 horizontal spans)
          if (el !== slideEl && (st.display === "flex" || st.display === "inline-flex" || st.display === "grid") && el.children.length > 0) {
            for (const ch of el.children) {
              await walk(ch, nextBgHex);
            }
            return;
          }

          // Direct stray text nodes mixed with element children
          for (const node of el.childNodes) {
            if (node.nodeType === Node.ELEMENT_NODE) {
              await walk(node, nextBgHex);
            } else if (node.nodeType === Node.TEXT_NODE && node.textContent && node.textContent.trim()) {
              try {
                const rng = doc.createRange();
                rng.selectNodeContents(node);
                const tr = rng.getBoundingClientRect();
                if (tr.width >= 1 && tr.height >= 1) {
                  const txtClr = parseRgba(st.color).hex || "1F1F1F";
                  const fontPx = parseFloat(st.fontSize) || 16;
                  const bold = (parseInt(st.fontWeight, 10) || 400) >= 600 || st.fontWeight === "bold";
                  const align = st.textAlign === "center" ? "ctr" : (st.textAlign === "right" ? "r" : "l");
                  items.push({
                    kind: "textbox",
                    x: tr.left - stageRect.left,
                    y: tr.top - stageRect.top,
                    w: tr.width + 6,
                    h: tr.height + 4,
                    fillHex: null, borderHex: null, borderPt: 0,
                    text: node.textContent.trim(),
                    colorHex: txtClr,
                    fontPt: Math.max(8, Math.round(fontPx * 0.75)),
                    bold,
                    align,
                    padLeft: 0, padRight: 0, padTop: 0, padBottom: 0, vCenter: false
                  });
                }
              } catch (e) {}
            }
          }
        };

        await walk(slideEl, bgHex);
        slidesOut.push({ bgHex, items });
      }
      return slidesOut;
    } finally {
      frame.remove();
    }
  }

  function buildParagraphsXml(text, fontPt, bold, colorHex, align) {
    const lines = String(text || "").split("\n");
    const sz = Math.max(600, Math.min(20000, Math.round(fontPt * 100)));
    return lines.map(line => {
      const esc = escapeXml(line);
      return `<a:p><a:pPr algn="${align || "l"}"/><a:r><a:rPr lang="ja-JP" altLang="en-US" sz="${sz}" b="${bold ? "1" : "0"}" dirty="0"><a:solidFill><a:srgbClr val="${colorHex || "1F1F1F"}"/></a:solidFill><a:latin typeface="Arial"/><a:ea typeface="Meiryo"/><a:cs typeface="Arial"/></a:rPr><a:t>${esc}</a:t></a:r></a:p>`;
    }).join("");
  }

  function buildPptxEntriesFromMeasuredSlides(measuredSlides) {
    const mediaFiles = [];
    let mediaCounter = 0;

    const slideXmlEntries = [];
    const slideRelEntries = [];
    const contentTypesSlideOverrides = [];
    const presSlideListXml = [];
    const presRelListXml = [];

    const usedExtensions = new Set();

    measuredSlides.forEach((sl, sIdx) => {
      const slideNum = sIdx + 1;
      let shapeId = 2;
      const shapesXml = [];
      const slideRels = [
        `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>`
      ];
      let relIdNum = 2;

      for (const item of sl.items) {
        const x = Math.max(0, pxToEmu(item.x));
        const y = Math.max(0, pxToEmu(item.y));
        const cx = Math.max(pxToEmu(2), pxToEmu(item.w));
        const cy = Math.max(pxToEmu(2), pxToEmu(item.h));
        const id = shapeId++;

        if (item.kind === "image") {
          mediaCounter++;
          const ext = item.ext === "jpg" ? "jpg" : "png";
          usedExtensions.add(ext);
          const mediaName = `ppt/media/image${mediaCounter}.${ext}`;
          mediaFiles.push({ name: mediaName, bytes: item.bytes });
          const rId = `rId${relIdNum++}`;
          slideRels.push(`<Relationship Id="${rId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/image${mediaCounter}.${ext}"/>`);
          shapesXml.push(
            `<p:pic><p:nvPicPr><p:cNvPr id="${id}" name="Image ${id}"/><p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="${rId}"/><a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr><a:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:pic>`
          );
          continue;
        }

        const fillXml = item.fillHex
          ? `<a:solidFill><a:srgbClr val="${item.fillHex}"/></a:solidFill>`
          : `<a:noFill/>`;
        const lnXml = (item.borderHex && item.borderPt > 0)
          ? `<a:ln w="${Math.round(item.borderPt * 12700)}"><a:solidFill><a:srgbClr val="${item.borderHex}"/></a:solidFill></a:ln>`
          : `<a:ln><a:noFill/></a:ln>`;

        if (item.kind === "rect") {
          shapesXml.push(
            `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="Shape ${id}"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom>${fillXml}${lnXml}</p:spPr></p:sp>`
          );
          continue;
        }

        if (item.kind === "textbox") {
          const padL = pxToEmu(item.padLeft || 0);
          const padR = pxToEmu(item.padRight || 0);
          const padT = pxToEmu(item.padTop || 0);
          const padB = pxToEmu(item.padBottom || 0);
          const anchor = item.vCenter ? "ctr" : "t";
          const paras = buildParagraphsXml(item.text, item.fontPt, item.bold, item.colorHex, item.align);
          // Slightly widen text box by 8px to absorb cross-engine Japanese font glyph differences without unintended line wrap
          const safeCx = cx + pxToEmu(8);
          shapesXml.push(
            `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="TextBox ${id}"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${safeCx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom>${fillXml}${lnXml}</p:spPr><p:txBody><a:bodyPr wrap="square" lIns="${padL}" tIns="${padT}" rIns="${padR}" bIns="${padB}" anchor="${anchor}"/><a:lstStyle/>${paras}</p:txBody></p:sp>`
          );
        }
      }

      const slideXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld>
    <p:bg><p:bgPr><a:solidFill><a:srgbClr val="${sl.bgHex || "FFFFFF"}"/></a:solidFill><a:effectLst/></p:bgPr></p:bg>
    <p:spTree>
      <p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
      <p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>
      ${shapesXml.join("\n      ")}
    </p:spTree>
  </p:cSld>
  <p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>
</p:sld>`;

      const slideRelXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  ${slideRels.join("\n  ")}
</Relationships>`;

      slideXmlEntries.push({ name: `ppt/slides/slide${slideNum}.xml`, bytes: slideXml });
      slideRelEntries.push({ name: `ppt/slides/_rels/slide${slideNum}.xml.rels`, bytes: slideRelXml });
      contentTypesSlideOverrides.push(`<Override PartName="/ppt/slides/slide${slideNum}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>`);

      const presRid = `rId${slideNum + 2}`;
      const slideId = 255 + slideNum;
      presSlideListXml.push(`<p:sldId id="${slideId}" r:id="${presRid}"/>`);
      presRelListXml.push(`<Relationship Id="${presRid}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide${slideNum}.xml"/>`);
    });

    const imageTypeDefaults = [
      usedExtensions.has("png") ? `<Default Extension="png" ContentType="image/png"/>` : "",
      usedExtensions.has("jpg") ? `<Default Extension="jpg" ContentType="image/jpeg"/>` : ""
    ].filter(Boolean).join("\n  ");

    const contentTypesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  ${imageTypeDefaults}
  <Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>
  <Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml"/>
  <Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml"/>
  <Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>
  ${contentTypesSlideOverrides.join("\n  ")}
</Types>`;

    const rootRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/>
</Relationships>`;

    const presentationXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:presentation xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst>
  <p:sldIdLst>
    ${presSlideListXml.join("\n    ")}
  </p:sldIdLst>
  <p:sldSz cx="${SLIDE_EMU_W}" cy="${SLIDE_EMU_H}" type="screen16x9"/>
  <p:notesSz cx="6858000" cy="9144000"/>
</p:presentation>`;

    const presentationRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="slideMasters/slideMaster1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="theme/theme1.xml"/>
  ${presRelListXml.join("\n  ")}
</Relationships>`;

    const slideMasterXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sldMaster xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld>
    <p:bg><p:bgRef idx="1001"><a:schemeClr val="bg1"/></p:bgRef></p:bg>
    <p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr></p:spTree>
  </p:cSld>
  <p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>
  <p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst>
</p:sldMaster>`;

    const slideMasterRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="../theme/theme1.xml"/>
</Relationships>`;

    const slideLayoutXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sldLayout xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" type="blank" preserve="1">
  <p:cSld name="Blank"><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr></p:spTree></p:cSld>
  <p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>
</p:sldLayout>`;

    const slideLayoutRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="../slideMasters/slideMaster1.xml"/>
</Relationships>`;

    const themeXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="Presenter Studio Theme">
  <a:themeElements>
    <a:clrScheme name="CUD"><a:dk1><a:srgbClr val="1F1F1F"/></a:dk1><a:lt1><a:srgbClr val="FFFFFF"/></a:lt1><a:dk2><a:srgbClr val="282828"/></a:dk2><a:lt2><a:srgbClr val="F3F3F1"/></a:lt2><a:accent1><a:srgbClr val="2E66B8"/></a:accent1><a:accent2><a:srgbClr val="C94A4A"/></a:accent2><a:accent3><a:srgbClr val="E8C547"/></a:accent3><a:accent4><a:srgbClr val="4A4A4A"/></a:accent4><a:accent5><a:srgbClr val="64748B"/></a:accent5><a:accent6><a:srgbClr val="D8D8D8"/></a:accent6><a:hlink><a:srgbClr val="2E66B8"/></a:hlink><a:folHlink><a:srgbClr val="4A4A4A"/></a:folHlink></a:clrScheme>
    <a:fontScheme name="Japanese Sans"><a:majorFont><a:latin typeface="Arial"/><a:ea typeface="Meiryo"/><a:cs typeface="Arial"/></a:majorFont><a:minorFont><a:latin typeface="Arial"/><a:ea typeface="Meiryo"/><a:cs typeface="Arial"/></a:minorFont></a:fontScheme>
    <a:fmtScheme name="Simple"><a:fillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:fillStyleLst><a:lnStyleLst><a:ln w="9525"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln><a:ln w="25400"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln><a:ln w="38100"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln></a:lnStyleLst><a:effectStyleLst><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle></a:effectStyleLst><a:bgFillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:bgFillStyleLst></a:fmtScheme>
  </a:themeElements>
</a:theme>`;

    return [
      { name: "[Content_Types].xml", bytes: contentTypesXml },
      { name: "_rels/.rels", bytes: rootRelsXml },
      { name: "ppt/presentation.xml", bytes: presentationXml },
      { name: "ppt/_rels/presentation.xml.rels", bytes: presentationRelsXml },
      { name: "ppt/slideMasters/slideMaster1.xml", bytes: slideMasterXml },
      { name: "ppt/slideMasters/_rels/slideMaster1.xml.rels", bytes: slideMasterRelsXml },
      { name: "ppt/slideLayouts/slideLayout1.xml", bytes: slideLayoutXml },
      { name: "ppt/slideLayouts/_rels/slideLayout1.xml.rels", bytes: slideLayoutRelsXml },
      { name: "ppt/theme/theme1.xml", bytes: themeXml },
      ...slideXmlEntries,
      ...slideRelEntries,
      ...mediaFiles
    ];
  }

  async function exportPptx(rawHtml, fileBaseName) {
    if (!rawHtml) throw new Error("スライドデータが読み込まれていません。");
    if (!global.PresenterAudio || typeof global.PresenterAudio.buildZipBlob !== "function") {
      throw new Error("ZIP生成モジュールが利用できません。");
    }

    const measuredSlides = await measureSlidesForPptx(rawHtml);
    const entries = buildPptxEntriesFromMeasuredSlides(measuredSlides);
    const pptxBlob = global.PresenterAudio.buildZipBlob(
      entries,
      "application/vnd.openxmlformats-officedocument.presentationml.presentation"
    );
    const safePrefix = String(fileBaseName || "presentation").replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 64) || "presentation";
    const fname = safePrefix + "_slides.pptx";
    global.PresenterAudio.triggerBlobDownload(pptxBlob, fname);
    return { filename: fname, slidesCount: measuredSlides.length, byteLength: pptxBlob.size };
  }

  global.PresenterExporter = {
    buildStaticExportHtml,
    exportSlidePdf,
    buildPptxEntriesFromMeasuredSlides,
    exportPptx
  };
})(window);
