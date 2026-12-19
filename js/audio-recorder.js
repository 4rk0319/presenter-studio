/**
 * audio-recorder.js
 * Per-part mic recording, auto-split on step change, file upload,
 * IndexedDB persistence, WAV merge export, and ZIP bundle export.
 */
(function(global) {
  const AUDIO_STORE = "takes";
  const SPEED_OPTIONS = [1.0, 1.25, 1.5];

  const audioTakes = new Map();
  const partAudioPlayer = new Audio();

  const audioState = {
    recording: false,
    recKey: null,
    recSlideId: null,
    recBeatIdx: null,
    recStartedAt: 0,
    recTimerId: null,
    mediaRecorder: null,
    mediaStream: null,
    recChunks: [],
    audioCtx: null,
    analyser: null,
    meterRafId: null,
    playingKey: null,
    seqQueue: [],
    seqMode: null,
    speedIdx: 0,
    autoSplit: true,
    normalizeWav: true,
    prerollEnabled: false,
    pendingMic: false,
    startTimerOnRecStart: false
  };

  let ctxRef = null; // provided by presenter.js

  function getDbName() {
    return ctxRef ? ctxRef.getAudioDbName() : "presenter_studio_audio_v1";
  }

  function audioKey(slideId, beatIdx) {
    return "s" + slideId + "_b" + beatIdx;
  }

  function fmtAudioSec(sec) {
    const s = Math.max(0, Number(sec) || 0);
    if (s < 60) return s.toFixed(1) + "秒";
    const m = Math.floor(s / 60);
    const rem = Math.floor(s % 60);
    return m + "分" + String(rem).padStart(2, "0") + "秒";
  }

  function fmtClockMMSS(sec) {
    const s = Math.max(0, Math.floor(Number(sec) || 0));
    return Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0");
  }

  function openAudioDB(dbName) {
    return new Promise((resolve, reject) => {
      try {
        if (typeof indexedDB === "undefined") { reject(new Error("no indexedDB")); return; }
        const req = indexedDB.open(dbName, 1);
        req.onupgradeneeded = (e) => {
          const db = e.target.result;
          if (!db.objectStoreNames.contains(AUDIO_STORE)) {
            db.createObjectStore(AUDIO_STORE, { keyPath: "key" });
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      } catch (err) {
        reject(err);
      }
    });
  }

  function readAllFromDB(dbName) {
    return new Promise(async (resolve) => {
      try {
        const db = await openAudioDB(dbName);
        const tx = db.transaction(AUDIO_STORE, "readonly");
        const req = tx.objectStore(AUDIO_STORE).getAll();
        req.onsuccess = () => {
          const rows = req.result || [];
          try { db.close(); } catch (e) {}
          resolve(rows);
        };
        req.onerror = () => {
          try { db.close(); } catch (e) {}
          resolve([]);
        };
      } catch (e) {
        resolve([]);
      }
    });
  }

  function clearInMemoryTakes() {
    stopAudioPlayback(true);
    if (audioState.recording) stopMicRecording();
    audioTakes.forEach(t => {
      if (t && t.url) { try { URL.revokeObjectURL(t.url); } catch (e) {} }
    });
    audioTakes.clear();
  }

  async function loadAllAudioTakes() {
    clearInMemoryTakes();
    let rows = await readAllFromDB(getDbName());
    const legacyDb = ctxRef && ctxRef.getLegacyAudioDbName ? ctxRef.getLegacyAudioDbName() : "";
    if (rows.length === 0 && legacyDb && legacyDb !== getDbName()) {
      rows = await readAllFromDB(legacyDb);
    }
    rows.forEach(row => {
      if (row && row.key && row.blob) {
        row.url = URL.createObjectURL(row.blob);
        audioTakes.set(row.key, row);
      }
    });
    if (ctxRef) {
      ctxRef.onAudioChanged();
    }
  }

  async function saveAudioTakeToDB(take) {
    try {
      const db = await openAudioDB(getDbName());
      await new Promise((resolve) => {
        const tx = db.transaction(AUDIO_STORE, "readwrite");
        const { url, ...storable } = take;
        tx.objectStore(AUDIO_STORE).put(storable);
        tx.oncomplete = () => { try { db.close(); } catch (e) {} resolve(); };
        tx.onerror = () => { try { db.close(); } catch (e) {} resolve(); };
      });
    } catch (e) {}
  }

  async function deleteAudioTakeFromDB(key) {
    try {
      const db = await openAudioDB(getDbName());
      await new Promise((resolve) => {
        const tx = db.transaction(AUDIO_STORE, "readwrite");
        tx.objectStore(AUDIO_STORE).delete(key);
        tx.oncomplete = () => { try { db.close(); } catch (e) {} resolve(); };
        tx.onerror = () => { try { db.close(); } catch (e) {} resolve(); };
      });
    } catch (e) {}
  }

  function probeAudioDuration(url, fallbackSec) {
    return new Promise((resolve) => {
      const tmp = new Audio();
      let settled = false;
      const done = (val) => {
        if (settled) return;
        settled = true;
        resolve(Number.isFinite(val) && val > 0 && val < 7200 ? val : (fallbackSec || 0));
      };
      tmp.preload = "metadata";
      tmp.onloadedmetadata = () => {
        if (Number.isFinite(tmp.duration) && tmp.duration > 0) done(tmp.duration);
        else done(fallbackSec);
      };
      tmp.onerror = () => done(fallbackSec);
      setTimeout(() => done(fallbackSec), 1200);
      tmp.src = url;
    });
  }

  function stopAudioPlayback(clearQueue = true) {
    try { partAudioPlayer.pause(); } catch (e) {}
    audioState.playingKey = null;
    if (clearQueue) {
      audioState.seqQueue = [];
      audioState.seqMode = null;
    }
    updateAudioDockUI();
    updateRefAudioReviewBar();
  }

  function playTakeByKey(key, onFinish) {
    const take = audioTakes.get(key);
    if (!take || !take.url) {
      if (onFinish) onFinish();
      return;
    }
    if (audioState.recording) stopMicRecording();
    try { partAudioPlayer.pause(); } catch (e) {}
    partAudioPlayer.src = take.url;
    partAudioPlayer.playbackRate = SPEED_OPTIONS[audioState.speedIdx];
    audioState.playingKey = key;
    partAudioPlayer.onended = () => {
      if (audioState.seqQueue.length > 0) {
        playNextInSequence();
      } else {
        audioState.playingKey = null;
        audioState.seqMode = null;
        updateAudioDockUI();
        updateRefAudioReviewBar();
        if (onFinish) onFinish();
      }
    };
    partAudioPlayer.play().then(() => {
      updateAudioDockUI();
      updateRefAudioReviewBar();
    }).catch(() => {
      audioState.playingKey = null;
      audioState.seqQueue = [];
      audioState.seqMode = null;
      updateAudioDockUI();
      updateRefAudioReviewBar();
      ctxRef.showToast("音声の再生を開始できませんでした");
    });
  }

  function playNextInSequence() {
    if (audioState.seqQueue.length === 0) {
      stopAudioPlayback(true);
      ctxRef.showToast("連続再生が完了しました");
      return;
    }
    const next = audioState.seqQueue.shift();
    ctxRef.focusSlideBeat(next.slideId, next.beatIdx);
    playTakeByKey(next.key);
  }

  function togglePlayCurrentPart() {
    const s = ctxRef.getCurrentSlide();
    if (!s) return;
    const key = audioKey(s.id, ctxRef.getState().beatIdx);
    if (audioState.playingKey === key && !partAudioPlayer.paused) {
      stopAudioPlayback(true);
      return;
    }
    audioState.seqQueue = [];
    audioState.seqMode = null;
    if (!audioTakes.has(key)) {
      ctxRef.showToast("このパートにはまだ録音がありません");
      return;
    }
    playTakeByKey(key);
  }

  function togglePlaySlideSequence() {
    if (audioState.seqMode === "slide") {
      stopAudioPlayback(true);
      return;
    }
    const s = ctxRef.getCurrentSlide();
    if (!s) return;
    const queue = [];
    s.beats.forEach((_, idx) => {
      const k = audioKey(s.id, idx);
      if (audioTakes.has(k)) queue.push({ key: k, slideId: s.id, beatIdx: idx });
    });
    if (queue.length === 0) {
      ctxRef.showToast("このスライドには録音済みパートがありません");
      return;
    }
    audioState.seqMode = "slide";
    audioState.seqQueue = queue;
    playNextInSequence();
  }

  function togglePlayAllRecordedSequence() {
    if (audioState.seqMode === "all") {
      stopAudioPlayback(true);
      return;
    }
    const queue = [];
    ctxRef.getSlides().forEach((sl) => {
      sl.beats.forEach((_, idx) => {
        const k = audioKey(sl.id, idx);
        if (audioTakes.has(k)) queue.push({ key: k, slideId: sl.id, beatIdx: idx });
      });
    });
    if (queue.length === 0) {
      ctxRef.showToast("録音済みパートがまだありません");
      return;
    }
    audioState.seqMode = "all";
    audioState.seqQueue = queue;
    playNextInSequence();
  }

  function cleanupRecResources() {
    if (audioState.recTimerId) { clearInterval(audioState.recTimerId); audioState.recTimerId = null; }
    if (audioState.meterRafId) { cancelAnimationFrame(audioState.meterRafId); audioState.meterRafId = null; }
    if (audioState.mediaStream) {
      try { audioState.mediaStream.getTracks().forEach(t => t.stop()); } catch (e) {}
      audioState.mediaStream = null;
    }
    if (audioState.audioCtx) {
      try { audioState.audioCtx.close(); } catch (e) {}
      audioState.audioCtx = null;
      audioState.analyser = null;
    }
    const meter = document.getElementById("audioMeter");
    const fill = document.getElementById("audioMeterFill");
    if (meter) meter.classList.remove("active");
    if (fill) fill.style.width = "0%";
  }

  function pickRecorderMimeType() {
    const candidates = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg;codecs=opus"];
    for (const c of candidates) {
      if (typeof MediaRecorder !== "undefined" && MediaRecorder.isTypeSupported && MediaRecorder.isTypeSupported(c)) {
        return c;
      }
    }
    return "";
  }

  function startRecorderSegment(slideId, beatIdx) {
    const stream = audioState.mediaStream;
    if (!stream) return;
    const key = audioKey(slideId, beatIdx);
    const mimeType = pickRecorderMimeType();
    const mr = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
    const segChunks = [];
    const segStartedAt = Date.now();

    audioState.mediaRecorder = mr;
    audioState.recChunks = segChunks;
    audioState.recKey = key;
    audioState.recSlideId = slideId;
    audioState.recBeatIdx = beatIdx;
    audioState.recStartedAt = segStartedAt;

    mr.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) segChunks.push(ev.data);
    };
    mr.onstop = async () => {
      const isFinalStop = !audioState.recording || audioState.mediaRecorder === mr;
      const elapsedSec = Math.max(0.2, (Date.now() - segStartedAt) / 1000);
      const blob = new Blob(segChunks, { type: mr.mimeType || "audio/webm" });
      if (isFinalStop) {
        cleanupRecResources();
        audioState.recording = false;
        audioState.mediaRecorder = null;
      }
      if (blob.size > 0) {
        const old = audioTakes.get(key);
        if (old && old.url) { try { URL.revokeObjectURL(old.url); } catch (e) {} }
        const url = URL.createObjectURL(blob);
        const dur = await probeAudioDuration(url, elapsedSec);
        const take = {
          key,
          slideId,
          beatIdx,
          blob,
          url,
          durationSec: dur,
          source: "mic",
          fileName: "SLIDE" + String(slideId).padStart(2, "0") + "_Step" + (beatIdx + 1),
          updatedAt: Date.now()
        };
        audioTakes.set(key, take);
        await saveAudioTakeToDB(take);
        if (isFinalStop) {
          ctxRef.showToast("SLIDE " + String(slideId).padStart(2, "0") + " Step " + (beatIdx + 1) + " を録音しました（" + fmtAudioSec(dur) + "）");
        }
      }
      ctxRef.onAudioChanged();
    };

    mr.onstart = () => {
      audioState.recStartedAt = Date.now();
      if (audioState.startTimerOnRecStart) {
        audioState.startTimerOnRecStart = false;
        if (!ctxRef.getState().timerRunning) ctxRef.toggleTimer();
        ctxRef.showToast("録音開始に合わせてタイムキーパーを開始しました");
      }
      updateSyncRecBtnUI();
    };
    mr.start();
  }

  function handleStepChangeWhileRecording() {
    if (!audioState.recording || !audioState.autoSplit || !audioState.mediaStream) return;
    const s = ctxRef.getCurrentSlide();
    if (!s) return;
    const newSlideId = s.id;
    const newBeatIdx = ctxRef.getState().beatIdx;
    if (audioState.recSlideId === newSlideId && audioState.recBeatIdx === newBeatIdx) return;

    const prevMr = audioState.mediaRecorder;
    const prevSlideId = audioState.recSlideId;
    const prevBeatIdx = audioState.recBeatIdx;

    startRecorderSegment(newSlideId, newBeatIdx);
    if (prevMr && prevMr.state !== "inactive") {
      try { prevMr.stop(); } catch (e) {}
    }
    ctxRef.showToast("SLIDE " + String(prevSlideId).padStart(2, "0") + " Step " + (prevBeatIdx + 1) + " 保存 → SLIDE " + String(newSlideId).padStart(2, "0") + " Step " + (newBeatIdx + 1) + " 録音中");
  }

  function normalizeMonoPart(samples) {
    if (!samples || samples.length === 0) return samples;
    let sumSq = 0;
    for (let i = 0; i < samples.length; i++) {
      sumSq += samples[i] * samples[i];
    }
    const rms = Math.sqrt(sumSq / samples.length);
    if (!Number.isFinite(rms) || rms < 0.004) return samples;

    const TARGET_RMS = 0.16; // approx -16 dBFS
    const gain = Math.min(4.0, Math.max(0.25, TARGET_RMS / rms));
    const KNEE = 0.88;
    const out = new Float32Array(samples.length);
    for (let i = 0; i < samples.length; i++) {
      let x = samples[i] * gain;
      const ax = Math.abs(x);
      if (ax > KNEE) {
        const compressed = KNEE + 0.1 * Math.tanh((ax - KNEE) / 0.1);
        x = x < 0 ? -compressed : compressed;
      }
      out[i] = Math.max(-0.98, Math.min(0.98, x));
    }
    return out;
  }

  function findPreviousRecordedTake(slideId, beatIdx) {
    if (!ctxRef) return null;
    const flat = [];
    ctxRef.getSlides().forEach(sl => {
      sl.beats.forEach((_, idx) => flat.push({ slideId: sl.id, beatIdx: idx }));
    });
    const curPos = flat.findIndex(p => p.slideId === slideId && p.beatIdx === beatIdx);
    if (curPos <= 0) return null;
    const prev = flat[curPos - 1];
    return audioTakes.get(audioKey(prev.slideId, prev.beatIdx)) || null;
  }

  function playPrerollTail(take, maxSec = 2.0) {
    return new Promise((resolve) => {
      if (!take || !take.url) { resolve(); return; }
      const pre = new Audio();
      pre.src = take.url;
      pre.preload = "auto";
      let done = false;
      let timerId = null;
      const finish = () => {
        if (done) return;
        done = true;
        if (timerId) clearTimeout(timerId);
        try { pre.pause(); pre.removeAttribute("src"); pre.load(); } catch (e) {}
        setTimeout(resolve, 80); // brief tail margin so speaker echo stays out of recording
      };
      const startPlay = () => {
        const dur = Number.isFinite(pre.duration) && pre.duration > 0 ? pre.duration : (take.durationSec || 0);
        const startAt = dur > maxSec ? (dur - maxSec) : 0;
        try { pre.currentTime = startAt; } catch (e) {}
        pre.play().catch(finish);
        timerId = setTimeout(finish, Math.round((maxSec + 0.6) * 1000));
      };
      pre.addEventListener("ended", finish, { once: true });
      pre.addEventListener("error", finish, { once: true });
      if (pre.readyState >= 1) startPlay();
      else {
        pre.addEventListener("loadedmetadata", startPlay, { once: true });
        timerId = setTimeout(finish, 2800);
      }
    });
  }

  async function startMicRecording(options = {}) {
    const syncTimer = Boolean(options && options.syncTimer);
    if (audioState.recording || audioState.pendingMic) return;
    stopAudioPlayback(true);
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || typeof MediaRecorder === "undefined") {
      audioState.startTimerOnRecStart = false;
      updateSyncRecBtnUI();
      ctxRef.showToast("この環境ではマイク録音を利用できません。タイムキーパーのみ使う場合は「開始 (T)」を押してください。");
      return;
    }
    const s = ctxRef.getCurrentSlide();
    const slideId = s.id;
    const beatIdx = ctxRef.getState().beatIdx;

    audioState.pendingMic = true;
    audioState.startTimerOnRecStart = syncTimer;
    updateSyncRecBtnUI();
    const stEl = document.getElementById("paceStatus");
    if (syncTimer && stEl && !ctxRef.getState().timerRunning) {
      stEl.textContent = "マイク許可待ち…「許可」を押すと録音と計測が同時に始まります";
      stEl.style.color = "var(--yellow-ink)";
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      audioState.pendingMic = false;
      audioState.mediaStream = stream;

      if (audioState.prerollEnabled) {
        const prevTake = findPreviousRecordedTake(slideId, beatIdx);
        if (prevTake && prevTake.url) {
          const badge = document.getElementById("audioDurBadge");
          if (badge) { badge.textContent = "直前2秒再生中…"; badge.className = "audio-dur-pill"; }
          ctxRef.showToast("直前ステップの末尾2秒を再生してから録音を開始します");
          await playPrerollTail(prevTake, 2.0);
        }
      }

      audioState.recording = true;

      try {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (AC) {
          const ctx = new AC();
          const src = ctx.createMediaStreamSource(stream);
          const an = ctx.createAnalyser();
          an.fftSize = 256;
          src.connect(an);
          audioState.audioCtx = ctx;
          audioState.analyser = an;
          const dataArr = new Uint8Array(an.frequencyBinCount);
          const meterEl = document.getElementById("audioMeter");
          const fillEl = document.getElementById("audioMeterFill");
          if (meterEl) meterEl.classList.add("active");
          const tickMeter = () => {
            if (!audioState.recording || !audioState.analyser) return;
            audioState.analyser.getByteTimeDomainData(dataArr);
            let peak = 0;
            for (let i = 0; i < dataArr.length; i++) {
              const v = Math.abs(dataArr[i] - 128) / 128;
              if (v > peak) peak = v;
            }
            if (fillEl) fillEl.style.width = Math.min(100, Math.round(peak * 220)) + "%";
            audioState.meterRafId = requestAnimationFrame(tickMeter);
          };
          tickMeter();
        }
      } catch (e) {}

      startRecorderSegment(slideId, beatIdx);

      audioState.recTimerId = setInterval(() => {
        const badge = document.getElementById("audioDurBadge");
        if (badge && audioState.recording) {
          const sec = (Date.now() - audioState.recStartedAt) / 1000;
          badge.textContent = (audioState.autoSplit ? "● 連続録音中 " : "● 録音中 ") + sec.toFixed(1) + "秒";
        }
      }, 100);
      updateAudioDockUI();
    } catch (err) {
      cleanupRecResources();
      audioState.pendingMic = false;
      audioState.startTimerOnRecStart = false;
      audioState.recording = false;
      const isNotFound = err && (err.name === "NotFoundError" || err.name === "DevicesNotFoundError");
      ctxRef.showToast(isNotFound
        ? "マイクが見つかりません。接続を確認するか「開始 (T)」で計測のみ実行してください。"
        : "マイクへのアクセスが許可されませんでした。ブラウザのマイク権限を許可して再実行してください。");
      updateAudioDockUI();
      ctxRef.updateTimerUI();
    }
  }

  function stopMicRecording() {
    if (!audioState.recording) return;
    audioState.recording = false;
    const mr = audioState.mediaRecorder;
    try {
      if (mr && mr.state !== "inactive") {
        mr.stop();
      } else {
        cleanupRecResources();
        audioState.mediaRecorder = null;
        updateAudioDockUI();
      }
    } catch (e) {
      cleanupRecResources();
      audioState.mediaRecorder = null;
      updateAudioDockUI();
    }
  }

  function toggleMicRecording() {
    if (audioState.recording) stopMicRecording();
    else startMicRecording({ syncTimer: false });
  }

  function updateSyncRecBtnUI() {
    const btn = document.getElementById("btnTimerRecSync");
    if (!btn || !ctxRef) return;
    if (audioState.pendingMic) {
      btn.disabled = true;
      btn.classList.remove("is-active");
      btn.classList.add("is-pending");
      btn.textContent = "マイク許可待ち…";
      return;
    }
    btn.disabled = false;
    btn.classList.remove("is-pending");
    const timerRunning = ctxRef.getState().timerRunning;
    const active = Boolean(timerRunning || audioState.recording);
    btn.classList.toggle("is-active", active);
    if (timerRunning && audioState.recording) {
      btn.textContent = "■ 録音＋計測 停止 (S)";
    } else if (audioState.recording) {
      btn.textContent = "■ 録音停止 (S)";
    } else if (timerRunning) {
      btn.textContent = "■ 計測停止 (S)";
    } else {
      btn.textContent = "● 録音＋計測 (S)";
    }
  }

  async function toggleTimerAndRecording() {
    if (audioState.pendingMic) return;
    const timerRunning = ctxRef.getState().timerRunning;
    if (timerRunning || audioState.recording) {
      audioState.startTimerOnRecStart = false;
      if (timerRunning) ctxRef.toggleTimer();
      if (audioState.recording) stopMicRecording();
      updateSyncRecBtnUI();
      return;
    }
    await startMicRecording({ syncTimer: true });
  }

  async function handleAudioFileUpload(file) {
    if (!file) return;
    const s = ctxRef.getCurrentSlide();
    const slideId = s.id;
    const beatIdx = ctxRef.getState().beatIdx;
    const key = audioKey(slideId, beatIdx);
    if (audioState.playingKey === key) stopAudioPlayback(true);
    const old = audioTakes.get(key);
    if (old && old.url) { try { URL.revokeObjectURL(old.url); } catch (e) {} }
    const url = URL.createObjectURL(file);
    const dur = await probeAudioDuration(url, 0);
    const take = {
      key,
      slideId,
      beatIdx,
      blob: file,
      url,
      durationSec: dur,
      source: "file",
      fileName: file.name || "audio",
      updatedAt: Date.now()
    };
    audioTakes.set(key, take);
    await saveAudioTakeToDB(take);
    ctxRef.showToast("SLIDE " + String(slideId).padStart(2, "0") + " Step " + (beatIdx + 1) + " に音声を読み込みました（" + fmtAudioSec(dur) + "）");
    ctxRef.onAudioChanged();
  }

  async function deleteCurrentPartAudio() {
    const s = ctxRef.getCurrentSlide();
    if (!s) return;
    const beatIdx = ctxRef.getState().beatIdx;
    const key = audioKey(s.id, beatIdx);
    const old = audioTakes.get(key);
    if (!old) return;
    if (audioState.playingKey === key) stopAudioPlayback(true);
    if (old.url) { try { URL.revokeObjectURL(old.url); } catch (e) {} }
    audioTakes.delete(key);
    await deleteAudioTakeFromDB(key);
    ctxRef.showToast("SLIDE " + String(s.id).padStart(2, "0") + " Step " + (beatIdx + 1) + " の録音を削除しました");
    ctxRef.onAudioChanged();
  }

  function encodeMonoWavBlob(samples, sampleRate) {
    const numChannels = 1;
    const bitsPerSample = 16;
    const bytesPerSample = bitsPerSample / 8;
    const blockAlign = numChannels * bytesPerSample;
    const byteRate = sampleRate * blockAlign;
    const dataSize = samples.length * bytesPerSample;
    const buffer = new ArrayBuffer(44 + dataSize);
    const view = new DataView(buffer);

    const writeStr = (offset, str) => {
      for (let i = 0; i < str.length; i++) view.setUint8(offset + i, str.charCodeAt(i));
    };

    writeStr(0, "RIFF");
    view.setUint32(4, 36 + dataSize, true);
    writeStr(8, "WAVE");
    writeStr(12, "fmt ");
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, numChannels, true);
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, byteRate, true);
    view.setUint16(32, blockAlign, true);
    view.setUint16(34, bitsPerSample, true);
    writeStr(36, "data");
    view.setUint32(40, dataSize, true);

    let offset = 44;
    for (let i = 0; i < samples.length; i++) {
      const s = Math.max(-1, Math.min(1, samples[i]));
      view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7FFF, true);
      offset += 2;
    }
    return new Blob([buffer], { type: "audio/wav" });
  }

  function triggerBlobDownload(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => { try { URL.revokeObjectURL(url); } catch (e) {} }, 5000);
  }

  function mixBufferToMono(audioBuffer) {
    const len = audioBuffer.length;
    const chCount = audioBuffer.numberOfChannels;
    if (chCount === 1) return new Float32Array(audioBuffer.getChannelData(0));
    const out = new Float32Array(len);
    for (let c = 0; c < chCount; c++) {
      const data = audioBuffer.getChannelData(c);
      for (let i = 0; i < len; i++) out[i] += data[i] / chCount;
    }
    return out;
  }

  function makeTimestampTag() {
    const d = new Date();
    const pad = (n) => String(n).padStart(2, "0");
    return d.getFullYear() + pad(d.getMonth() + 1) + pad(d.getDate()) + "_" + pad(d.getHours()) + pad(d.getMinutes());
  }

  async function exportCurrentPartAudio() {
    const s = ctxRef.getCurrentSlide();
    if (!s) return;
    const beatIdx = ctxRef.getState().beatIdx;
    const key = audioKey(s.id, beatIdx);
    const take = audioTakes.get(key);
    if (!take || !take.blob) {
      ctxRef.showToast("このパートにはまだ録音がありません");
      return;
    }
    const prefix = ctxRef.getExportPrefix();
    const baseName = prefix + "_S" + String(s.id).padStart(2, "0") + "_Step" + (beatIdx + 1);
    const btn = document.getElementById("btnAudioExportPart");
    if (btn) { btn.disabled = true; btn.textContent = "書き出し中…"; }
    let ctx = null;
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (AC) {
        ctx = new AC();
        const arr = await take.blob.arrayBuffer();
        const decoded = await ctx.decodeAudioData(arr.slice(0));
        const mono = mixBufferToMono(decoded);
        const wavBlob = encodeMonoWavBlob(mono, decoded.sampleRate);
        triggerBlobDownload(wavBlob, baseName + ".wav");
        ctxRef.showToast(baseName + ".wav を書き出しました");
      } else {
        throw new Error("No AudioContext");
      }
    } catch (e) {
      const ext = (take.blob.type || "").includes("mp4") ? ".m4a" : (take.blob.type || "").includes("mpeg") ? ".mp3" : ".webm";
      triggerBlobDownload(take.blob, baseName + ext);
      ctxRef.showToast(baseName + ext + " を元形式で書き出しました");
    } finally {
      if (ctx) { try { await ctx.close(); } catch (e) {} }
      if (btn) { btn.disabled = false; btn.textContent = "↓ パート保存"; }
    }
  }

  async function exportAllRecordedAsWav(triggerBtnId) {
    const ordered = [];
    ctxRef.getSlides().forEach((sl) => {
      sl.beats.forEach((_, idx) => {
        const t = audioTakes.get(audioKey(sl.id, idx));
        if (t && t.blob) ordered.push({ slideId: sl.id, beatIdx: idx, take: t });
      });
    });
    if (ordered.length === 0) {
      ctxRef.showToast("録音済みのパートがありません");
      return;
    }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) {
      ctxRef.showToast("この環境ではWAV結合書き出しを利用できません");
      return;
    }
    const btn = triggerBtnId ? document.getElementById(triggerBtnId) : null;
    const origLabel = btn ? btn.textContent : "";
    if (btn) { btn.disabled = true; btn.textContent = "結合中 0/" + ordered.length + "…"; }

    let ctx = null;
    try {
      ctx = new AC();
      const targetRate = ctx.sampleRate || 44100;
      const chunks = [];
      let totalSamples = 0;
      let skipped = 0;
      let prevSlideId = null;

      for (let i = 0; i < ordered.length; i++) {
        if (btn) btn.textContent = "結合中 " + (i + 1) + "/" + ordered.length + "…";
        const item = ordered[i];
        try {
          const arr = await item.take.blob.arrayBuffer();
          const decoded = await ctx.decodeAudioData(arr.slice(0));
          const monoRaw = mixBufferToMono(decoded);
          const mono = audioState.normalizeWav ? normalizeMonoPart(monoRaw) : monoRaw;
          if (chunks.length > 0) {
            const gapSec = (prevSlideId !== null && prevSlideId !== item.slideId) ? 0.25 : 0.05;
            const gapSamples = Math.round(targetRate * gapSec);
            chunks.push(new Float32Array(gapSamples));
            totalSamples += gapSamples;
          }
          chunks.push(mono);
          totalSamples += mono.length;
          prevSlideId = item.slideId;
        } catch (err) {
          skipped++;
        }
      }

      if (totalSamples === 0) {
        ctxRef.showToast("音声のデコードに失敗しました");
        return;
      }

      const merged = new Float32Array(totalSamples);
      let pos = 0;
      for (const c of chunks) {
        merged.set(c, pos);
        pos += c.length;
      }
      const wavBlob = encodeMonoWavBlob(merged, targetRate);
      const fname = ctxRef.getExportPrefix() + "_full_" + makeTimestampTag() + ".wav";
      triggerBlobDownload(wavBlob, fname);
      const durLabel = fmtClockMMSS(totalSamples / targetRate);
      const normTxt = audioState.normalizeWav ? "・音量揃え済" : "";
      ctxRef.showToast(fname + " を書き出しました（" + (ordered.length - skipped) + "パート・" + durLabel + normTxt + (skipped ? "／読込不可" + skipped + "件スキップ" : "") + "）");
    } catch (e) {
      ctxRef.showToast("WAV書き出し中にエラーが発生しました");
    } finally {
      if (ctx) { try { await ctx.close(); } catch (e) {} }
      if (btn) { btn.textContent = origLabel; }
      updateAudioDockUI();
      updateRefAudioReviewBar();
    }
  }

  const CRC32_TABLE = (() => {
    const tbl = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
      let c = i;
      for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
      tbl[i] = c >>> 0;
    }
    return tbl;
  })();

  function crc32Bytes(bytes) {
    let c = 0xFFFFFFFF;
    for (let i = 0; i < bytes.length; i++) c = CRC32_TABLE[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8);
    return (c ^ 0xFFFFFFFF) >>> 0;
  }

  function buildZipBlob(entries, mimeType) {
    const enc = new TextEncoder();
    const localParts = [];
    const centralParts = [];
    let offset = 0;
    const now = new Date();
    const dosTime = ((now.getHours() & 31) << 11) | ((now.getMinutes() & 63) << 5) | ((now.getSeconds() >> 1) & 31);
    const dosDate = (((Math.max(1980, now.getFullYear()) - 1980) & 127) << 9) | (((now.getMonth() + 1) & 15) << 5) | (now.getDate() & 31);

    for (const entry of entries) {
      const nameBytes = enc.encode(entry.name);
      const dataBytes = entry.bytes instanceof Uint8Array ? entry.bytes : enc.encode(String(entry.bytes));
      const crc = crc32Bytes(dataBytes);
      const size = dataBytes.length;

      const lfh = new ArrayBuffer(30 + nameBytes.length);
      const lv = new DataView(lfh);
      lv.setUint32(0, 0x04034B50, true);
      lv.setUint16(4, 20, true);
      lv.setUint16(6, 0x0800, true);
      lv.setUint16(8, 0, true);
      lv.setUint16(10, dosTime, true);
      lv.setUint16(12, dosDate, true);
      lv.setUint32(14, crc, true);
      lv.setUint32(18, size, true);
      lv.setUint32(22, size, true);
      lv.setUint16(26, nameBytes.length, true);
      lv.setUint16(28, 0, true);
      new Uint8Array(lfh, 30).set(nameBytes);
      localParts.push(new Uint8Array(lfh), dataBytes);

      const cdh = new ArrayBuffer(46 + nameBytes.length);
      const cv = new DataView(cdh);
      cv.setUint32(0, 0x02014B50, true);
      cv.setUint16(4, 20, true);
      cv.setUint16(6, 20, true);
      cv.setUint16(8, 0x0800, true);
      cv.setUint16(10, 0, true);
      cv.setUint16(12, dosTime, true);
      cv.setUint16(14, dosDate, true);
      cv.setUint32(16, crc, true);
      cv.setUint32(20, size, true);
      cv.setUint32(24, size, true);
      cv.setUint16(28, nameBytes.length, true);
      cv.setUint16(30, 0, true);
      cv.setUint16(32, 0, true);
      cv.setUint16(34, 0, true);
      cv.setUint16(36, 0, true);
      cv.setUint32(38, 0, true);
      cv.setUint32(42, offset, true);
      new Uint8Array(cdh, 46).set(nameBytes);
      centralParts.push(new Uint8Array(cdh));

      offset += 30 + nameBytes.length + size;
    }

    let cdSize = 0;
    for (const p of centralParts) cdSize += p.length;

    const eocd = new ArrayBuffer(22);
    const ev = new DataView(eocd);
    ev.setUint32(0, 0x06054B50, true);
    ev.setUint16(4, 0, true);
    ev.setUint16(6, 0, true);
    ev.setUint16(8, entries.length, true);
    ev.setUint16(10, entries.length, true);
    ev.setUint32(12, cdSize, true);
    ev.setUint32(16, offset, true);
    ev.setUint16(20, 0, true);

    return new Blob([...localParts, ...centralParts, new Uint8Array(eocd)], { type: mimeType || "application/zip" });
  }

  function buildFullScriptExportText() {
    const title = ctxRef.getProjectTitle();
    const lines = ["【" + title + " 全体台本（最新編集版）】", ""];
    ctxRef.getSlides().forEach((sl) => {
      lines.push("■ SLIDE " + String(sl.id).padStart(2, "0") + "｜" + sl.title + "（" + fmtClockMMSS(sl.startSec) + "〜" + fmtClockMMSS(sl.endSec) + "）");
      sl.beats.forEach((b, idx) => {
        const t = audioTakes.get(audioKey(sl.id, idx));
        const recInfo = t ? " [録音:" + fmtAudioSec(t.durationSec) + "]" : "";
        lines.push("  Step " + (idx + 1) + recInfo + ": " + ctxRef.getBeatText(b));
      });
      lines.push("");
    });
    return lines.join("\n");
  }

  function buildReflectionsExportText() {
    const reflections = ctxRef.getReflections();
    const title = ctxRef.getProjectTitle();
    if (!reflections || reflections.length === 0) return "（リフレクションメモはまだ登録されていません）\n";
    const lines = ["【" + title + " 修正リフレクション一覧】", ""];
    reflections.forEach((r) => {
      const status = r.resolved ? "[解決済]" : "[未解決]";
      const t = audioTakes.get(audioKey(r.slideId, r.beatIdx));
      const durTag = t ? "（録音:" + fmtAudioSec(t.durationSec) + "）" : "";
      lines.push("- " + status + " SLIDE " + String(r.slideId).padStart(2, "0") + " / Step " + (r.beatIdx + 1) + " [" + (r.cat || "メモ") + "]" + durTag + "：" + (r.text || "要確認"));
    });
    return lines.join("\n");
  }

  async function exportFullProjectZip(triggerBtnId) {
    const btn = triggerBtnId ? document.getElementById(triggerBtnId) : null;
    const origLabel = btn ? btn.textContent : "";
    if (btn) { btn.disabled = true; btn.textContent = "ZIP作成中…"; }

    const ordered = [];
    ctxRef.getSlides().forEach((sl) => {
      sl.beats.forEach((_, idx) => {
        const t = audioTakes.get(audioKey(sl.id, idx));
        if (t && t.blob) ordered.push({ slideId: sl.id, beatIdx: idx, take: t });
      });
    });

    const entries = [
      { name: "script_full.txt", bytes: buildFullScriptExportText() },
      { name: "reflections.txt", bytes: buildReflectionsExportText() },
      {
        name: "project_backup.json",
        bytes: JSON.stringify({
          exportedAt: new Date().toISOString(),
          deck: ctxRef.getState().deck,
          slides: ctxRef.getSlides(),
          reflections: ctxRef.getReflections(),
          recordedParts: ordered.map(o => ({
            slideId: o.slideId,
            step: o.beatIdx + 1,
            durationSec: o.take.durationSec || 0,
            source: o.take.source || "mic"
          }))
        }, null, 2)
      }
    ];

    let ctx = null;
    try {
      if (ordered.length > 0) {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (AC) ctx = new AC();
        const targetRate = (ctx && ctx.sampleRate) ? ctx.sampleRate : 44100;
        const mergedChunks = [];
        let totalSamples = 0;
        let prevSlideId = null;

        for (let i = 0; i < ordered.length; i++) {
          if (btn) btn.textContent = "ZIP作成 " + (i + 1) + "/" + ordered.length + "…";
          const item = ordered[i];
          const base = "parts/S" + String(item.slideId).padStart(2, "0") + "_Step" + (item.beatIdx + 1);
          try {
            const arr = await item.take.blob.arrayBuffer();
            if (ctx) {
              const decoded = await ctx.decodeAudioData(arr.slice(0));
              const mono = mixBufferToMono(decoded);
              const partWav = encodeMonoWavBlob(mono, decoded.sampleRate);
              entries.push({ name: base + ".wav", bytes: new Uint8Array(await partWav.arrayBuffer()) });
              if (mergedChunks.length > 0) {
                const gapSec = (prevSlideId !== null && prevSlideId !== item.slideId) ? 0.25 : 0.05;
                const gapSamples = Math.round(targetRate * gapSec);
                mergedChunks.push(new Float32Array(gapSamples));
                totalSamples += gapSamples;
              }
              mergedChunks.push(audioState.normalizeWav ? normalizeMonoPart(mono) : mono);
              totalSamples += mono.length;
              prevSlideId = item.slideId;
            } else {
              entries.push({ name: base + ".webm", bytes: new Uint8Array(arr) });
            }
          } catch (err) {
            try {
              const raw = new Uint8Array(await item.take.blob.arrayBuffer());
              const ext = (item.take.blob.type || "").includes("mp4") ? ".m4a" : (item.take.blob.type || "").includes("mpeg") ? ".mp3" : ".webm";
              entries.push({ name: base + ext, bytes: raw });
            } catch (e2) {}
          }
        }

        if (totalSamples > 0) {
          const merged = new Float32Array(totalSamples);
          let pos = 0;
          for (const c of mergedChunks) {
            merged.set(c, pos);
            pos += c.length;
          }
          const fullWav = encodeMonoWavBlob(merged, targetRate);
          entries.unshift({ name: "00_full_merged.wav", bytes: new Uint8Array(await fullWav.arrayBuffer()) });
        }
      }

      const zipBlob = buildZipBlob(entries);
      const fname = ctxRef.getExportPrefix() + "_export_" + makeTimestampTag() + ".zip";
      triggerBlobDownload(zipBlob, fname);
      ctxRef.showToast(fname + " を書き出しました（録音" + ordered.length + "パート＋台本＋リフレクション）");
    } catch (e) {
      ctxRef.showToast("全体ZIPの書き出し中にエラーが発生しました");
    } finally {
      if (ctx) { try { await ctx.close(); } catch (e) {} }
      if (btn) { btn.disabled = false; btn.textContent = origLabel; }
      updateAudioDockUI();
      updateRefAudioReviewBar();
    }
  }

  function cycleAudioSpeed() {
    audioState.speedIdx = (audioState.speedIdx + 1) % SPEED_OPTIONS.length;
    partAudioPlayer.playbackRate = SPEED_OPTIONS[audioState.speedIdx];
    updateAudioDockUI();
    updateRefAudioReviewBar();
  }

  function updateAudioDockUI() {
    if (!ctxRef) return;
    const s = ctxRef.getCurrentSlide();
    if (!s) return;
    const beatIdx = ctxRef.getState().beatIdx;
    const key = audioKey(s.id, beatIdx);
    const take = audioTakes.get(key);
    const targetSec = ctxRef.getBeatTargetSec(s, beatIdx);

    const lbl = document.getElementById("audioTargetLabel");
    if (lbl) lbl.textContent = "パート録音：SLIDE " + String(s.id).padStart(2, "0") + "・Step " + (beatIdx + 1);

    const badge = document.getElementById("audioDurBadge");
    if (badge) {
      badge.className = "audio-dur-pill";
      if (audioState.recording) {
        badge.classList.add("rec");
        const sec = (Date.now() - audioState.recStartedAt) / 1000;
        badge.textContent = (audioState.autoSplit ? "● 連続録音中 " : "● 録音中 ") + sec.toFixed(1) + "秒";
      } else if (take) {
        const over = targetSec > 0 && take.durationSec > targetSec * 1.15;
        badge.classList.add(over ? "over" : "ok");
        badge.textContent = "実測 " + fmtAudioSec(take.durationSec) + " / 目安 " + targetSec + "秒";
      } else {
        badge.textContent = "未録音（目安 " + targetSec + "秒）";
      }
    }

    const btnAuto = document.getElementById("btnAutoSplit");
    if (btnAuto) {
      btnAuto.classList.toggle("playing", audioState.autoSplit);
      btnAuto.textContent = audioState.autoSplit ? "ステップ連動: ON" : "ステップ連動: OFF";
    }
    const btnRec = document.getElementById("btnRecToggle");
    if (btnRec) {
      btnRec.classList.toggle("recording", audioState.recording);
      btnRec.textContent = audioState.recording ? "■ 録音停止 (V)" : "● 録音 (V)";
    }

    const btnPlay = document.getElementById("btnAudioPlay");
    const isPlayingThis = audioState.playingKey === key && !partAudioPlayer.paused;
    if (btnPlay) {
      btnPlay.disabled = !take || audioState.recording;
      btnPlay.classList.toggle("playing", isPlayingThis);
      btnPlay.textContent = isPlayingThis ? "⏸ 停止 (P)" : "▶ 再生 (P)";
    }

    const btnSpeed = document.getElementById("btnAudioSpeed");
    if (btnSpeed) btnSpeed.textContent = SPEED_OPTIONS[audioState.speedIdx] + "x";

    const btnSlideSeq = document.getElementById("btnPlaySlideSeq");
    if (btnSlideSeq) {
      const slideHasAudio = s.beats.some((_, idx) => audioTakes.has(audioKey(s.id, idx)));
      btnSlideSeq.disabled = !slideHasAudio || audioState.recording;
      btnSlideSeq.classList.toggle("playing", audioState.seqMode === "slide");
      btnSlideSeq.textContent = audioState.seqMode === "slide" ? "■ 通し停止" : "▶ スライド通し";
    }

    const btnExpPart = document.getElementById("btnAudioExportPart");
    if (btnExpPart) btnExpPart.style.display = take && !audioState.recording ? "inline-flex" : "none";

    const btnExpAll = document.getElementById("btnAudioExportAll");
    if (btnExpAll) btnExpAll.disabled = audioTakes.size === 0 || audioState.recording;

    const btnExpZip = document.getElementById("btnAudioExportZip");
    if (btnExpZip) btnExpZip.disabled = audioState.recording;

    const btnDel = document.getElementById("btnAudioDelete");
    if (btnDel) btnDel.style.display = take && !audioState.recording ? "inline-flex" : "none";

    const btnNorm = document.getElementById("btnAudioNormalizeToggle");
    if (btnNorm) {
      btnNorm.textContent = audioState.normalizeWav ? "音量揃え: ON" : "音量揃え: OFF";
      btnNorm.classList.toggle("toggle-on", audioState.normalizeWav);
    }

    const btnPre = document.getElementById("btnAudioPrerollToggle");
    if (btnPre) {
      btnPre.textContent = audioState.prerollEnabled ? "プリロール2秒: ON" : "プリロール2秒: OFF";
      btnPre.classList.toggle("toggle-on", audioState.prerollEnabled);
    }

    const seekRow = document.getElementById("audioSeekRow");
    const seekFill = document.getElementById("audioSeekFill");
    const seekTime = document.getElementById("audioSeekTime");
    if (seekRow) {
      seekRow.classList.toggle("visible", !!take && !audioState.recording);
      if (take && seekFill && seekTime) {
        const cur = isPlayingThis ? (partAudioPlayer.currentTime || 0) : 0;
        const dur = (isPlayingThis && Number.isFinite(partAudioPlayer.duration) && partAudioPlayer.duration > 0) ? partAudioPlayer.duration : (take.durationSec || 0);
        const pct = dur > 0 ? Math.min(100, (cur / dur) * 100) : 0;
        seekFill.style.width = pct + "%";
        seekTime.textContent = fmtClockMMSS(cur) + " / " + fmtClockMMSS(dur);
      }
    }
    updateSyncRecBtnUI();
  }

  function updateRefAudioReviewBar() {
    if (!ctxRef) return;
    const sumEl = document.getElementById("refAudioSummary");
    const nowEl = document.getElementById("refAudioNowPlaying");
    const btnAll = document.getElementById("btnRefPlayAll");
    const btnSpd = document.getElementById("btnRefSpeed");
    const btnJump = document.getElementById("btnRefJumpPlaying");
    if (!sumEl) return;

    let totalBeats = 0;
    let recCount = 0;
    let totalSec = 0;
    ctxRef.getSlides().forEach(sl => {
      totalBeats += sl.beats.length;
      sl.beats.forEach((_, idx) => {
        const t = audioTakes.get(audioKey(sl.id, idx));
        if (t) { recCount++; totalSec += (t.durationSec || 0); }
      });
    });

    sumEl.textContent = "録音済み：" + recCount + " / " + totalBeats + " パート（合計 " + fmtClockMMSS(totalSec) + "）";
    if (btnSpd) btnSpd.textContent = SPEED_OPTIONS[audioState.speedIdx] + "x";
    const btnRefWav = document.getElementById("btnRefExportAllWav");
    if (btnRefWav) btnRefWav.disabled = recCount === 0 || audioState.recording;
    const btnRefZip = document.getElementById("btnRefExportZip");
    if (btnRefZip) btnRefZip.disabled = audioState.recording;
    if (btnAll) {
      btnAll.disabled = recCount === 0;
      btnAll.classList.toggle("playing", audioState.seqMode === "all");
      btnAll.textContent = audioState.seqMode === "all" ? "■ 通し再生を停止" : "▶ 録音済みを通し再生";
    }
    const activeTake = audioState.playingKey ? audioTakes.get(audioState.playingKey) : null;
    if (nowEl) {
      if (activeTake) {
        nowEl.textContent = "再生中：SLIDE " + String(activeTake.slideId).padStart(2, "0") + " / Step " + (activeTake.beatIdx + 1) + "（実測 " + fmtAudioSec(activeTake.durationSec) + "）";
      } else {
        nowEl.textContent = recCount > 0
          ? "通し再生しながら声のトーン・間の取り方・全体の印象を確認できます。"
          : "発表者UIで各パートを録音（Vキー）または音声ファイル読込すると、ここで通し再生しながら印象をリフレクションできます。";
      }
    }
    if (btnJump) btnJump.style.display = activeTake ? "inline-flex" : "none";
  }

  function init(ctx) {
    ctxRef = ctx;

    partAudioPlayer.addEventListener("timeupdate", () => {
      if (!audioState.playingKey || !ctxRef) return;
      const s = ctxRef.getCurrentSlide();
      if (!s) return;
      const key = audioKey(s.id, ctxRef.getState().beatIdx);
      if (audioState.playingKey !== key) return;
      const seekFill = document.getElementById("audioSeekFill");
      const seekTime = document.getElementById("audioSeekTime");
      const cur = partAudioPlayer.currentTime || 0;
      const take = audioTakes.get(key);
      const dur = (Number.isFinite(partAudioPlayer.duration) && partAudioPlayer.duration > 0) ? partAudioPlayer.duration : (take ? take.durationSec : 0);
      if (seekFill && dur > 0) seekFill.style.width = Math.min(100, (cur / dur) * 100) + "%";
      if (seekTime) seekTime.textContent = fmtClockMMSS(cur) + " / " + fmtClockMMSS(dur);
    });

    document.getElementById("btnRecToggle").addEventListener("click", toggleMicRecording);
    document.getElementById("btnAutoSplit").addEventListener("click", () => {
      audioState.autoSplit = !audioState.autoSplit;
      updateAudioDockUI();
      ctxRef.showToast(audioState.autoSplit ? "録音中のステップ連動（自動切替）をONにしました" : "録音中のステップ連動をOFFにしました");
    });
    document.getElementById("btnAudioPlay").addEventListener("click", togglePlayCurrentPart);
    document.getElementById("btnAudioSpeed").addEventListener("click", cycleAudioSpeed);
    document.getElementById("btnPlaySlideSeq").addEventListener("click", togglePlaySlideSequence);
    document.getElementById("btnAudioUpload").addEventListener("click", () => {
      document.getElementById("audioFileInput").click();
    });
    document.getElementById("audioFileInput").addEventListener("change", (e) => {
      const f = e.target.files && e.target.files[0];
      if (f) handleAudioFileUpload(f);
      e.target.value = "";
    });
    document.getElementById("btnAudioExportPart").addEventListener("click", exportCurrentPartAudio);
    document.getElementById("btnAudioExportAll").addEventListener("click", () => exportAllRecordedAsWav("btnAudioExportAll"));
    document.getElementById("btnRefExportAllWav").addEventListener("click", () => exportAllRecordedAsWav("btnRefExportAllWav"));
    document.getElementById("btnAudioExportZip").addEventListener("click", () => exportFullProjectZip("btnAudioExportZip"));
    document.getElementById("btnRefExportZip").addEventListener("click", () => exportFullProjectZip("btnRefExportZip"));
    document.getElementById("btnAudioDelete").addEventListener("click", deleteCurrentPartAudio);
    const btnNormToggle = document.getElementById("btnAudioNormalizeToggle");
    if (btnNormToggle) {
      btnNormToggle.addEventListener("click", () => {
        audioState.normalizeWav = !audioState.normalizeWav;
        updateAudioDockUI();
        ctxRef.showToast(audioState.normalizeWav ? "通しWAVの音量揃え（ノーマライズ）をONにしました" : "通しWAVの音量揃えをOFFにしました");
      });
    }
    const btnPreToggle = document.getElementById("btnAudioPrerollToggle");
    if (btnPreToggle) {
      btnPreToggle.addEventListener("click", () => {
        audioState.prerollEnabled = !audioState.prerollEnabled;
        updateAudioDockUI();
        ctxRef.showToast(audioState.prerollEnabled ? "プリロール2秒録音（直前音声を聴いてから録音）をONにしました" : "プリロール2秒録音をOFFにしました");
      });
    }
    document.getElementById("audioSeekTrack").addEventListener("click", (e) => {
      const s = ctxRef.getCurrentSlide();
      if (!s) return;
      const key = audioKey(s.id, ctxRef.getState().beatIdx);
      const take = audioTakes.get(key);
      if (!take) return;
      const rect = e.currentTarget.getBoundingClientRect();
      const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
      if (audioState.playingKey !== key) playTakeByKey(key);
      const dur = (Number.isFinite(partAudioPlayer.duration) && partAudioPlayer.duration > 0) ? partAudioPlayer.duration : (take.durationSec || 0);
      if (dur > 0) partAudioPlayer.currentTime = dur * ratio;
    });
    document.getElementById("btnRefPlayAll").addEventListener("click", togglePlayAllRecordedSequence);
    document.getElementById("btnRefSpeed").addEventListener("click", cycleAudioSpeed);
    document.getElementById("btnRefJumpPlaying").addEventListener("click", () => {
      const t = audioState.playingKey ? audioTakes.get(audioState.playingKey) : null;
      if (!t) return;
      ctxRef.focusSlideBeat(t.slideId, t.beatIdx, true);
    });
  }

  global.PresenterAudio = {
    init,
    audioKey,
    audioTakes,
    partAudioPlayer,
    fmtAudioSec,
    loadAllAudioTakes,
    toggleMicRecording,
    toggleTimerAndRecording,
    togglePlayCurrentPart,
    stopAudioPlayback,
    playTakeByKey,
    handleStepChangeWhileRecording,
    updateAudioDockUI,
    updateRefAudioReviewBar,
    buildZipBlob,
    triggerBlobDownload
  };
})(window);
