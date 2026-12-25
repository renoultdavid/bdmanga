const CLIENT_ID = "928099353567-a0o1plo44i3hbm6lql1hp1mosnbcspur.apps.googleusercontent.com";
const SCOPES = "https://www.googleapis.com/auth/drive";
const CONFIG_FILENAME = "bdmanga-config.json";

// Configuration PDF.js
if (window.pdfjsLib) {
  pdfjsLib.GlobalWorkerOptions.workerSrc = "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js";
}

let tokenClient = null;
let accessToken = null;
let library = {
  series: {}, // { "Nom Série": { name, category, tomes: [...], missing: [...] } }
  albums: []  // Liste plate de tous les albums possédés
};

let readerState = {
  albumId: null,
  type: null, // 'cbz' | 'pdf'
  pages: [],  // Pour CBZ: array de Blob URLs
  pdfDoc: null,
  currentPage: 1,
  totalPages: 0,
  isMangaDirection: false, // false = G->D, true = D->G
  isDoublePage: false      // false = 1 page, true = 2 pages (si paysage)
};

const SERIE_STATUS = {
  "20th Century Boys": "Série finie",
  "Achille Talon": "Série finie",
  "Adèle Blanc Sec": "Série finie",
  "Akira": "Série finie",
  "Arsène Lupin": "Série finie",
  "Assassination Classroom": "Série finie",
  "Bakuman": "Série finie",
  "Achille Talon (Les impétueuses tribulations d')": "Série en cours"
};

let configFileId = null;
let userConfig = {
  readAlbums: JSON.parse(localStorage.getItem("bdmanga_read_albums") || "[]"),
  serieStatus: JSON.parse(localStorage.getItem("bdmanga_serie_status") || "{}"),
  serieTotals: JSON.parse(localStorage.getItem("bdmanga_serie_totals") || "{}"),
  ignoredMissing: JSON.parse(localStorage.getItem("bdmanga_ignored_missing") || "{}"),
  inProgress: JSON.parse(localStorage.getItem("bdmanga_in_progress") || "{}"),
  ratings: JSON.parse(localStorage.getItem("bdmanga_ratings") || "{}"),
  readDates: JSON.parse(localStorage.getItem("bdmanga_read_dates") || "{}")
};

function getSerieStatus(name) {
  return userConfig.serieStatus[name] || SERIE_STATUS[name] || "";
}

function toggleSerieStatus(name) {
  const cur = getSerieStatus(name);
  userConfig.serieStatus[name] = cur === "Série finie" ? "Série en cours" : (cur === "Série en cours" ? "" : "Série finie");
  saveConfigToDrive();
}

function getReadSet() {
  return new Set(userConfig.readAlbums);
}

function toggleAlbumRead(albumId) {
  const set = getReadSet();
  if (set.has(albumId)) {
    set.delete(albumId);
    delete userConfig.readDates[albumId];
  } else {
    set.add(albumId);
    userConfig.readDates[albumId] = Date.now();
    delete userConfig.inProgress[albumId]; // Retire de "Lectures en cours" quand marqué Lu
  }
  userConfig.readAlbums = [...set];
  saveConfigToDrive();
  updateDashboard();
}

async function loadConfigFromDrive() {
  try {
    const q = encodeURIComponent(`name = '${CONFIG_FILENAME}' and trashed = false`);
    const data = await driveFetch(`https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id,name)`);
    if (data.files && data.files.length > 0) {
      configFileId = data.files[0].id;
      const res = await fetch(`https://www.googleapis.com/drive/v3/files/${configFileId}?alt=media`, {
        headers: { Authorization: "Bearer " + accessToken }
      });
      if (res.ok) {
        const remote = await res.json();
        userConfig.readAlbums = remote.readAlbums || [];
        userConfig.serieStatus = remote.serieStatus || {};
        userConfig.serieTotals = remote.serieTotals || {};
        userConfig.ignoredMissing = remote.ignoredMissing || {};
        userConfig.inProgress = remote.inProgress || {};
        localStorage.setItem("bdmanga_read_albums", JSON.stringify(userConfig.readAlbums));
        localStorage.setItem("bdmanga_serie_status", JSON.stringify(userConfig.serieStatus));
        localStorage.setItem("bdmanga_serie_totals", JSON.stringify(userConfig.serieTotals));
        localStorage.setItem("bdmanga_ignored_missing", JSON.stringify(userConfig.ignoredMissing));
  localStorage.setItem("bdmanga_in_progress", JSON.stringify(userConfig.inProgress));
  localStorage.setItem("bdmanga_ratings", JSON.stringify(userConfig.ratings));
  localStorage.setItem("bdmanga_read_dates", JSON.stringify(userConfig.readDates));
        localStorage.setItem("bdmanga_in_progress", JSON.stringify(userConfig.inProgress));
  localStorage.setItem("bdmanga_ratings", JSON.stringify(userConfig.ratings));
  localStorage.setItem("bdmanga_read_dates", JSON.stringify(userConfig.readDates));
      }
    }
  } catch (e) { console.warn("Config load:", e); }
}

let saveTimer = null;
let isSavingConfig = false;

function saveConfigToDrive() {
  localStorage.setItem("bdmanga_read_albums", JSON.stringify(userConfig.readAlbums));
  localStorage.setItem("bdmanga_serie_status", JSON.stringify(userConfig.serieStatus));
  localStorage.setItem("bdmanga_serie_totals", JSON.stringify(userConfig.serieTotals));
  localStorage.setItem("bdmanga_ignored_missing", JSON.stringify(userConfig.ignoredMissing));
  localStorage.setItem("bdmanga_in_progress", JSON.stringify(userConfig.inProgress));
  localStorage.setItem("bdmanga_ratings", JSON.stringify(userConfig.ratings));
  localStorage.setItem("bdmanga_read_dates", JSON.stringify(userConfig.readDates));
  if (!accessToken) return;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(flushConfigToDrive, 500);
}

async function flushConfigToDrive() {
  if (!accessToken || isSavingConfig) return;
  isSavingConfig = true;
  try {
    const content = JSON.stringify(userConfig);
    const doSave = async () => {
      if (configFileId) {
        return fetch(`https://www.googleapis.com/upload/drive/v3/files/${configFileId}?uploadType=media`, {
          method: "PATCH",
          headers: { Authorization: "Bearer " + accessToken, "Content-Type": "application/json" },
          body: content
        });
      } else {
        const metadata = { name: CONFIG_FILENAME, mimeType: "application/json" };
        const form = new FormData();
        form.append("metadata", new Blob([JSON.stringify(metadata)], { type: "application/json" }));
        form.append("file", new Blob([content], { type: "application/json" }));
        return fetch("https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart", {
          method: "POST",
          headers: { Authorization: "Bearer " + accessToken },
          body: form
        });
      }
    };
    let res = await doSave();
    if (res.status === 401 && tokenClient) {
      pendingSaveAfterAuth = true;
      tokenClient.requestAccessToken({ prompt: "" });
      return;
    }
    if (!res.ok) {
      alert("⚠️ Impossible de synchroniser sur Google Drive (erreur " + res.status + ").");
    }
    if (!configFileId && res.ok) {
      const created = await res.json();
      configFileId = created.id;
    }
  } catch (e) {
    console.warn("Config save:", e);
  } finally {
    isSavingConfig = false;
  }
}

let currentDashTab = "recent"; // "recent" | "read"
let seriesViewMode = "grid"; // "grid" | "list"
let currentSeriesFilter = "all";
let currentAlphaFilter = "ALL";
let tomesViewMode = "grid"; // "grid" | "list"
let currentSerie = null;
let savedSeriesScroll = 0;

// --- STOCKAGE HORS-LIGNE (IndexedDB) ---
function openOfflineDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open("bdmanga_offline_files", 1);
    req.onupgradeneeded = () => req.result.createObjectStore("files");
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function getOfflineFile(fileId) {
  try {
    const db = await openOfflineDB();
    return new Promise((resolve) => {
      const tx = db.transaction("files", "readonly");
      const req = tx.objectStore("files").get(fileId);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => resolve(null);
    });
  } catch { return null; }
}

async function saveOfflineFile(fileId, arrayBuffer) {
  const db = await openOfflineDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction("files", "readwrite");
    tx.objectStore("files").put(arrayBuffer, fileId);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function deleteOfflineFile(fileId) {
  const db = await openOfflineDB();
  return new Promise((resolve) => {
    const tx = db.transaction("files", "readwrite");
    tx.objectStore("files").delete(fileId);
    tx.oncomplete = () => resolve();
  });
}

async function getAllOfflineIds() {
  try {
    const db = await openOfflineDB();
    return new Promise((resolve) => {
      const tx = db.transaction("files", "readonly");
      const req = tx.objectStore("files").getAllKeys();
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => resolve([]);
    });
  } catch { return []; }
}

// --- CACHE COUVERTURES (IndexedDB) ---
function openCoverDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open("bdmanga_covers", 1);
    req.onupgradeneeded = () => req.result.createObjectStore("covers");
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function getCachedCover(fileId) {
  try {
    const db = await openCoverDB();
    return new Promise((resolve) => {
      const tx = db.transaction("covers", "readonly");
      const req = tx.objectStore("covers").get(fileId);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => resolve(null);
    });
  } catch { return null; }
}

async function saveCachedCover(fileId, dataUrl) {
  try {
    const db = await openCoverDB();
    const tx = db.transaction("covers", "readwrite");
    tx.objectStore("covers").put(dataUrl, fileId);
  } catch {}
}

function resizeImageToCover(imgOrCanvas) {
  const canvas = document.createElement("canvas");
  const w = 220;
  const h = Math.round((imgOrCanvas.height / imgOrCanvas.width) * w) || 320;
  canvas.width = w;
  canvas.height = h;
  canvas.getContext("2d").drawImage(imgOrCanvas, 0, 0, w, h);
  return canvas.toDataURL("image/jpeg", 0.78);
}

// --- INITIALISATION ---
window.addEventListener("DOMContentLoaded", () => {
  loadSavedSettings();
  bindEvents();
  buildAlphaBar();
  initGoogleAuth();
});

let pendingSaveAfterAuth = false;

function initGoogleAuth() {
  if (typeof google === "undefined" || !google.accounts) {
    setTimeout(initGoogleAuth, 300);
    return;
  }
  tokenClient = google.accounts.oauth2.initTokenClient({
    client_id: CLIENT_ID,
    scope: SCOPES,
    callback: (resp) => {
      if (resp.error) {
        document.getElementById("login-status").textContent = "Erreur de connexion : " + resp.error;
        return;
      }
      accessToken = resp.access_token;
      if (pendingSaveAfterAuth) {
        pendingSaveAfterAuth = false;
        saveConfigToDrive();
        return;
      }
      onLoginSuccess();
    }
  });
}

function bindEvents() {
  document.getElementById("btn-google-login").addEventListener("click", () => {
    if (!tokenClient) return;
    document.getElementById("login-status").textContent = "Connexion en cours...";
    tokenClient.requestAccessToken({ prompt: "" });
  });

  document.getElementById("btn-offline-mode").addEventListener("click", () => {
    const cached = localStorage.getItem("bdmanga_library_cache");
    if (!cached) {
      document.getElementById("login-status").textContent = "Aucune bibliothèque en cache. Connecte-toi une fois en ligne d'abord.";
      return;
    }
    library = JSON.parse(cached);
    document.getElementById("login-screen").classList.add("hidden");
    document.getElementById("app-shell").classList.remove("hidden");
    computeMissingTomes();
    updateDashboard();
    renderSeriesGrid("all");
  });

  document.getElementById("btn-logout").addEventListener("click", () => {
    accessToken = null;
    document.getElementById("app-shell").classList.add("hidden");
    document.getElementById("login-screen").classList.remove("hidden");
    document.getElementById("login-status").textContent = "";
  });

  document.getElementById("btn-sync-drive").addEventListener("click", scanGoogleDrive);
  document.getElementById("btn-save-settings").addEventListener("click", () => {
    const bd = document.getElementById("input-bd-folder").value.trim();
    const manga = document.getElementById("input-manga-folder").value.trim();
    localStorage.setItem("bdmanga_folder_bd", bd);
    localStorage.setItem("bdmanga_folder_manga", manga);
    document.getElementById("settings-status").textContent = "Enregistré ! Scan en cours...";
    scanGoogleDrive();
  });

  // Navigation sidebar
  document.querySelectorAll(".nav-item").forEach(btn => {
    btn.addEventListener("click", () => {
      if (btn.id === "btn-nav-series") {
        document.getElementById("nav-series-sub").classList.toggle("collapsed");
      }
      switchView(btn.dataset.view);
      document.getElementById("sidebar").classList.remove("open");
    });
  });

  document.querySelectorAll(".panel-tab").forEach(tab => {
    tab.addEventListener("click", () => {
      currentDashTab = tab.dataset.dashTab;
      document.querySelectorAll(".panel-tab").forEach(t => t.classList.remove("active"));
      tab.classList.add("active");
      updateDashboard();
    });
  });

  document.querySelectorAll(".stat-tile").forEach(tile => {
    tile.addEventListener("click", () => switchView(tile.dataset.goto));
  });

  document.getElementById("btn-toggle-sidebar").addEventListener("click", () => {
    document.getElementById("sidebar").classList.toggle("open");
  });

  document.getElementById("btn-toggle-series-view").addEventListener("click", () => {
    seriesViewMode = seriesViewMode === "grid" ? "list" : "grid";
    document.getElementById("btn-toggle-series-view").textContent =
      seriesViewMode === "grid" ? "☰ Mode Liste" : "⊞ Mode Mosaïque";
    renderSeriesGrid(currentSeriesFilter);
  });
  document.getElementById("btn-back-series").addEventListener("click", () => {
    document.querySelectorAll(".view").forEach(v => v.classList.remove("active"));
    document.getElementById("view-series").classList.add("active");
    window.scrollTo(0, savedSeriesScroll);
    const ca = document.querySelector(".content-area");
    if (ca) ca.scrollTop = savedSeriesScroll;
  });
  document.getElementById("btn-toggle-tomes-view").addEventListener("click", () => {
    tomesViewMode = tomesViewMode === "grid" ? "list" : "grid";
    document.getElementById("btn-toggle-tomes-view").textContent =
      tomesViewMode === "grid" ? "☰ Mode Liste" : "⊞ Mode Mosaïque";
    if (currentSerie) openSerieDetail(currentSerie);
  });

  // Recherche
  document.getElementById("search-input").addEventListener("input", (e) => {
    const q = e.target.value.toLowerCase().trim();
    if (!q) {
      renderSeriesGrid("all");
      return;
    }
    switchView("series");
    renderSeriesGrid("all", q);
  });

  // Modale
  document.getElementById("btn-close-modal").addEventListener("click", closeModal);
  document.querySelector(".modal-backdrop").addEventListener("click", closeModal);

  // Visionneuse
  document.getElementById("btn-close-reader").addEventListener("click", closeReader);
  document.getElementById("btn-reader-thumbs").addEventListener("click", toggleReaderThumbs);
  document.getElementById("btn-prev-page").addEventListener("click", () => {
    readerState.isMangaDirection ? nextPage() : prevPage();
  });
  document.getElementById("btn-next-page").addEventListener("click", () => {
    readerState.isMangaDirection ? prevPage() : nextPage();
  });
  document.getElementById("btn-reader-spread").addEventListener("click", () => {
    readerState.isDoublePage = !readerState.isDoublePage;
    document.getElementById("btn-reader-spread").textContent =
      readerState.isDoublePage ? "📖 2 pages" : "📖 1 page";
    renderCurrentPage();
  });
  window.addEventListener("resize", () => {
    if (!document.getElementById("reader-overlay").classList.contains("hidden")) {
      renderCurrentPage();
    }
  });

  // Clavier dans la visionneuse
  window.addEventListener("keydown", (e) => {
    if (document.getElementById("reader-overlay").classList.contains("hidden")) return;
    if (e.key === "Escape") closeReader();
    if (e.key === "ArrowRight") readerState.isMangaDirection ? prevPage() : nextPage();
    if (e.key === "ArrowLeft") readerState.isMangaDirection ? nextPage() : prevPage();
  });

  // Swipe tactile tablette + Pinch-to-zoom + Molette souris iMac
  let touchStartX = 0;
  let pinchStartDist = 0;
  let zoomScale = 1;
  let panX = 0, panY = 0;
  let isDragging = false, dragStartX = 0, dragStartY = 0;
  const stage = document.getElementById("reader-stage");

  function applyZoom() {
    const els = stage.querySelectorAll(".reader-canvas");
    els.forEach(el => {
      el.style.transform = zoomScale > 1 ? `translate(${panX}px, ${panY}px) scale(${zoomScale})` : "";
    });
  }

  window.resetReaderZoom = () => {
    zoomScale = 1; panX = 0; panY = 0;
    applyZoom();
  };

  stage.addEventListener("wheel", (e) => {
    if (document.getElementById("reader-overlay").classList.contains("hidden")) return;
    e.preventDefault();
    const delta = e.deltaY < 0 ? 0.2 : -0.2;
    zoomScale = Math.min(4, Math.max(1, zoomScale + delta));
    if (zoomScale === 1) { panX = 0; panY = 0; }
    stage.style.cursor = zoomScale > 1 ? "grab" : "";
    applyZoom();
  }, { passive: false });

  // Glisser-déposer à la souris sur iMac quand on est zoomé
  stage.addEventListener("mousedown", (e) => {
    if (zoomScale <= 1) return;
    e.preventDefault();
    isDragging = true;
    dragStartX = e.clientX - panX;
    dragStartY = e.clientY - panY;
    stage.style.cursor = "grabbing";
  });
  window.addEventListener("mousemove", (e) => {
    if (!isDragging || zoomScale <= 1) return;
    panX = e.clientX - dragStartX;
    panY = e.clientY - dragStartY;
    applyZoom();
  });
  window.addEventListener("mouseup", () => {
    if (isDragging) {
      isDragging = false;
      stage.style.cursor = zoomScale > 1 ? "grab" : "";
    }
  });

  stage.addEventListener("touchstart", e => {
    if (e.touches.length === 2) {
      pinchStartDist = Math.hypot(
        e.touches[0].clientX - e.touches[1].clientX,
        e.touches[0].clientY - e.touches[1].clientY
      );
    } else if (e.touches.length === 1) {
      touchStartX = e.changedTouches[0].screenX;
      if (zoomScale > 1) {
        isDragging = true;
        dragStartX = e.touches[0].clientX - panX;
        dragStartY = e.touches[0].clientY - panY;
      }
    }
  }, { passive: true });

  stage.addEventListener("touchmove", e => {
    if (e.touches.length === 2 && pinchStartDist > 0) {
      e.preventDefault();
      const dist = Math.hypot(
        e.touches[0].clientX - e.touches[1].clientX,
        e.touches[0].clientY - e.touches[1].clientY
      );
      zoomScale = Math.min(4, Math.max(1, zoomScale * (dist / pinchStartDist)));
      pinchStartDist = dist;
      if (zoomScale === 1) { panX = 0; panY = 0; }
      applyZoom();
    } else if (e.touches.length === 1 && isDragging && zoomScale > 1) {
      e.preventDefault();
      panX = e.touches[0].clientX - dragStartX;
      panY = e.touches[0].clientY - dragStartY;
      applyZoom();
    }
  }, { passive: false });

  stage.addEventListener("touchend", e => {
    isDragging = false;
    if (e.touches.length < 2) pinchStartDist = 0;
    if (zoomScale > 1) return; // Pas de swipe changement de page si on est zoomé
    const diff = e.changedTouches[0].screenX - touchStartX;
    if (Math.abs(diff) > 50) {
      if (diff < 0) readerState.isMangaDirection ? prevPage() : nextPage();
      else readerState.isMangaDirection ? nextPage() : prevPage();
    }
  }, { passive: true });
}

function loadSavedSettings() {
  const bd = localStorage.getItem("bdmanga_folder_bd") || "Bandes dessinées";
  const manga = localStorage.getItem("bdmanga_folder_manga") || "Mangas";
  document.getElementById("input-bd-folder").value = bd;
  document.getElementById("input-manga-folder").value = manga;
}

async function onLoginSuccess() {
  document.getElementById("login-screen").classList.add("hidden");
  document.getElementById("app-shell").classList.remove("hidden");

  await loadConfigFromDrive();

  const cached = localStorage.getItem("bdmanga_library_cache");
  if (cached) {
    try {
      library = JSON.parse(cached);
      computeMissingTomes();
      updateDashboard();
      renderSeriesGrid("all");
      return;
    } catch {}
  }
  await scanGoogleDrive();
}

// --- API GOOGLE DRIVE ---
async function driveFetch(url) {
  const res = await fetch(url, {
    headers: { Authorization: "Bearer " + accessToken }
  });
  if (res.status === 401) {
    // Jeton expiré (1h) : renouvellement automatique
    if (tokenClient) tokenClient.requestAccessToken({ prompt: "" });
    throw new Error("Session Google expirée, reconnexion en cours... Réessaie dans 2 secondes.");
  }
  if (!res.ok) throw new Error("Erreur Drive API: " + res.status);
  return res.json();
}

async function findFolderByName(name) {
  const q = encodeURIComponent(`name = '${name.replace(/'/g, "\\'")}' and mimeType = 'application/vnd.google-apps.folder' and trashed = false`);
  const data = await driveFetch(`https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id,name)`);
  return data.files && data.files.length > 0 ? data.files[0] : null;
}

async function listFolderChildren(folderId) {
  let allFiles = [];
  let pageToken = "";
  do {
    const q = encodeURIComponent(`'${folderId}' in parents and trashed = false`);
    const url = `https://www.googleapis.com/drive/v3/files?q=${q}&pageSize=1000&fields=nextPageToken,files(id,name,mimeType,thumbnailLink,createdTime)${pageToken ? "&pageToken=" + pageToken : ""}`;
    const data = await driveFetch(url);
    if (data.files) allFiles = allFiles.concat(data.files);
    pageToken = data.nextPageToken || "";
  } while (pageToken);
  return allFiles;
}

async function scanGoogleDrive() {
  const syncBtn = document.getElementById("btn-sync-drive");
  syncBtn.textContent = "⏳ Scan...";
  syncBtn.disabled = true;

  library = { series: {}, albums: [] };

  const bdFolderName = document.getElementById("input-bd-folder").value.trim();
  const mangaFolderName = document.getElementById("input-manga-folder").value.trim();

  try {
    if (bdFolderName) {
      const bdRoot = await findFolderByName(bdFolderName);
      if (bdRoot) await scanCategoryFolder(bdRoot.id, "BD");
    }
    if (mangaFolderName) {
      const mangaRoot = await findFolderByName(mangaFolderName);
      if (mangaRoot) await scanCategoryFolder(mangaRoot.id, "Manga");
    }
    const oneShotRoot = await findFolderByName("One shot");
    if (oneShotRoot) {
      await scanSingleFolderAsOneShots(oneShotRoot.id);
    }

    computeMissingTomes();
    localStorage.setItem("bdmanga_library_cache", JSON.stringify(library));
    updateDashboard();
    renderSeriesGrid("all");
    document.getElementById("settings-status").textContent = `Scan terminé : ${library.albums.length} albums trouvés.`;
  } catch (err) {
    console.error(err);
    alert("Erreur lors du scan Google Drive : " + err.message);
  } finally {
    syncBtn.textContent = "↻ Actualiser";
    syncBtn.disabled = false;
  }
}

async function scanSingleFolderAsOneShots(folderId) {
  const files = await listFolderChildren(folderId);
  const validFiles = files.filter(f => /\.(cbz|cbr|pdf)$/i.test(f.name));
  if (validFiles.length === 0) return;

  const imageFiles = files.filter(f => /\.(jpe?g|png|webp)$/i.test(f.name));
  const imageByBase = {};
  for (const img of imageFiles) {
    const base = img.name.replace(/\.(jpe?g|png|webp)$/i, "").toLowerCase().trim();
    imageByBase[base] = `https://drive.google.com/thumbnail?id=${img.id}&sz=w300`;
  }

  for (const file of validFiles) {
    const format = file.name.toLowerCase().endsWith(".pdf") ? "PDF" : (file.name.toLowerCase().endsWith(".cbr") ? "CBR" : "CBZ");
    const baseName = file.name.replace(/\.(cbz|cbr|pdf)$/i, "").toLowerCase();
    const driveImage = imageByBase[baseName] || null;
    const cachedThumb = await getCachedCover(file.id);
    library.albums.push({
      id: file.id,
      name: file.name,
      serie: "One shot",
      category: "BD",
      tomeNum: null,
      tomeRange: [],
      format,
      thumbnail: driveImage || cachedThumb || file.thumbnailLink || null,
      createdTime: file.createdTime,
      owned: true
    });
  }
}

async function scanCategoryFolder(rootId, category) {
  const serieFolders = await listFolderChildren(rootId);
  const folders = serieFolders.filter(f => f.mimeType === "application/vnd.google-apps.folder");

  for (const folder of folders) {
    const files = await listFolderChildren(folder.id);
    const validFiles = files.filter(f => /\.(cbz|cbr|pdf)$/i.test(f.name));
    if (validFiles.length === 0) continue;

    // Indexer les images légères (.jpg, .png, .webp) présentes dans le dossier
    const imageFiles = files.filter(f => /\.(jpe?g|png|webp)$/i.test(f.name));
    const imageByBase = {};
    const imageByTome = {};
    for (const img of imageFiles) {
      const base = img.name.replace(/\.(jpe?g|png|webp)$/i, "").toLowerCase().trim();
      const thumbUrl = `https://drive.google.com/thumbnail?id=${img.id}&sz=w300`;
      imageByBase[base] = thumbUrl;
      const tNum = extractTomeNumber(img.name);
      if (tNum !== null) imageByTome[tNum] = thumbUrl;
    }

    if (!library.series[folder.name]) {
      library.series[folder.name] = { name: folder.name, category, tomes: [], missing: [], imageByTome: {} };
    }
    library.series[folder.name].imageByTome = { ...library.series[folder.name].imageByTome, ...imageByTome };

    for (const file of validFiles) {
      const tomeRange = extractTomeRange(file.name);
      const tomeNum = tomeRange.length > 0 ? tomeRange[0] : null;
      const format = file.name.toLowerCase().endsWith(".pdf") ? "PDF" : (file.name.toLowerCase().endsWith(".cbr") ? "CBR" : "CBZ");
      const baseName = file.name.replace(/\.(cbz|cbr|pdf)$/i, "").toLowerCase();
      const driveImage = imageByBase[baseName] || (tomeNum !== null ? imageByTome[tomeNum] : null);
      const cachedThumb = await getCachedCover(file.id);
      const album = {
        id: file.id,
        name: file.name,
        serie: folder.name,
        category,
        tomeNum,
        tomeRange,
        format,
        thumbnail: driveImage || cachedThumb || file.thumbnailLink || null,
        createdTime: file.createdTime,
        owned: true
      };
      library.series[folder.name].tomes.push(album);
      library.albums.push(album);
    }

    library.series[folder.name].tomes.sort((a, b) => (a.tomeNum || 9999) - (b.tomeNum || 9999));
  }
}

function isHorsSerie(filename) {
  const clean = filename.replace(/\.(cbz|cbr|pdf)$/i, "");
  return /(?:^|[\s\-_])(?:hs\d*|hors[- ]?s[ée]rie|spin[- ]?off)(?:$|[\s\-_])/i.test(clean);
}

function extractTomeRange(filename) {
  const clean = filename.replace(/\.(cbz|cbr|pdf)$/i, "");
  // 0. Si c'est un Hors-Série ou Spin-off, jamais de numéro de tome principal
  if (isHorsSerie(filename)) {
    return [];
  }
  // 1. Plage avec tiret : T01-02, T01-T02, Tome 1-3
  const rangeMatch = clean.match(/(?:tome|t\.?|vol\.?|v\.?|#)\s*0*(\d{1,4})\s*[-–]\s*(?:tome|t\.?|vol\.?|v\.?|#)?\s*0*(\d{1,4})(?!\w)/i);
  if (rangeMatch) {
    const start = parseInt(rangeMatch[1], 10);
    const end = parseInt(rangeMatch[2], 10);
    if (end >= start && end - start <= 20) {
      const arr = [];
      for (let i = start; i <= end; i++) arr.push(i);
      return arr;
    }
  }
  // 2. Liste séparée par des espaces : T01 02 03, T04 T05 T06, ou 01 02 03
  const listMatch = clean.match(/(?:(?:tome|t\.?|vol\.?|v\.?|#)\s*|(?:^|[\s\-_]))0*(\d{1,3}(?:\s+(?:tome|t\.?|vol\.?|v\.?|#)?\s*0*\d{1,3})+)(?=$|[\s\-_.])/i);
  if (listMatch) {
    const nums = [...listMatch[1].matchAll(/\d{1,3}/g)].map(m => parseInt(m[0], 10));
    if (nums.length > 1 && nums.length <= 15) return nums;
  }
  const single = extractTomeNumber(filename);
  return single !== null ? [single] : [];
}

function extractTomeNumber(filename) {
  let clean = filename.replace(/\.(cbz|cbr|pdf)$/i, "");
  // Retirer tout ce qui est entre parenthèses ou crochets (années, résolutions [1920], etc.)
  clean = clean.replace(/[\(\[][^\)\]]*[\)\]]/g, " ");
  // 1. Chercher un motif explicite : Tome 01, T01, Vol 01, V01, #01
  const explicit = clean.match(/(?:tome|t\.?|vol\.?|v\.?|#)\s*0*(\d{1,3})(?!\w)/i);
  if (explicit) return parseInt(explicit[1], 10);
  // 2. Sinon, prendre un nombre isolé < 1900 (pour ignorer les années 1990..2026)
  const matches = [...clean.matchAll(/(?:^|[\s\-_])0*(\d{1,3})(?=$|[\s\-_.])/g)]
    .map(m => parseInt(m[1], 10))
    .filter(n => n < 1900);
  if (matches.length > 0) return matches[0];
  return null;
}

function computeMissingTomes() {
  for (const serie of Object.values(library.series)) {
    const allNums = [];
    for (const t of serie.tomes) {
      if (t.tomeRange && t.tomeRange.length > 0) allNums.push(...t.tomeRange);
      else if (t.tomeNum !== null) allNums.push(t.tomeNum);
    }
    if (allNums.length === 0) continue;
    const customTotal = userConfig.serieTotals[serie.name] || 0;
    const maxTome = Math.max(...allNums, customTotal);
    const ownedSet = new Set(allNums);
    const ignoredSet = new Set(userConfig.ignoredMissing[serie.name] || []);
    serie.missing = [];
    for (let i = 1; i <= maxTome; i++) {
      if (!ownedSet.has(i) && !ignoredSet.has(i)) {
        serie.missing.push({
          serie: serie.name,
          category: serie.category,
          tomeNum: i,
          thumbnail: (serie.imageByTome && serie.imageByTome[i]) ? serie.imageByTome[i] : null,
          owned: false
        });
      }
    }
  }
}

// --- AFFICHAGE & NAVIGATION ---
function switchView(viewName) {
  document.querySelectorAll(".view").forEach(v => v.classList.remove("active"));
  document.querySelectorAll(".nav-item").forEach(n => n.classList.remove("active"));

  const navBtn = document.querySelector(`.nav-item[data-view="${viewName}"]`);
  if (navBtn) navBtn.classList.add("active");

  if (viewName === "bd" || viewName === "manga" || viewName === "series") {
    document.getElementById("view-series").classList.add("active");
    const titles = {
      series: "📚 Toutes les séries",
      bd: "💬 Bandes Dessinées",
      manga: "⛩️ Mangas"
    };
    document.getElementById("series-view-title").textContent = titles[viewName];
    renderSeriesGrid(viewName);
  } else if (viewName === "missing") {
    document.getElementById("view-missing").classList.add("active");
    renderMissingView();
  } else if (viewName === "oneshots") {
    document.getElementById("view-oneshots").classList.add("active");
    renderOneShotsView();
  } else if (viewName === "toread") {
    document.getElementById("view-toread").classList.add("active");
    renderToReadView();
  } else if (viewName === "lectures") {
    document.getElementById("view-lectures").classList.add("active");
    renderLecturesView();
  } else {
    document.getElementById("view-" + viewName).classList.add("active");
  }
}

function renderLecturesView() {
  const container = document.getElementById("lectures-container");
  container.innerHTML = "";
  const byId = new Map(library.albums.map(a => [a.id, a]));
  const groups = {};

  [...userConfig.readAlbums].reverse().forEach(id => {
    const album = byId.get(id);
    if (!album) return;
    const ts = userConfig.readDates[id];
    let label = "Lectures précédentes";
    let sortKey = 0;
    if (ts) {
      const d = new Date(ts);
      const m = d.toLocaleDateString("fr-FR", { month: "long", year: "numeric" });
      label = m.charAt(0).toUpperCase() + m.slice(1);
      sortKey = d.getFullYear() * 100 + d.getMonth();
    }
    if (!groups[label]) groups[label] = { label, sortKey, albums: [] };
    groups[label].albums.push(album);
  });

  const sortedGroups = Object.values(groups).sort((a, b) => b.sortKey - a.sortKey);
  if (sortedGroups.length === 0) {
    container.innerHTML = `<p style="color:var(--text-muted)">Aucun album marqué comme lu pour le moment.</p>`;
    return;
  }

  sortedGroups.forEach(g => {
    const count = g.albums.reduce((acc, a) => acc + getAlbumWeight(a), 0);
    const groupEl = document.createElement("div");
    groupEl.className = "toread-serie-group";
    const title = document.createElement("div");
    title.className = "toread-serie-title";
    title.textContent = `${g.label} — ${count} album${count > 1 ? "s" : ""} lu${count > 1 ? "s" : ""}`;
    const grid = document.createElement("div");
    grid.className = "covers-grid";
    g.albums.forEach(album => grid.appendChild(createCoverCard(album)));
    groupEl.appendChild(title);
    groupEl.appendChild(grid);
    container.appendChild(groupEl);
  });
}

function isOneShotFolder(name) {
  return /one[- ]?shot/i.test(name);
}

function renderOneShotsView() {
  const grid = document.getElementById("oneshots-grid");
  grid.innerHTML = "";
  const oneshots = library.albums
    .filter(a => isOneShotFolder(a.serie))
    .sort((a, b) => a.name.localeCompare(b.name));

  document.getElementById("oneshots-view-title").textContent = `🎯 One-Shots (${oneshots.length})`;
  if (oneshots.length === 0) {
    grid.innerHTML = `<p style="color:var(--text-muted)">Aucun album dans un dossier "One Shot".</p>`;
    return;
  }
  oneshots.forEach(album => grid.appendChild(createCoverCard(album)));
}

function renderToReadView() {
  const container = document.getElementById("toread-container");
  container.innerHTML = "";
  const readSet = getReadSet();
  const seriesList = Object.values(library.series).sort((a, b) => a.name.localeCompare(b.name));
  let totalToRead = 0;

  seriesList.forEach(serie => {
    const unread = serie.tomes.filter(t => !readSet.has(t.id));
    if (unread.length === 0) return;
    totalToRead += unread.reduce((acc, t) => acc + getAlbumWeight(t), 0);

    const group = document.createElement("div");
    group.className = "toread-serie-group";
    const title = document.createElement("div");
    title.className = "toread-serie-title";
    title.innerHTML = `<span>▸ ${escapeHtml(serie.name)}</span><span style="color:var(--accent-orange)">${unread.length}</span>`;
    const grid = document.createElement("div");
    grid.className = "covers-grid hidden";
    unread.forEach(album => grid.appendChild(createCoverCard(album)));
    title.addEventListener("click", () => {
      const isHidden = grid.classList.toggle("hidden");
      title.firstElementChild.textContent = `${isHidden ? "▸" : "▾"} ${serie.name}`;
    });
    group.appendChild(title);
    group.appendChild(grid);
    container.appendChild(group);
  });

  document.getElementById("toread-view-title").textContent = `📖 Mes ${totalToRead} albums à lire`;
}

function renderMissingView() {
  const container = document.getElementById("missing-container");
  container.innerHTML = "";
  const seriesList = Object.values(library.series)
    .filter(s => s.missing && s.missing.length > 0)
    .sort((a, b) => a.name.localeCompare(b.name));

  let totalMissing = 0;
  seriesList.forEach(serie => {
    totalMissing += serie.missing.length;
    const group = document.createElement("div");
    group.className = "toread-serie-group";
    const title = document.createElement("div");
    title.className = "toread-serie-title";
    title.innerHTML = `<span>▸ ${escapeHtml(serie.name)}</span><span style="color:var(--accent-orange)">${serie.missing.length}</span>`;
    const grid = document.createElement("div");
    grid.className = "covers-grid hidden";
    serie.missing.forEach(m => grid.appendChild(createCoverCard(m)));
    title.addEventListener("click", () => {
      const isHidden = grid.classList.toggle("hidden");
      title.firstElementChild.textContent = `${isHidden ? "▸" : "▾"} ${serie.name}`;
    });
    group.appendChild(title);
    group.appendChild(grid);
    container.appendChild(group);
  });

  document.getElementById("missing-view-title").textContent = `🌑 Mes ${totalMissing} tomes manquants`;
}

function getAlbumWeight(album) {
  return (album.tomeRange && album.tomeRange.length > 0) ? album.tomeRange.length : 1;
}

function updateDashboard() {
  const totalOwned = library.albums.reduce((acc, a) => acc + getAlbumWeight(a), 0);
  const bdCount = library.albums.filter(a => a.category === "BD").reduce((acc, a) => acc + getAlbumWeight(a), 0);
  const mangaCount = library.albums.filter(a => a.category === "Manga").reduce((acc, a) => acc + getAlbumWeight(a), 0);
  const missingCount = Object.values(library.series).reduce((acc, s) => acc + s.missing.length, 0);

  document.getElementById("stat-albums").textContent = totalOwned;
  document.getElementById("stat-bd").textContent = bdCount;
  document.getElementById("stat-manga").textContent = mangaCount;
  document.getElementById("stat-missing").textContent = missingCount;

  const readSet = getReadSet();
  const readCount = library.albums.filter(a => readSet.has(a.id)).reduce((acc, a) => acc + getAlbumWeight(a), 0);
  const toReadCount = totalOwned - readCount;
  document.getElementById("stat-read").textContent = `${readCount} / ${toReadCount}`;

  let listToShow = [];
  if (currentDashTab === "read") {
    const byId = new Map(library.albums.map(a => [a.id, a]));
    listToShow = [...userConfig.readAlbums].reverse().map(id => byId.get(id)).filter(Boolean).slice(0, 18);
  } else if (currentDashTab === "progress") {
    const byId = new Map(library.albums.map(a => [a.id, a]));
    listToShow = Object.entries(userConfig.inProgress)
      .sort((a, b) => (b[1].updatedAt || 0) - (a[1].updatedAt || 0))
      .map(([id]) => byId.get(id))
      .filter(Boolean)
      .slice(0, 18);
  } else {
    listToShow = [...library.albums]
      .sort((a, b) => new Date(b.createdTime) - new Date(a.createdTime))
      .slice(0, 18);
  }

  const recentGrid = document.getElementById("recent-grid");
  recentGrid.innerHTML = "";
  if (currentDashTab === "offline") {
    getAllOfflineIds().then(ids => {
      const byId = new Map(library.albums.map(a => [a.id, a]));
      const offList = ids.map(id => byId.get(id)).filter(Boolean);
      if (offList.length === 0) {
        recentGrid.innerHTML = `<p style="color:var(--text-muted)">Aucun album téléchargé hors-ligne.</p>`;
        return;
      }
      offList.forEach(album => recentGrid.appendChild(createCoverCard(album)));
    });
    return;
  }
  listToShow.forEach(album => recentGrid.appendChild(createCoverCard(album)));
}

function buildAlphaBar() {
  const bar = document.getElementById("alpha-bar");
  if (!bar) return;
  const letters = ["ALL", "0-9", ..."ABCDEFGHIJKLMNOPQRSTUVWXYZ".split("")];
  bar.innerHTML = "";
  letters.forEach(l => {
    const btn = document.createElement("button");
    btn.className = "alpha-btn" + (l === currentAlphaFilter ? " active" : "");
    btn.textContent = l === "ALL" ? "Tout" : l;
    btn.addEventListener("click", () => {
      currentAlphaFilter = l;
      bar.querySelectorAll(".alpha-btn").forEach(b => b.classList.remove("active"));
      btn.classList.add("active");
      renderSeriesGrid(currentSeriesFilter);
    });
    bar.appendChild(btn);
  });
}

function renderSeriesGrid(filter, searchQuery = "") {
  currentSeriesFilter = filter;
  const grid = document.getElementById("series-grid");
  grid.innerHTML = "";
  grid.className = seriesViewMode === "list" ? "series-grid" : "series-mosaic";

  const list = Object.values(library.series)
    .filter(s => {
      if (isOneShotFolder(s.name)) return false;
      if (filter === "bd" && s.category !== "BD") return false;
      if (filter === "manga" && s.category !== "Manga") return false;
      if (filter === "missing" && s.missing.length === 0) return false;
      if (searchQuery && !s.name.toLowerCase().includes(searchQuery)) return false;
      if (currentAlphaFilter !== "ALL") {
        const firstChar = s.name.trim().charAt(0).toUpperCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
        if (currentAlphaFilter === "0-9") {
          if (!/[0-9]/.test(firstChar)) return false;
        } else if (firstChar !== currentAlphaFilter) {
          return false;
        }
      }
      return true;
    })
    .sort((a, b) => a.name.localeCompare(b.name));

  if (list.length === 0) {
    grid.innerHTML = `<p style="color:var(--text-muted)">Aucune série trouvée. Vérifie tes dossiers dans "Dossiers Drive".</p>`;
    return;
  }

  const readSet = getReadSet();
  list.forEach(serie => {
    const mainNums = new Set();
    let oneShotCount = 0;
    serie.tomes.forEach(t => {
      if (isHorsSerie(t.name)) return;
      if (t.tomeRange && t.tomeRange.length > 0) t.tomeRange.forEach(n => mainNums.add(n));
      else if (t.tomeNum !== null) mainNums.add(t.tomeNum);
      else oneShotCount++;
    });
    const mainOwned = mainNums.size + oneShotCount;
    const hsCount = serie.tomes.filter(t => isHorsSerie(t.name)).length;
    const total = mainOwned + serie.missing.length;
    const isComplete = serie.missing.length === 0;
    const pct = total > 0 ? Math.round((mainOwned / total) * 100) : 100;

    const st = getSerieStatus(serie.name);
    const statusLabel = st ? ` • <span style="color:var(--accent-orange)">${st}</span>` : "";
    const toReadCount = serie.tomes.filter(a => !readSet.has(a.id)).reduce((acc, a) => acc + getAlbumWeight(a), 0);
    const toReadLabel = toReadCount > 0
      ? ` • <span style="color:#9aa0a6">📖 ${toReadCount} à lire</span>`
      : ` • <span style="color:#2ecc71">✓ Tout lu</span>`;

    const firstCover = (serie.tomes.find(t => t.thumbnail) || {}).thumbnail || null;

    if (seriesViewMode === "grid") {
      const card = document.createElement("div");
      card.className = "cover-card";
      const thumbHtml = firstCover
        ? `<img src="${firstCover}" alt="" loading="lazy" onerror="handleCoverError(this, '${firstCover}')">`
        : `<span style="font-size:0.85rem;color:var(--text-muted);padding:8px">${escapeHtml(serie.name)}</span>`;
      card.innerHTML = `
        <div class="cover-thumb">
          ${thumbHtml}
          <span class="serie-mosaic-badge ${isComplete ? "is-complete" : ""}">${mainOwned}/${total} ${isComplete ? "✓" : ""}</span>
        </div>
        <div class="cover-title" title="${escapeHtml(serie.name)}">${escapeHtml(serie.name)}</div>
        <div class="cover-sub ${toReadCount === 0 ? "is-all-read" : ""}">${st ? st : serie.category}${toReadCount > 0 ? ` • 📖 ${toReadCount}` : " • ✓ Lu"}</div>
      `;
      card.addEventListener("click", () => openSerieDetail(serie));
      grid.appendChild(card);
    } else {
      const row = document.createElement("div");
      row.className = "serie-row";
      const miniThumb = firstCover ? `<img src="${firstCover}" alt="" loading="lazy">` : escapeHtml(serie.name.slice(0, 2).toUpperCase());
      row.innerHTML = `
        <div class="serie-row-thumb">${miniThumb}</div>
        <div class="serie-row-left">
          <div class="serie-row-title">${escapeHtml(serie.name)}</div>
          <div class="serie-row-cat">${serie.category}${statusLabel}${hsCount > 0 ? ` • +${hsCount} HS` : ""}${toReadLabel}</div>
        </div>
        <div class="serie-row-right">
          <div class="serie-row-count ${isComplete ? "is-complete" : ""}">
            ${mainOwned}/${total} ${isComplete ? "✓" : ""}
          </div>
          <div class="serie-progress-bar">
            <div class="serie-progress-fill ${isComplete ? "is-complete" : ""}" style="width:${pct}%"></div>
          </div>
        </div>
      `;
      row.addEventListener("click", () => openSerieDetail(serie));
      grid.appendChild(row);
    }
  });
}

function openSerieDetail(serie) {
  const ca = document.querySelector(".content-area");
  if (document.getElementById("view-series").classList.contains("active")) {
    savedSeriesScroll = window.scrollY || (ca ? ca.scrollTop : 0);
  }
  currentSerie = serie;
  document.querySelectorAll(".view").forEach(v => v.classList.remove("active"));
  document.getElementById("view-serie-detail").classList.add("active");
  document.getElementById("serie-detail-title").textContent = serie.name;
  document.getElementById("serie-detail-badge").textContent = serie.category;

  const btnStatus = document.getElementById("btn-serie-status");
  const curSt = getSerieStatus(serie.name);
  btnStatus.textContent = curSt ? `📌 ${curSt}` : "📌 Définir statut";
  btnStatus.onclick = () => {
    toggleSerieStatus(serie.name);
    openSerieDetail(serie);
    renderSeriesGrid("all");
  };

  const btnTotal = document.getElementById("btn-serie-total");
  const curTotal = userConfig.serieTotals[serie.name] || "";
  btnTotal.textContent = curTotal ? `🔢 Total : ${curTotal}` : "🔢 Total tomes";
  btnTotal.onclick = () => {
    const val = prompt(`Nombre total de tomes parus pour "${serie.name}" :`, curTotal || "");
    if (val === null) return;
    const num = parseInt(val, 10);
    if (num > 0) userConfig.serieTotals[serie.name] = num;
    else delete userConfig.serieTotals[serie.name];
    saveConfigToDrive();
    computeMissingTomes();
    updateDashboard();
    openSerieDetail(serie);
    renderSeriesGrid("all");
  };

  const btnMarkAll = document.getElementById("btn-serie-mark-all-read");
  btnMarkAll.onclick = () => {
    const set = getReadSet();
    const now = Date.now();
    serie.tomes.forEach(t => {
      if (!set.has(t.id)) {
        set.add(t.id);
        userConfig.readDates[t.id] = now;
      }
      delete userConfig.inProgress[t.id];
    });
    userConfig.readAlbums = [...set];
    saveConfigToDrive();
    updateDashboard();
    openSerieDetail(serie);
    renderSeriesGrid(currentSeriesFilter);
  };

  const grid = document.getElementById("serie-tomes-grid");
  grid.innerHTML = "";
  grid.className = tomesViewMode === "list" ? "covers-list" : "covers-grid";

  // Supprimer une éventuelle ancienne section HS
  const oldHsHeader = document.getElementById("hs-section-header");
  const oldHsGrid = document.getElementById("hs-tomes-grid");
  if (oldHsHeader) oldHsHeader.remove();
  if (oldHsGrid) oldHsGrid.remove();

  const mainTomes = [...serie.tomes.filter(t => !isHorsSerie(t.name)), ...serie.missing]
    .sort((a, b) => (a.tomeNum ?? 9999) - (b.tomeNum ?? 9999));
  mainTomes.forEach(item => {
    grid.appendChild(tomesViewMode === "list" ? createTomeListRow(item) : createCoverCard(item));
  });

  const hsTomes = serie.tomes
    .filter(t => isHorsSerie(t.name))
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }));
  if (hsTomes.length > 0) {
    const hsHeader = document.createElement("div");
    hsHeader.id = "hs-section-header";
    hsHeader.className = "hs-section-header";
    hsHeader.textContent = `✨ Hors-séries & Spin-offs (${hsTomes.length})`;

    const hsGrid = document.createElement("div");
    hsGrid.id = "hs-tomes-grid";
    hsGrid.className = tomesViewMode === "list" ? "covers-list" : "covers-grid";
    hsTomes.forEach(item => {
      hsGrid.appendChild(tomesViewMode === "list" ? createTomeListRow(item) : createCoverCard(item));
    });

    grid.parentNode.appendChild(hsHeader);
    grid.parentNode.appendChild(hsGrid);
  }
}

function createTomeListRow(item) {
  const row = document.createElement("div");
  row.className = "tome-list-row" + (item.owned ? "" : " is-missing");
  const displayTitle = item.owned ? extractAlbumTitle(item.name, item.serie) : `Tome ${item.tomeNum} (Manquant)`;
  const thumbHtml = item.thumbnail
    ? `<img src="${item.thumbnail}" alt="" loading="lazy">`
    : `T${item.tomeNum || "?"}`;

  row.innerHTML = `
    <div class="tome-list-thumb">${thumbHtml}</div>
    <div class="tome-list-info">
      <div class="tome-list-title">${escapeHtml(displayTitle)}</div>
      <div class="tome-list-sub">${item.tomeNum ? "Tome " + item.tomeNum : ""} ${item.owned ? "• " + item.format : "• Manquant"}</div>
    </div>
  `;
  row.addEventListener("click", () => openAlbumModal(item));
  return row;
}

function extractAlbumTitle(filename, serieName) {
  let title = filename.replace(/\.(cbz|cbr|pdf)$/i, "");
  // Retirer le nom de la série au début si présent
  const escSerie = serieName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  title = title.replace(new RegExp("^" + escSerie + "\\s*[-–_:]?\\s*", "i"), "");
  // Retirer tout ce qui est entre parenthèses (...) ou crochets [...]
  title = title.replace(/\s*[\(\[][^\)\]]*[\)\]]/g, "").trim();
  return title || filename;
}

function handleCoverError(imgEl, url) {
  if (imgEl.dataset.retried || !accessToken) return;
  imgEl.dataset.retried = "1";
  const m = url.match(/[?&]id=([^&]+)/);
  if (!m) return;
  fetch(`https://www.googleapis.com/drive/v3/files/${m[1]}?alt=media`, {
    headers: { Authorization: "Bearer " + accessToken }
  })
    .then(r => (r.ok ? r.blob() : Promise.reject()))
    .then(blob => { imgEl.src = URL.createObjectURL(blob); })
    .catch(() => {});
}

function createCoverCard(item) {
  const card = document.createElement("div");
  card.className = "cover-card" + (item.owned ? "" : " is-missing");

  const thumbHtml = item.thumbnail
    ? `<img src="${item.thumbnail}" alt="" loading="lazy" onerror="handleCoverError(this, '${item.thumbnail}')">`
    : `<span style="font-size:0.8rem;color:var(--text-muted)">${escapeHtml(item.serie)}<br>Tome ${item.tomeNum || "?"}</span>`;

  const displayTitle = item.owned ? extractAlbumTitle(item.name, item.serie) : `Tome ${item.tomeNum} (Manquant)`;

  const isRead = item.owned && getReadSet().has(item.id);
  card.innerHTML = `
    <div class="cover-thumb">
      ${thumbHtml}
      ${item.owned ? `<span class="cover-badge-format">${item.format}</span>` : ""}
    </div>
    <div class="cover-title" title="${escapeHtml(displayTitle)}">${escapeHtml(displayTitle)}</div>
    <div class="cover-sub">${item.tomeNum ? "Tome " + item.tomeNum : escapeHtml(item.serie)}</div>
    ${item.owned ? `<button class="btn-read-toggle ${isRead ? "is-read" : ""}">${isRead ? "✓ Lu" : "○ À lire"}</button>` : ""}
  `;

  if (item.owned) {
    const btnToggle = card.querySelector(".btn-read-toggle");
    btnToggle.addEventListener("click", (e) => {
      e.stopPropagation();
      toggleAlbumRead(item.id);
      const nowRead = getReadSet().has(item.id);
      btnToggle.classList.toggle("is-read", nowRead);
      btnToggle.textContent = nowRead ? "✓ Lu" : "○ À lire";
    });
  }

  card.addEventListener("click", () => openAlbumModal(item));
  return card;
}

// --- MODALE ALBUM ---
function openAlbumModal(item) {
  document.getElementById("modal-album-title").textContent = `${item.serie}${item.tomeNum ? " — Tome " + item.tomeNum : ""}`;
  document.getElementById("modal-serie-name").textContent = item.serie;
  document.getElementById("modal-tome-num").textContent = item.tomeNum || "—";
  document.getElementById("modal-category").textContent = item.category;
  document.getElementById("modal-format").textContent = item.owned ? item.format : "Non possédé";
  document.getElementById("modal-status").textContent = item.owned ? "✅ Dans ta bibliothèque" : "🌑 Manquant";
  document.getElementById("modal-filename").textContent = item.owned ? item.name : "—";

  const coverBox = document.getElementById("modal-cover-box");
  coverBox.innerHTML = item.thumbnail
    ? `<img src="${item.thumbnail}" alt="" onerror="handleCoverError(this, '${item.thumbnail}')">`
    : `<span style="color:var(--text-muted);padding:12px;text-align:center">${escapeHtml(item.serie)}</span>`;

  const btnRead = document.getElementById("btn-read-album");
  if (item.owned) {
    btnRead.disabled = false;
    btnRead.textContent = "📖 Lire cet album";
    btnRead.onclick = () => {
      closeModal();
      openReader(item);
    };
  } else {
    btnRead.disabled = false;
    btnRead.textContent = "🚫 Ignorer ce manquant";
    btnRead.onclick = () => {
      if (!userConfig.ignoredMissing[item.serie]) userConfig.ignoredMissing[item.serie] = [];
      if (!userConfig.ignoredMissing[item.serie].includes(item.tomeNum)) {
        userConfig.ignoredMissing[item.serie].push(item.tomeNum);
      }
      saveConfigToDrive();
      computeMissingTomes();
      updateDashboard();
      closeModal();
      if (currentSerie) openSerieDetail(currentSerie);
      renderSeriesGrid("all");
    };
  }

  const btnModalRead = document.getElementById("btn-modal-toggle-read");
  if (item.owned) {
    btnModalRead.classList.remove("hidden");
    const updateModalReadBtn = () => {
      const r = getReadSet().has(item.id);
      btnModalRead.textContent = r ? "✓ Lu" : "○ À lire";
      btnModalRead.style.borderColor = r ? "#2ecc71" : "";
      btnModalRead.style.color = r ? "#2ecc71" : "";
    };
    updateModalReadBtn();
    btnModalRead.onclick = () => {
      toggleAlbumRead(item.id);
      updateModalReadBtn();
    };
  } else {
    btnModalRead.classList.add("hidden");
  }

  const btnOffline = document.getElementById("btn-modal-offline");
  if (item.owned) {
    btnOffline.classList.remove("hidden");
    const refreshOfflineBtn = async () => {
      const has = await getOfflineFile(item.id);
      if (has) {
        btnOffline.textContent = "✈️ Disponible hors-ligne (Supprimer)";
        btnOffline.style.borderColor = "#2ecc71";
        btnOffline.style.color = "#2ecc71";
      } else {
        btnOffline.textContent = "📥 Télécharger hors-ligne";
        btnOffline.style.borderColor = "";
        btnOffline.style.color = "";
      }
    };
    refreshOfflineBtn();
    btnOffline.onclick = async () => {
      const has = await getOfflineFile(item.id);
      if (has) {
        await deleteOfflineFile(item.id);
        refreshOfflineBtn();
      } else {
        if (!accessToken) {
          alert("Connecte-toi à Google pour télécharger cet album.");
          return;
        }
        btnOffline.disabled = true;
        btnOffline.textContent = "⏳ Téléchargement...";
        try {
          const r = await fetch(`https://www.googleapis.com/drive/v3/files/${item.id}?alt=media`, {
            headers: { Authorization: "Bearer " + accessToken }
          });
          if (!r.ok) throw new Error("Erreur " + r.status);
          const buf = await r.arrayBuffer();
          await saveOfflineFile(item.id, buf);
        } catch (e) {
          alert("Erreur de téléchargement : " + e.message);
        } finally {
          btnOffline.disabled = false;
          refreshOfflineBtn();
        }
      }
    };
  } else {
    btnOffline.classList.add("hidden");
  }

  const starsEl = document.getElementById("modal-stars");
  starsEl.innerHTML = "";
  if (item.owned) {
    const curRating = userConfig.ratings[item.id] || 0;
    for (let s = 1; s <= 5; s++) {
      const sb = document.createElement("button");
      sb.className = "star-btn" + (s <= curRating ? " active" : "");
      sb.textContent = "★";
      sb.onclick = () => {
        userConfig.ratings[item.id] = s;
        saveConfigToDrive();
        openAlbumModal(item);
      };
      starsEl.appendChild(sb);
    }
  } else {
    starsEl.textContent = "—";
  }

  const dateRow = document.getElementById("modal-read-date-row");
  const monthInput = document.getElementById("modal-read-month");
  if (item.owned && getReadSet().has(item.id)) {
    dateRow.classList.remove("hidden");
    const ts = userConfig.readDates[item.id];
    if (ts) {
      const d = new Date(ts);
      monthInput.value = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
    } else {
      monthInput.value = "";
    }
    monthInput.onchange = () => {
      if (monthInput.value) {
        const [y, m] = monthInput.value.split("-").map(Number);
        userConfig.readDates[item.id] = new Date(y, m - 1, 15).getTime();
      } else {
        delete userConfig.readDates[item.id];
      }
      saveConfigToDrive();
    };
  } else {
    dateRow.classList.add("hidden");
  }

  document.getElementById("album-modal").classList.remove("hidden");
  const albumTitle = item.owned ? extractAlbumTitle(item.name, item.serie) : "";
  fetchSerieSummary(item.serie, item.category, item.tomeNum, albumTitle);
}

async function fetchSerieSummary(serieName, category, tomeNum, albumTitle = "") {
  const el = document.getElementById("modal-summary");
  el.textContent = "Recherche du résumé du tome...";
  try {
    // 1. Google Books FR : chercher d'abord avec le titre exact ou le numéro de tome
    const cleanTitle = albumTitle.replace(/^(?:tome|t\.?)\s*\d+\s*[-–:]?\s*/i, "").trim();
    const queries = [];
    if (cleanTitle && cleanTitle.length > 3 && !/^\d+$/.test(cleanTitle)) {
      queries.push(`"${serieName}" "${cleanTitle}"`);
    }
    if (tomeNum !== null && tomeNum !== undefined) {
      queries.push(`intitle:"${serieName}" "Tome ${tomeNum}"`);
      queries.push(`intitle:"${serieName}" "${tomeNum}"`);
    }

    for (const q of queries) {
      const gbUrl = `https://www.googleapis.com/books/v1/volumes?q=${encodeURIComponent(q)}&langRestrict=fr&maxResults=8`;
      const gbRes = await fetch(gbUrl);
      if (gbRes.ok) {
        const gbJson = await gbRes.json();
        const items = gbJson.items || [];
        const match = items.find(it => {
          const info = it.volumeInfo;
          if (!info || !info.description) return false;
          if (tomeNum !== null && tomeNum !== undefined) {
            const t = (info.title || "") + " " + (info.subtitle || "");
            return new RegExp(`(?:tome|t\\.?|vol\\.?|#)?\\s*0*${tomeNum}(?!\\d)`, "i").test(t);
          }
          return true;
        });
        if (match) {
          el.textContent = match.volumeInfo.description.replace(/<[^>]+>/g, "");
          return;
        }
      }
    }

    el.textContent = "Aucun résumé spécifique trouvé pour ce tome.";
  } catch {
    el.textContent = "Résumé indisponible.";
  }
}

function closeModal() {
  document.getElementById("album-modal").classList.add("hidden");
}

// --- VISIONNEUSE CBZ & PDF ---
async function openReader(album) {
  const overlay = document.getElementById("reader-overlay");
  const loader = document.getElementById("reader-loader");
  const imgEl = document.getElementById("reader-img");
  const pdfCanvas = document.getElementById("reader-pdf-canvas");

  overlay.classList.remove("hidden");
  loader.classList.remove("hidden");
  imgEl.classList.add("hidden");
  pdfCanvas.classList.add("hidden");

  document.getElementById("reader-title").textContent = `${album.serie} ${album.tomeNum ? "- T" + album.tomeNum : ""}`;
  readerState.albumId = album.id;
  readerState.isMangaDirection = (album.category === "Manga");

  try {
    let arrayBuffer = await getOfflineFile(album.id);
    if (!arrayBuffer) {
      if (!accessToken) throw new Error("Hors-ligne : cet album n'a pas été téléchargé.");
      const res = await fetch(`https://www.googleapis.com/drive/v3/files/${album.id}?alt=media`, {
        headers: { Authorization: "Bearer " + accessToken }
      });
      if (res.status === 401) {
        if (tokenClient) tokenClient.requestAccessToken({ prompt: "" });
        throw new Error("Session Google expirée, reconnexion en cours... Réessaie dans 2 secondes.");
      }
      if (!res.ok) throw new Error("Erreur Drive (" + res.status + ")");
      arrayBuffer = await res.arrayBuffer();
    }

    const header = new Uint8Array(arrayBuffer.slice(0, 4));
    const isZipMagic = header[0] === 0x50 && header[1] === 0x4B; // "PK"
    const isRarMagic = header[0] === 0x52 && header[1] === 0x61 && header[2] === 0x72 && header[3] === 0x21; // "Rar!"

    if (isZipMagic || (album.format === "CBZ" && !isRarMagic)) {
      readerState.type = "cbz";
      const zip = await JSZip.loadAsync(arrayBuffer);
      const imageFiles = Object.keys(zip.files)
        .filter(name => /\.(jpe?g|png|webp|gif)$/i.test(name) && !name.startsWith("__MACOSX"))
        .sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" }));

      readerState.pages = [];
      for (const name of imageFiles) {
        const blob = await zip.files[name].async("blob");
        readerState.pages.push(URL.createObjectURL(blob));
      }
      readerState.totalPages = readerState.pages.length;
      const savedProg = userConfig.inProgress[album.id];
      readerState.currentPage = (savedProg && savedProg.page <= readerState.totalPages) ? savedProg.page : 1;
      if (!album.thumbnail && readerState.pages[0]) {
        const img = new Image();
        img.onload = () => {
          const dataUrl = resizeImageToCover(img);
          album.thumbnail = dataUrl;
          saveCachedCover(album.id, dataUrl);
        };
        img.src = readerState.pages[0];
      }
      loader.classList.add("hidden");
      imgEl.classList.remove("hidden");
      renderCurrentPage();
    } else if (isRarMagic || album.format === "CBR") {
      readerState.type = "cbz";
      const { createExtractorFromData } = await import("https://esm.sh/node-unrar-js@2.0.2");
      const wasmBinary = await fetch("https://cdn.jsdelivr.net/npm/node-unrar-js@2.0.2/esm/js/unrar.wasm").then(r => r.arrayBuffer());
      const extractor = await createExtractorFromData({ data: arrayBuffer, wasmBinary });
      const extracted = extractor.extract();
      const entries = [];
      for (const file of extracted.files) {
        if (!file.fileHeader.flags.directory && /\.(jpe?g|png|webp|gif)$/i.test(file.fileHeader.name) && !file.fileHeader.name.includes("__MACOSX")) {
          entries.push({
            path: file.fileHeader.name,
            blob: new Blob([file.extraction])
          });
        }
      }
      entries.sort((a, b) => a.path.localeCompare(b.path, undefined, { numeric: true, sensitivity: "base" }));
      readerState.pages = entries.map(e => URL.createObjectURL(e.blob));
      readerState.totalPages = readerState.pages.length;
      const savedProg = userConfig.inProgress[album.id];
      readerState.currentPage = (savedProg && savedProg.page <= readerState.totalPages) ? savedProg.page : 1;
      loader.classList.add("hidden");
      imgEl.classList.remove("hidden");
      renderCurrentPage();
    } else {
      readerState.type = "pdf";
      readerState.pdfDoc = await pdfjsLib.getDocument({ data: arrayBuffer }).promise;
      readerState.totalPages = readerState.pdfDoc.numPages;
      const savedProg = userConfig.inProgress[album.id];
      readerState.currentPage = (savedProg && savedProg.page <= readerState.totalPages) ? savedProg.page : 1;
      loader.classList.add("hidden");
      pdfCanvas.classList.remove("hidden");
      renderCurrentPage();
    }
  } catch (err) {
    loader.textContent = "Erreur de chargement : " + err.message;
  }
}

function isEffectiveDoublePage() {
  // En mode portrait (vertical) sur iPad/mobile (< 900px), toujours 1 seule page
  if (window.innerWidth < 900 && window.innerHeight > window.innerWidth) return false;
  return readerState.isDoublePage;
}

async function renderCurrentPage() {
  if (window.resetReaderZoom) window.resetReaderZoom();
  const doubleMode = isEffectiveDoublePage();
  const stage = document.getElementById("reader-stage");
  stage.classList.toggle("is-double", doubleMode);
  stage.style.flexDirection = (doubleMode && readerState.isMangaDirection) ? "row-reverse" : "row";

  const p1 = readerState.currentPage;
  const p2 = (doubleMode && p1 + 1 <= readerState.totalPages) ? p1 + 1 : null;

  document.getElementById("reader-page-info").textContent = p2
    ? `${p1}-${p2} / ${readerState.totalPages}`
    : `${p1} / ${readerState.totalPages}`;

  const currentEnd = p2 || p1;
  const pct = readerState.totalPages > 0 ? Math.round((currentEnd / readerState.totalPages) * 100) : 0;
  document.getElementById("reader-progress-fill").style.width = pct + "%";
  document.getElementById("reader-progress-pct").textContent = pct + "%";

  if (readerState.albumId && readerState.totalPages > 0 && !getReadSet().has(readerState.albumId)) {
    userConfig.inProgress[readerState.albumId] = {
      page: p1,
      total: readerState.totalPages,
      updatedAt: Date.now()
    };
    saveConfigToDrive();
  }

  const img1 = document.getElementById("reader-img");
  const img2 = document.getElementById("reader-img-2");
  const pdf1 = document.getElementById("reader-pdf-canvas");
  const pdf2 = document.getElementById("reader-pdf-canvas-2");

  if (readerState.type === "cbz") {
    img1.src = readerState.pages[p1 - 1];
    img1.classList.remove("hidden");
    if (p2) {
      img2.src = readerState.pages[p2 - 1];
      img2.classList.remove("hidden");
    } else {
      img2.classList.add("hidden");
    }
  } else if (readerState.type === "pdf") {
    await renderPdfPageToCanvas(p1, pdf1);
    pdf1.classList.remove("hidden");
    if (p2) {
      await renderPdfPageToCanvas(p2, pdf2);
      pdf2.classList.remove("hidden");
    } else {
      pdf2.classList.add("hidden");
    }
  }
}

async function renderPdfPageToCanvas(pageNum, canvas) {
  const page = await readerState.pdfDoc.getPage(pageNum);
  const ctx = canvas.getContext("2d");
  const baseVp = page.getViewport({ scale: 1 });
  const stage = document.getElementById("reader-stage");
  const targetH = stage.clientHeight || window.innerHeight;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const scale = (targetH / baseVp.height) * dpr;
  const viewport = page.getViewport({ scale });
  canvas.height = viewport.height;
  canvas.width = viewport.width;
  await page.render({ canvasContext: ctx, viewport }).promise;
}

function nextPage() {
  const step = isEffectiveDoublePage() ? 2 : 1;
  if (readerState.currentPage + step <= readerState.totalPages) {
    readerState.currentPage += step;
    renderCurrentPage();
  } else if (readerState.currentPage < readerState.totalPages) {
    readerState.currentPage = readerState.totalPages;
    renderCurrentPage();
  }
}

function prevPage() {
  const step = isEffectiveDoublePage() ? 2 : 1;
  if (readerState.currentPage - step >= 1) {
    readerState.currentPage -= step;
    renderCurrentPage();
  } else if (readerState.currentPage > 1) {
    readerState.currentPage = 1;
    renderCurrentPage();
  }
}

function closeReader() {
  document.getElementById("reader-overlay").classList.add("hidden");
  document.getElementById("reader-thumbs-drawer").classList.add("hidden");
  document.getElementById("reader-thumbs-drawer").innerHTML = "";
  if (readerState.type === "cbz") {
    readerState.pages.forEach(url => URL.revokeObjectURL(url));
  }
  readerState.pages = [];
  readerState.pdfDoc = null;
}

async function toggleReaderThumbs() {
  const drawer = document.getElementById("reader-thumbs-drawer");
  if (!drawer.classList.contains("hidden")) {
    drawer.classList.add("hidden");
    return;
  }
  drawer.classList.remove("hidden");
  if (drawer.children.length > 0) return;

  for (let i = 1; i <= readerState.totalPages; i++) {
    const item = document.createElement("div");
    item.className = "reader-thumb-item" + (i === readerState.currentPage ? " active" : "");

    if (readerState.type === "cbz") {
      item.innerHTML = `<img src="${readerState.pages[i - 1]}" loading="lazy"><div class="reader-thumb-num">Page ${i}</div>`;
    } else if (readerState.type === "pdf") {
      const canvas = document.createElement("canvas");
      item.appendChild(canvas);
      const num = document.createElement("div");
      num.className = "reader-thumb-num";
      num.textContent = "Page " + i;
      item.appendChild(num);
      readerState.pdfDoc.getPage(i).then(page => {
        const vp = page.getViewport({ scale: 0.25 });
        canvas.height = vp.height;
        canvas.width = vp.width;
        page.render({ canvasContext: canvas.getContext("2d"), viewport: vp });
      });
    }

    item.addEventListener("click", () => {
      readerState.currentPage = i;
      renderCurrentPage();
      drawer.classList.add("hidden");
    });
    drawer.appendChild(item);
  }
}

function escapeHtml(str) {
  if (!str) return "";
  return str.replace(/[&<>"']/g, m => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[m]));
}

