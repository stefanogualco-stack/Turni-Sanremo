// Turni anestesisti - Worker Cloudflare.
// Un unico Durable Object ("main") conserva i dati di tutti i mesi e li inoltra in tempo reale
// a tutti i dispositivi collegati tramite WebSocket. Nessuna password: chi apre l'indirizzo vede e modifica gli stessi dati.
import { DurableObject } from "cloudflare:workers";
import seed from "../seed.json";

const MESE = /^\d{4}-\d{2}$/;
const MAX_BYTES = 100000; // un mese pesa pochi KB; il limite di Cloudflare per valore e' 128 KiB

export class Turni extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    // risposta automatica ai ping senza svegliare l'oggetto (tiene viva la connessione a costo zero)
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
    // al primo avvio carica i dati iniziali (mesi gia' compilati)
    ctx.blockConcurrencyWhile(async () => {
      if (await ctx.storage.get("seeded")) return;
      for (const [id, d] of Object.entries(seed)) await ctx.storage.put("m:" + id, d);
      await ctx.storage.put("seeded", 1);
    });
  }

  async all() {
    const o = {};
    for (const [k, v] of await this.ctx.storage.list({ prefix: "m:" })) o[k.slice(2)] = v;
    return o;
  }

  broadcast(obj, except) {
    const s = JSON.stringify(obj);
    for (const w of this.ctx.getWebSockets()) {
      if (w !== except) { try { w.send(s); } catch (e) {} }
    }
  }

  async salva(id, data, except) {
    await this.ctx.storage.put("m:" + id, data);
    this.broadcast({ op: "doc", id, data }, except);
  }

  valido(id, data, size) {
    return MESE.test(id) && data && typeof data === "object" && !Array.isArray(data) && size <= MAX_BYTES;
  }

  async fetch(req) {
    const url = new URL(req.url);
    if (url.pathname === "/api/ws") {
      if (req.headers.get("Upgrade") !== "websocket") return new Response("Serve una connessione WebSocket", { status: 426 });
      const pair = new WebSocketPair();
      this.ctx.acceptWebSocket(pair[1]);
      return new Response(null, { status: 101, webSocket: pair[0] });
    }
    if (url.pathname === "/api/all" && req.method === "GET") {
      return Response.json(await this.all(), { headers: { "Cache-Control": "no-store" } });
    }
    const m = url.pathname.match(/^\/api\/doc\/(\d{4}-\d{2})$/);
    if (m && req.method === "PUT") {
      const txt = await req.text();
      let data; try { data = JSON.parse(txt); } catch (e) { return new Response("JSON non valido", { status: 400 }); }
      if (!this.valido(m[1], data, txt.length)) return new Response("Dati non validi", { status: 400 });
      await this.salva(m[1], data, null);
      return Response.json({ ok: true });
    }
    return new Response("Non trovato", { status: 404 });
  }

  async webSocketMessage(ws, msg) {
    if (typeof msg !== "string") return;
    let m; try { m = JSON.parse(msg); } catch (e) { return; }
    if (m.op === "hello") {
      ws.send(JSON.stringify({ op: "all", docs: await this.all() }));
    } else if (m.op === "set") {
      if (!this.valido(m.id, m.data, msg.length)) { ws.send(JSON.stringify({ op: "err", rid: m.rid })); return; }
      await this.salva(m.id, m.data, ws);
      ws.send(JSON.stringify({ op: "ack", rid: m.rid }));
    }
  }

  webSocketClose(ws, code) {
    try { ws.close(code && code !== 1005 && code !== 1006 ? code : 1000, "chiuso"); } catch (e) {}
  }
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (!url.pathname.startsWith("/api/")) return new Response("Non trovato", { status: 404 });
    // un solo archivio condiviso; il suggerimento di zona lo crea vicino all'Italia (Europa occidentale)
    const stub = env.TURNI.get(env.TURNI.idFromName("main"), { locationHint: "weur" });
    return stub.fetch(req);
  },
};
