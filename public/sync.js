/* Sincronizzazione automatica con il Worker Cloudflare (nessuna password, nessuna chiave).
   Espone window.claude.use("db") e window.claude.use("downloads") con la stessa interfaccia
   usata dall'app (doc / collection / onSnapshot / get / set), cosi' l'app non cambia.
   - Ogni modifica viene salvata subito in locale e inviata al server; gli altri dispositivi la ricevono in tempo reale.
   - Senza rete l'app continua a funzionare: le modifiche restano in coda e partono appena torna la connessione.
   - Se i WebSocket sono bloccati (reti aziendali) usa in automatico richieste HTTP normali. */
(function () {
  "use strict";
  var LS = "tb:cf:";
  var docs = {}, pending = {}, listeners = {};
  try { docs = JSON.parse(localStorage.getItem(LS + "docs") || "{}") || {}; } catch (e) {}
  try { pending = JSON.parse(localStorage.getItem(LS + "pending") || "{}") || {}; } catch (e) {}
  var ws = null, wsOpen = false, httpOk = false, loaded = false, backoff = 1000, lastMsg = 0, rid = 0, rids = {}, timer = null;
  var resolveReady, ready = new Promise(function (r) { resolveReady = r; });

  function clone(x) { return x === undefined ? undefined : JSON.parse(JSON.stringify(x)); }
  function persist() { try { localStorage.setItem(LS + "docs", JSON.stringify(docs)); } catch (e) {} }
  function state() {
    var d = { online: wsOpen || httpOk, pending: Object.keys(pending).length };
    window.__sync = d;
    window.dispatchEvent(new CustomEvent("sync-state", { detail: d }));
  }
  function persistPending() { try { localStorage.setItem(LS + "pending", JSON.stringify(pending)); } catch (e) {} state(); }

  function snap(id) {
    var ex = Object.prototype.hasOwnProperty.call(docs, id);
    return { id: id, exists: ex, data: function () { return ex ? clone(docs[id]) : undefined; },
             metadata: { fromCache: !loaded, hasPendingWrites: !!pending[id] } };
  }
  function notify(id) {
    (listeners[id] || []).slice().forEach(function (cb) { try { cb(snap(id)); } catch (e) { console.error(e); } });
  }
  function apply(id, data) {
    if (pending[id]) return; // c'e' una nostra modifica non ancora confermata: vale quella
    if (JSON.stringify(docs[id]) === JSON.stringify(data)) return;
    docs[id] = data; persist(); notify(id);
  }
  function applyAll(remote) {
    Object.keys(remote).forEach(function (id) { apply(id, remote[id]); });
    loaded = true; resolveReady(); state();
  }

  function putHttp(id) {
    var data = pending[id]; if (!data) return Promise.resolve();
    var s = JSON.stringify(data);
    return fetch("/api/doc/" + id, { method: "PUT", headers: { "Content-Type": "application/json" }, body: s })
      .then(function (r) {
        if (!r.ok) throw new Error("http " + r.status);
        httpOk = true;
        if (JSON.stringify(pending[id]) === s) { delete pending[id]; persistPending(); } else state();
      })
      .catch(function () { httpOk = false; state(); });
  }
  function sendSet(id) {
    var data = pending[id]; if (!data) return;
    if (wsOpen && ws) {
      var r = ++rid; rids[r] = { id: id, s: JSON.stringify(data) };
      try { ws.send(JSON.stringify({ op: "set", id: id, data: data, rid: r })); } catch (e) { putHttp(id); }
    } else putHttp(id);
  }

  function retry() { clearTimeout(timer); timer = setTimeout(connect, backoff); backoff = Math.min(backoff * 2, 15000); }
  function connect() {
    if (ws) return;
    var mine;
    try { mine = ws = new WebSocket((location.protocol === "https:" ? "wss://" : "ws://") + location.host + "/api/ws"); }
    catch (e) { ws = null; return retry(); }
    mine.onopen = function () {
      if (mine !== ws) return;
      wsOpen = true; backoff = 1000; lastMsg = Date.now();
      Object.keys(pending).forEach(sendSet);          // prima le modifiche in coda...
      mine.send(JSON.stringify({ op: "hello" }));      // ...poi lo stato aggiornato di tutti i mesi
      state();
    };
    mine.onmessage = function (ev) {
      if (mine !== ws) return;
      lastMsg = Date.now();
      if (ev.data === "pong") return;
      var m; try { m = JSON.parse(ev.data); } catch (e) { return; }
      if (m.op === "all") applyAll(m.docs || {});
      else if (m.op === "doc") apply(m.id, m.data);
      else if (m.op === "ack") {
        var x = rids[m.rid]; delete rids[m.rid];
        if (x && JSON.stringify(pending[x.id]) === x.s) { delete pending[x.id]; persistPending(); } else state();
      }
    };
    var closed = function () {
      if (mine !== ws) return;
      ws = null; wsOpen = false; rids = {}; state(); retry();
    };
    mine.onclose = closed; mine.onerror = closed;
  }
  function riconnetti() { if (!ws) { clearTimeout(timer); backoff = 1000; connect(); } }

  function leggiHttp() {
    return fetch("/api/all", { cache: "no-store" }).then(function (r) { if (!r.ok) throw 0; return r.json(); })
      .then(function (d) { httpOk = true; applyAll(d); })
      .catch(function () { httpOk = false; state(); });
  }

  // controllo periodico: ping, connessione caduta in silenzio, rete di riserva via HTTP
  setInterval(function () {
    if (wsOpen && ws) {
      if (Date.now() - lastMsg > 60000) { try { ws.close(); } catch (e) {} }
      else { try { ws.send("ping"); } catch (e) {} }
    }
  }, 25000);
  setInterval(function () {
    if (!wsOpen) { Object.keys(pending).forEach(putHttp); leggiHttp(); }
  }, 20000);
  window.addEventListener("online", riconnetti);
  document.addEventListener("visibilitychange", function () { if (document.visibilityState === "visible") riconnetti(); });
  setTimeout(function () { if (!loaded) leggiHttp().then(function () { resolveReady(); }); }, 2500);   // WebSocket lento o bloccato
  setTimeout(function () { resolveReady(); }, 4000);                                                   // offline: parte dai dati salvati sul dispositivo
  connect(); state();

  var db = {
    doc: function (path) {
      var id = String(path).split("/")[1];
      return {
        id: id, path: path,
        get: function () { return ready.then(function () { return snap(id); }); },
        set: function (v) {
          docs[id] = clone(v); persist();
          pending[id] = clone(v); persistPending();
          sendSet(id);
          return Promise.resolve();
        },
        onSnapshot: function (cb) {
          (listeners[id] = listeners[id] || []).push(cb);
          ready.then(function () { if ((listeners[id] || []).indexOf(cb) >= 0) cb(snap(id)); });
          return function () { listeners[id] = (listeners[id] || []).filter(function (f) { return f !== cb; }); };
        }
      };
    },
    collection: function () {
      return { get: function () { return ready.then(function () {
        return { docs: Object.keys(docs).sort().map(snap) };
      }); } };
    }
  };
  var downloads = {
    save: function (o) {
      return new Promise(function (res) {
        var a = document.createElement("a"), u = URL.createObjectURL(new Blob([o.data]));
        a.href = u; a.download = o.filename; document.body.appendChild(a); a.click();
        setTimeout(function () { URL.revokeObjectURL(u); a.remove(); }, 1500); res({});
      });
    }
  };
  window.claude = { use: function (n) { return Promise.resolve(n === "db" ? db : n === "downloads" ? downloads : null); } };
})();
