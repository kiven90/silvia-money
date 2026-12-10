/* Silvia Money, versione artifact.
 * 1. carica Pyodide e il backend Python (lo stesso del server, senza HTTP);
 * 2. legge il database SQLite dallo spazio dati dell'artifact (a pezzi da 150 KB);
 * 3. dopo ogni modifica salva solo i pezzi cambiati e poi il "manifest" con la nuova versione.
 * Due dispositivi: prima di salvare si controlla che nessun altro abbia salvato nel frattempo. */
(function () {
  "use strict";
  var PYO = new URL("./pyodide/", location.href).href; // file dell'artifact stesso: Claude non consente download da altri siti
  var DBFILE = "/data/silvia.db";
  var CHUNK = 150000;
  var MANIFEST = "silvia/manifest";
  var st = { saving: false, error: null, lastSaved: null };
  var py = null, engine = null, store = null, version = 0, chunks = [], dirty = false, timer = null, saving = null;
  var device = (crypto.randomUUID ? crypto.randomUUID() : String(Math.random()).slice(2));
  var readyResolve, readyReject;
  window.silviaReady = new Promise(function (res, rej) { readyResolve = res; readyReject = rej; });

  /* ---- diagnostica: cosa blocca il browser (regole di sicurezza della pagina, errori) ---- */
  var diag = [];
  document.addEventListener("securitypolicyviolation", function (e) {
    if (diag.length < 6) diag.push("bloccato " + (e.violatedDirective || "") + " " + String(e.blockedURI || "").slice(0, 80));
  });
  window.addEventListener("error", function (e) { if (diag.length < 6) diag.push("errore " + String(e.message || "").slice(0, 120)); });
  window.addEventListener("unhandledrejection", function (e) { if (diag.length < 6) diag.push("promessa " + String((e.reason && e.reason.message) || e.reason).slice(0, 120)); });

  /* ---- interfaccia di caricamento e stato ---- */
  var bootEl = document.getElementById("boot");
  function say(text, pct) {
    if (!bootEl) return;
    bootEl.querySelector("[data-msg]").textContent = text;
    if (pct != null) bootEl.querySelector("[data-bar]").style.width = pct + "%";
  }
  function fail(text) {
    if (diag.length) text += " Dettagli: " + diag.join(" | ");
    say(text, 100);
    bootEl.classList.add("boot-error");
    readyReject(new Error(text));
  }
  var pill = document.createElement("div");
  pill.className = "sync-pill";
  pill.setAttribute("role", "status");
  document.body.appendChild(pill);
  function showSync() {
    if (st.error) { pill.textContent = st.error; pill.className = "sync-pill sync-err"; }
    else if (st.saving || dirty) { pill.textContent = "Salvataggio…"; pill.className = "sync-pill sync-on"; }
    else { pill.className = "sync-pill"; }
  }
  pill.addEventListener("click", function () { if (st.error) { st.error = null; showSync(); schedule(0); } });

  /* ---- tema: segue quello di Claude se l'utente non ne ha scelto uno ---- */
  function applyTheme() {
    var saved = null;
    try { saved = localStorage.getItem("silvia.theme"); } catch (e) { /* niente */ }
    var t = document.documentElement.getAttribute("data-theme");
    var dark = saved ? saved === "dark" : t ? t === "dark" : matchMedia("(prefers-color-scheme: dark)").matches;
    document.documentElement.classList.toggle("dark", dark);
  }
  applyTheme();
  new MutationObserver(applyTheme).observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });

  /* ---- utilità ---- */
  function toB64(u8) {
    var s = "";
    for (var i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
    return btoa(s);
  }
  function fromB64(b64) {
    var bin = atob(b64), u = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
    return u;
  }
  async function hash(u8) {
    var h = new Uint8Array(await crypto.subtle.digest("SHA-256", u8));
    return Array.from(h.slice(0, 16)).map(function (b) { return b.toString(16).padStart(2, "0"); }).join("");
  }
  function withTimeout(p, ms, msg) {
    return Promise.race([p, new Promise(function (_, rej) { setTimeout(function () { rej(new Error(msg)); }, ms); })]);
  }
  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

  /* ---- spazio dati ---- */
  async function readRemote() {
    var snap = await store.doc(MANIFEST).get();
    var m = snap.exists ? snap.data() : null;
    if (!m || !Array.isArray(m.chunks) || !m.chunks.length) return null;
    var parts = await Promise.all(m.chunks.map(function (id) { return store.doc("silvia_chunks/" + id).get(); }));
    var bufs = parts.map(function (p) {
      if (!p.exists) throw new Error("Un pezzo dei dati manca: riprova tra poco.");
      return fromB64(p.data().d);
    });
    var size = bufs.reduce(function (a, b) { return a + b.length; }, 0);
    if (size !== m.size) throw new Error("Dati incompleti: riprova tra poco.");
    var out = new Uint8Array(size), off = 0;
    bufs.forEach(function (b) { out.set(b, off); off += b.length; });
    return { bytes: out, version: m.version || 0, chunks: m.chunks };
  }

  async function save() {
    if (saving) { await saving; if (dirty) return save(); return; }
    saving = (async function () {
      dirty = false; st.saving = true; showSync();
      var bytes = py.FS.readFile(DBFILE);
      var ids = [], pieces = [];
      for (var off = 0; off < bytes.length; off += CHUNK) {
        var piece = bytes.subarray(off, Math.min(off + CHUNK, bytes.length));
        pieces.push(piece);
        ids.push(await hash(piece));
      }
      var have = new Set(chunks);
      for (var i = 0; i < ids.length; i++) {
        if (!have.has(ids[i])) await store.doc("silvia_chunks/" + ids[i]).set({ d: toB64(pieces[i]) });
      }
      var mref = store.doc(MANIFEST), got = false;
      for (var k = 0; k < 20 && !got; k++) {
        var r = await mref.acquire({ holder: device, ttlMs: 20000 });
        got = r.acquired;
        if (!got) await sleep(800);
      }
      if (!got) throw new Error("Un altro dispositivo sta salvando: riprovo.");
      var cur = await mref.get();
      var cv = cur.exists && Array.isArray(cur.data().chunks) ? (cur.data().version || 0) : 0;
      if (cv !== version) {
        // Un altro dispositivo ha salvato dopo che avevamo letto i dati: vincono i suoi.
        st.error = "Un altro dispositivo ha salvato nello stesso momento: ho caricato i suoi dati. Controlla l'ultima operazione.";
        await applyRemote();
        return;
      }
      await mref.set({ version: version + 1, chunks: ids, size: bytes.length, savedAt: new Date().toISOString(), schema: 1 });
      var old = chunks;
      version += 1; chunks = ids; st.lastSaved = Date.now(); st.error = null;
      var keep = new Set(ids);
      for (var j = 0; j < old.length; j++) if (!keep.has(old[j])) await store.doc("silvia_chunks/" + old[j]).delete().catch(function () {});
    })().catch(function (e) {
      dirty = true;
      st.error = (e && e.code === "quota_exceeded") ? "Spazio dati pieno: scarica una copia completa da Impostazioni → Dati." :
        "Salvataggio non riuscito, riprovo tra poco. Tocca qui per riprovare subito.";
      setTimeout(function () { if (dirty) schedule(0); }, 15000);
    }).finally(function () { saving = null; st.saving = false; showSync(); });
    return saving;
  }
  function schedule(ms) {
    dirty = true; showSync();
    clearTimeout(timer);
    timer = setTimeout(save, ms == null ? 1200 : ms);
  }
  document.addEventListener("visibilitychange", function () { if (document.hidden && dirty) { clearTimeout(timer); save(); } });
  window.addEventListener("pagehide", function () { if (dirty) { clearTimeout(timer); save(); } });

  async function applyRemote() {
    var remote = await readRemote();
    if (!remote) return;
    py.FS.writeFile(DBFILE, remote.bytes);
    engine.reload();
    version = remote.version; chunks = remote.chunks;
    window.dispatchEvent(new Event("silvia:data-changed"));
  }

  /* ---- avvio ---- */
  async function start() {
    try {
      say("Apro lo spazio dati…", 5);
      for (var w = 0; w < 50 && !(window.claude && window.claude.use); w++) await sleep(100);
      if (!window.claude || !window.claude.use) return fail("Apri l'app da claude.ai con il tuo account: i dati sono salvati lì.");
      store = await withTimeout(window.claude.use("db"), 60000, "Lo spazio dati non risponde. Ricarica la pagina.");
      if (!store) return fail("Lo spazio dati non è disponibile in questa vista. Apri l'app da claude.ai con il tuo account.");
      say("Carico il motore di calcolo (la prima volta richiede qualche secondo)…", 15);
      await withTimeout(new Promise(function (res, rej) {
        var sc = document.createElement("script");
        sc.src = PYO + "pyodide.js";
        sc.onload = res;
        sc.onerror = function () { rej(new Error("Il motore di calcolo non si è scaricato.")); };
        document.head.appendChild(sc);
      }), 60000, "Il motore di calcolo non si scarica.");
      if (typeof loadPyodide !== "function") return fail("Il motore di calcolo non si è scaricato.");
      py = await withTimeout(loadPyodide({ indexURL: PYO }), 90000, "Il motore di calcolo non si avvia.");
      say("Carico i componenti…", 40);
      await withTimeout(py.loadPackage(["fastapi", "sqlalchemy", "sqlite3", "tzdata"], { messageCallback: function () {} }), 120000, "I componenti non si scaricano.");
      say("Preparo l'app…", 65);
      var files = await (await fetch("./pybundle.json")).json();
      Object.keys(files).forEach(function (p) {
        var app = p.indexOf("silvia/") === 0 || p.indexOf("alembic_app/") === 0 || p === "alembic.ini";
        var full = (app ? "/app/" : "/lib/") + p;
        py.FS.mkdirTree(full.substring(0, full.lastIndexOf("/")));
        py.FS.writeFile(full, files[p]);
      });
      py.FS.mkdirTree("/data");
      py.runPython("import sys, os\nsys.path[:0] = ['/app', '/lib']\nos.environ['SILVIA_ALEMBIC_DIR'] = '/app/alembic_app'");
      say("Leggo i tuoi dati…", 80);
      var remote = await withTimeout(readRemote(), 45000, "I dati non arrivano. Controlla la connessione e ricarica.");
      if (remote) { py.FS.writeFile(DBFILE, remote.bytes); version = remote.version; chunks = remote.chunks; }
      engine = py.pyimport("silvia.embedded");
      engine.start();
      if (!remote) await save(); // primo avvio: crea il database nello spazio dati
      store.doc(MANIFEST).onSnapshot(function (snap) {
        if (snap.metadata.fromCache || !snap.exists) return;
        var m = snap.data();
        if (Array.isArray(m.chunks) && (m.version || 0) > version && !dirty && !saving) {
          applyRemote().catch(function () {});
        }
      }, function () {});
      say("Pronto", 100);
      bootEl.remove();
      readyResolve();
    } catch (e) {
      console.error(e);
      fail("Avvio non riuscito: " + (e && e.message ? e.message : e) + " Ricarica la pagina.");
    }
  }

  window.silvia = {
    request: async function (method, path, query, body) {
      if (!engine) throw new Error("App non ancora pronta");
      var r = JSON.parse(await engine.request(method, path, query || "", body));
      if (method !== "GET" && r.status < 400) schedule();
      return r;
    },
    saveFile: async function (filename, blob) {
      var dl = await claude.use("downloads");
      if (!dl) throw new Error("Il download non è disponibile in questa vista.");
      await dl.save({ filename: filename, data: blob });
    },
    exportDb: async function () {
      if (dirty || saving) { clearTimeout(timer); await save(); }
      var d = new Date(), pad = function (n) { return String(n).padStart(2, "0"); };
      var name = "silvia-money-" + d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()) + ".sqlite";
      await window.silvia.saveFile(name, new Blob([py.FS.readFile(DBFILE)], { type: "application/octet-stream" }));
    },
    importDb: async function (file) {
      var u8 = new Uint8Array(await file.arrayBuffer());
      var head = new TextDecoder().decode(u8.subarray(0, 15));
      if (head !== "SQLite format 3") throw new Error("Il file non è una copia di Silvia Money.");
      py.FS.writeFile("/data/import.db", u8);
      var ok = engine.validate("/data/import.db");
      py.FS.unlink("/data/import.db");
      if (ok !== "ok") throw new Error(ok);
      py.FS.writeFile(DBFILE, u8);
      engine.reload();
      clearTimeout(timer);
      dirty = true;
      await save();
      window.dispatchEvent(new Event("silvia:data-changed"));
    },
    syncState: function () { return { saving: st.saving, error: st.error, lastSaved: st.lastSaved }; },
  };

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start); else start();
})();
