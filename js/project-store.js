/**
 * project-store.js
 * Stores up to 5 recent user-created/loaded presentations locally in IndexedDB
 * so general users can resume their work on revisit without a backend server.
 * API keys are NEVER stored here.
 */
(function(global) {
  const DB_NAME = "presenter_studio_recents_v1";
  const STORE_NAME = "projects";
  const MAX_RECENTS = 5;

  function openDB() {
    return new Promise((resolve, reject) => {
      try {
        if (typeof indexedDB === "undefined") { reject(new Error("no indexedDB")); return; }
        const req = indexedDB.open(DB_NAME, 1);
        req.onupgradeneeded = (e) => {
          const db = e.target.result;
          if (!db.objectStoreNames.contains(STORE_NAME)) {
            db.createObjectStore(STORE_NAME, { keyPath: "id" });
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      } catch (err) {
        reject(err);
      }
    });
  }

  async function listRecentProjects() {
    try {
      const db = await openDB();
      return await new Promise((resolve) => {
        const tx = db.transaction(STORE_NAME, "readonly");
        const req = tx.objectStore(STORE_NAME).getAll();
        req.onsuccess = () => {
          const rows = Array.isArray(req.result) ? req.result : [];
          rows.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
          try { db.close(); } catch (e) {}
          resolve(rows);
        };
        req.onerror = () => {
          try { db.close(); } catch (e) {}
          resolve([]);
        };
      });
    } catch (e) {
      return [];
    }
  }

  async function saveRecentProject({ manifest, deckHtmlMap, sourceLabel }) {
    if (!manifest || !manifest.projectId) return;
    if (manifest.projectId === "sample-demo") return;
    try {
      const existing = await listRecentProjects();
      const record = {
        id: manifest.projectId,
        title: manifest.title,
        slideCount: manifest.slides.length,
        targetDurationSec: manifest.targetDurationSec,
        sourceLabel: sourceLabel || "ブラウザ保存",
        updatedAt: Date.now(),
        manifest,
        deckHtmlMap
      };
      const merged = [record, ...existing.filter(r => r.id !== record.id)];
      const keep = merged.slice(0, MAX_RECENTS);
      const drop = merged.slice(MAX_RECENTS);

      const db = await openDB();
      await new Promise((resolve) => {
        const tx = db.transaction(STORE_NAME, "readwrite");
        const store = tx.objectStore(STORE_NAME);
        store.put(record);
        drop.forEach(d => store.delete(d.id));
        tx.oncomplete = () => { try { db.close(); } catch (e) {} resolve(); };
        tx.onerror = () => { try { db.close(); } catch (e) {} resolve(); };
      });
    } catch (e) {}
  }

  async function getRecentProject(id) {
    const list = await listRecentProjects();
    return list.find(r => r.id === id) || null;
  }

  async function deleteRecentProject(id) {
    try {
      const db = await openDB();
      await new Promise((resolve) => {
        const tx = db.transaction(STORE_NAME, "readwrite");
        tx.objectStore(STORE_NAME).delete(id);
        tx.oncomplete = () => { try { db.close(); } catch (e) {} resolve(); };
        tx.onerror = () => { try { db.close(); } catch (e) {} resolve(); };
      });
    } catch (e) {}
  }

  global.PresenterProjectStore = {
    MAX_RECENTS,
    listRecentProjects,
    saveRecentProject,
    getRecentProject,
    deleteRecentProject
  };
})(window);
