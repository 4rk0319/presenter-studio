/**
 * deck-exporter.js
 * Script-isolated static slide PDF print export and layout-preserving high-DPI
 * OpenXML (.pptx) export without motion. Reuses PresenterAudio.buildZipBlob.
 */
(function(global) {
  const STAGE_W = 1280;
  const STAGE_H = 720;
  const EXPORT_SCALE = 2; // 2560x1440 crisp QHD PNG per 16:9 slide
  const SLIDE_EMU_W = 9144000;
  const SLIDE_EMU_H = 5143500;
  const EMU_PER_PX = SLIDE_EMU_W / STAGE_W;
  const MAX_SLIDES = 100;
  const MAX_IMAGE_BYTES = 12 * 1024 * 1024;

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

  function bytesToBase64(bytes) {
    let bin = "";
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    return btoa(bin);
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

  function sanitizeDeckDocument(rawHtml, title, opts) {
    const doc = new DOMParser().parseFromString(String(rawHtml || ""), "text/html");
    doc.querySelectorAll("script, link[rel='stylesheet']").forEach(el => {
      if (el.tagName.toLowerCase() === "script") el.remove();
    });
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

    // Snap animated counters and reveal classes to final static state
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

    const forPdf = Boolean(opts && opts.forPdf);
    const staticStyle = doc.createElement("style");
    staticStyle.textContent = `
      ${forPdf ? "@page { size: 1280px 720px; margin: 0; }" : ""}
      html, body {
        width: 1280px !important;
        ${forPdf ? "height: auto !important; overflow: visible !important;" : "height: 720px !important; overflow: hidden !important;"}
        min-height: 0 !important;
        margin: 0 !important;
        padding: 0 !important;
        background: transparent !important;
        -webkit-print-color-adjust: exact !important;
        print-color-adjust: exact !important;
      }
      #app, #viewport-shell {
        position: relative !important;
        transform: none !important;
        top: 0 !important;
        left: 0 !important;
        width: 1280px !important;
        ${forPdf ? "height: auto !important; overflow: visible !important;" : "height: 720px !important; overflow: hidden !important;"}
        box-shadow: none !important;
      }
      #controls, .controls { display: none !important; }
      ${forPdf ? `
      #rail { display: none !important; }
      .slide {
        position: relative !important;
        display: flex !important;
        width: 1280px !important;
        height: 720px !important;
        page-break-after: always !important;
        break-after: page !important;
        overflow: hidden !important;
      }
      .slide:last-of-type { page-break-after: auto !important; break-after: auto !important; }
      ` : ""}
      .anim, .fade-in, .seg, .bar-fill, .draw, .strike, [data-delay] {
        opacity: 1 !important;
        transform: none !important;
        transition: none !important;
        animation: none !important;
      }
    `;
    doc.head.appendChild(staticStyle);
    return doc;
  }

  function buildStaticExportHtml(rawHtml, title) {
    const doc = sanitizeDeckDocument(rawHtml, title, { forPdf: true });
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

  async function inlineDocImagesForSvg(doc) {
    const imgs = Array.from(doc.querySelectorAll("img"));
    await Promise.allSettled(imgs.map(async (img) => {
      const src = img.getAttribute("src") || "";
      if (!src || src.startsWith("data:")) return;
      try {
        const res = await fetch(src, { cache: "no-store" });
        if (!res.ok) return;
        const blob = await res.blob();
        const dataUrl = await new Promise((resolve, reject) => {
          const fr = new FileReader();
          fr.onload = () => resolve(fr.result);
          fr.onerror = reject;
          fr.readAsDataURL(blob);
        });
        if (typeof dataUrl === "string") img.setAttribute("src", dataUrl);
      } catch (e) {
        // Fallback: if external image cannot be fetched cleanly, remove external src to avoid SVG canvas taint
        img.removeAttribute("src");
      }
    }));

    // Remove external <link> / @import in <style> inside SVG clone so foreignObject never stays tainted
    doc.querySelectorAll("link").forEach(el => el.remove());
    doc.querySelectorAll("style").forEach(st => {
      if (st.textContent) {
        st.textContent = st.textContent.replace(/@import\s+[^;]+;/gi, "");
      }
    });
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

    const loaded = new Promise(resolve => frame.addEventListener("load", resolve, { once: true }));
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

    const cleanup = () => setTimeout(() => { if (frame.parentNode) frame.remove(); }, 500);
    frameWin.addEventListener("afterprint", cleanup, { once: true });
    setTimeout(cleanup, 60000);

    frameWin.focus();
    frameWin.print();
    return { slidesCount };
  }

  function cloneSingleSlideXhtmlString(doc, slideIdx, totalSlides) {
    const xhtmlDoc = document.implementation.createDocument("http://www.w3.org/1999/xhtml", "html", null);
    const rootHtml = xhtmlDoc.documentElement;
    rootHtml.setAttribute("xmlns", "http://www.w3.org/1999/xhtml");
    rootHtml.setAttribute("lang", "ja");

    const importedHead = xhtmlDoc.importNode(doc.head, true);
    const importedBody = xhtmlDoc.importNode(doc.body, true);

    const railFill = importedBody.querySelector("#rail-fill");
    if (railFill) {
      railFill.style.width = (((slideIdx + 1) / Math.max(1, totalSlides)) * 100).toFixed(2) + "%";
    }

    const clonedSlides = Array.from(importedBody.querySelectorAll(".slide"));
    clonedSlides.forEach((sl, idx) => {
      if (idx === slideIdx) {
        sl.classList.add("active");
        sl.style.setProperty("display", "flex", "important");
        sl.style.setProperty("position", "relative", "important");
        sl.style.setProperty("inset", "auto", "important");
        sl.style.setProperty("width", "1280px", "important");
        sl.style.setProperty("height", "720px", "important");
      } else {
        sl.remove();
      }
    });

    rootHtml.appendChild(importedHead);
    rootHtml.appendChild(importedBody);
    return new XMLSerializer().serializeToString(rootHtml);
  }

  async function renderXhtmlSlideToPngBytes(xhtmlRootString, bgHex) {
    const svgString =
      `<svg xmlns="http://www.w3.org/2000/svg" width="${STAGE_W}" height="${STAGE_H}" viewBox="0 0 ${STAGE_W} ${STAGE_H}">` +
      `<foreignObject x="0" y="0" width="${STAGE_W}" height="${STAGE_H}">${xhtmlRootString}</foreignObject>` +
      `</svg>`;
    const svgBytes = new TextEncoder().encode(svgString);
    const dataUri = "data:image/svg+xml;base64," + bytesToBase64(svgBytes);

    const img = new Image();
    img.width = STAGE_W;
    img.height = STAGE_H;
    await new Promise((resolve, reject) => {
      img.onload = resolve;
      img.onerror = () => reject(new Error("SVGラスタライズに失敗しました"));
      img.src = dataUri;
    });

    const canvas = document.createElement("canvas");
    canvas.width = STAGE_W * EXPORT_SCALE;
    canvas.height = STAGE_H * EXPORT_SCALE;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Canvas 2Dコンテキストを取得できません。");

    ctx.fillStyle = "#" + (bgHex || "FFFFFF");
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

    const pngUrl = canvas.toDataURL("image/png");
    const decoded = decodeDataUrlBytes(pngUrl);
    if (!decoded || decoded.bytes.length === 0) {
      throw new Error("PNG画像データを生成できませんでした。");
    }
    return decoded.bytes;
  }

  function tryDirectImageSlideBytes(slideEl) {
    // Fast-path for image-only slides (image-deck-builder): preserve exact original full-bleed PNG/JPG bytes
    const imgs = slideEl.querySelectorAll("img");
    if (imgs.length !== 1) return null;
    const textLeft = (slideEl.textContent || "").trim();
    if (textLeft.length > 0) return null;
    const src = imgs[0].getAttribute("src") || "";
    if (!src.startsWith("data:image/png") && !src.startsWith("data:image/jpeg") && !src.startsWith("data:image/jpg")) {
      return null;
    }
    const decoded = decodeDataUrlBytes(src);
    if (!decoded || decoded.bytes.length > MAX_IMAGE_BYTES) return null;
    return { ext: decoded.mime.includes("png") ? "png" : "jpg", bytes: decoded.bytes };
  }

  async function renderSlidesForImagePptx(rawHtml) {
    const doc = sanitizeDeckDocument(rawHtml, "pptx-render", { forPdf: false });
    await inlineDocImagesForSvg(doc);

    const staticHtml = "<!DOCTYPE html>\n" + doc.documentElement.outerHTML;
    const old = document.getElementById("pptxMeasureFrame");
    if (old) old.remove();

    const frame = document.createElement("iframe");
    frame.id = "pptxMeasureFrame";
    frame.style.cssText = "position:fixed;width:1280px;height:720px;left:-9999px;top:0;border:0;visibility:hidden;pointer-events:none;";

    const loaded = new Promise(resolve => frame.addEventListener("load", resolve, { once: true }));
    frame.srcdoc = staticHtml;
    document.body.appendChild(frame);
    await loaded;

    const win = frame.contentWindow;
    const fdoc = frame.contentDocument;
    if (!win || !fdoc) {
      frame.remove();
      throw new Error("スライド描画用フレームを作成できませんでした。");
    }

    await waitForDocumentAssets(fdoc);

    try {
      const slideEls = Array.from(fdoc.querySelectorAll(".slide"));
      if (slideEls.length === 0) {
        throw new Error("書き出し対象の `.slide` 要素が見つかりませんでした。");
      }
      if (slideEls.length > MAX_SLIDES) {
        throw new Error("PPTX出力の上限（100スライド）を超えています。");
      }

      const slidesOut = [];
      for (let i = 0; i < slideEls.length; i++) {
        slideEls.forEach((s, idx) => s.style.setProperty("display", idx === i ? "flex" : "none", "important"));
        await new Promise(r => requestAnimationFrame(r));

        const slideEl = slideEls[i];
        const parsedBg = parseRgba(win.getComputedStyle(slideEl).backgroundColor);
        const bgHex = (parsedBg.alpha > 0.1 && parsedBg.hex) ? parsedBg.hex : "FFFFFF";

        const directImg = tryDirectImageSlideBytes(slideEl);
        if (directImg) {
          slidesOut.push({
            bgHex,
            items: [{ kind: "image", x: 0, y: 0, w: STAGE_W, h: STAGE_H, ext: directImg.ext, bytes: directImg.bytes }]
          });
          continue;
        }

        const xhtmlString = cloneSingleSlideXhtmlString(fdoc, i, slideEls.length);
        const pngBytes = await renderXhtmlSlideToPngBytes(xhtmlString, bgHex);
        if (pngBytes.length > MAX_IMAGE_BYTES) {
          throw new Error(`スライド ${i + 1} の画像サイズが上限を超えています。`);
        }

        slidesOut.push({
          bgHex,
          items: [{ kind: "image", x: 0, y: 0, w: STAGE_W, h: STAGE_H, ext: "png", bytes: pngBytes }]
        });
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

  function buildNotesParagraphsXml(noteText) {
    const lines = String(noteText || "").replace(/\r\n?/g, "\n").split("\n");
    return lines.map(line => {
      if (!line) return `<a:p><a:endParaRPr lang="ja-JP" dirty="0"/></a:p>`;
      return `<a:p><a:r><a:rPr lang="ja-JP" altLang="en-US" dirty="0"/><a:t>${escapeXml(line)}</a:t></a:r><a:endParaRPr lang="ja-JP" dirty="0"/></a:p>`;
    }).join("");
  }

  function buildPptxEntriesFromMeasuredSlides(measuredSlides, notesList) {
    const mediaFiles = [];
    let mediaCounter = 0;

    const slideXmlEntries = [];
    const slideRelEntries = [];
    const notesXmlEntries = [];
    const notesRelEntries = [];
    const contentTypesSlideOverrides = [];
    const presSlideListXml = [];
    const presRelListXml = [];
    const usedExtensions = new Set();
    const safeNotes = Array.isArray(notesList) ? notesList : [];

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
            `<p:pic><p:nvPicPr><p:cNvPr id="${id}" name="Slide ${slideNum} Image ${id}"/><p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="${rId}"/><a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr><a:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:pic>`
          );
          continue;
        }

        const fillXml = item.fillHex ? `<a:solidFill><a:srgbClr val="${item.fillHex}"/></a:solidFill>` : `<a:noFill/>`;
        const lnXml = (item.borderHex && item.borderPt > 0)
          ? `<a:ln w="${Math.round(item.borderPt * 12700)}"><a:solidFill><a:srgbClr val="${item.borderHex}"/></a:solidFill></a:ln>`
          : `<a:ln><a:noFill/></a:ln>`;

        if (item.kind === "rect") {
          shapesXml.push(
            `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="Shape ${id}"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom>${fillXml}${lnXml}</p:spPr></p:sp>`
          );
        } else if (item.kind === "textbox") {
          const paras = buildParagraphsXml(item.text, item.fontPt, item.bold, item.colorHex, item.align);
          shapesXml.push(
            `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="TextBox ${id}"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom>${fillXml}${lnXml}</p:spPr><p:txBody><a:bodyPr wrap="square"/><a:lstStyle/>${paras}</p:txBody></p:sp>`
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

      const noteText = typeof safeNotes[sIdx] === "string" ? safeNotes[sIdx].trim() : "";
      if (noteText) {
        const notesRid = `rId${relIdNum++}`;
        slideRels.push(`<Relationship Id="${notesRid}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide" Target="../notesSlides/notesSlide${slideNum}.xml"/>`);
        const notesParas = buildNotesParagraphsXml(noteText);
        const notesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:notes xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld>
    <p:spTree>
      <p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
      <p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>
      <p:sp>
        <p:nvSpPr><p:cNvPr id="2" name="Slide Image Placeholder 1"/><p:cNvSpPr><a:spLocks noGrp="1" noRot="1" noChangeAspect="1"/></p:cNvSpPr><p:nvPr><p:ph type="sldImg"/></p:nvPr></p:nvSpPr>
        <p:spPr/>
      </p:sp>
      <p:sp>
        <p:nvSpPr><p:cNvPr id="3" name="Notes Placeholder 2"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr>
        <p:spPr/>
        <p:txBody>
          <a:bodyPr/>
          <a:lstStyle/>
          ${notesParas}
        </p:txBody>
      </p:sp>
    </p:spTree>
  </p:cSld>
  <p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>
</p:notes>`;
        const notesRelXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="../slides/slide${slideNum}.xml"/>
</Relationships>`;
        notesXmlEntries.push({ name: `ppt/notesSlides/notesSlide${slideNum}.xml`, bytes: notesXml });
        notesRelEntries.push({ name: `ppt/notesSlides/_rels/notesSlide${slideNum}.xml.rels`, bytes: notesRelXml });
        contentTypesSlideOverrides.push(`<Override PartName="/ppt/notesSlides/notesSlide${slideNum}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.notesSlide+xml"/>`);
      }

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
      ...notesXmlEntries,
      ...notesRelEntries,
      ...mediaFiles
    ];
  }

  async function exportPptx(rawHtml, fileBaseName, notesList) {
    if (!rawHtml) throw new Error("スライドデータが読み込まれていません。");
    if (!global.PresenterAudio || typeof global.PresenterAudio.buildZipBlob !== "function") {
      throw new Error("ZIP生成モジュールが利用できません。");
    }

    const measuredSlides = await renderSlidesForImagePptx(rawHtml);
    const entries = buildPptxEntriesFromMeasuredSlides(measuredSlides, notesList);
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
