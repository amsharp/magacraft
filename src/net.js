// Peer-to-peer multiplayer over WebRTC via PeerJS.
//
// Topology: star. The first player "hosts a rally" and gets a short room code
// (their peer id). Everyone else connects to the host. The host is the source
// of truth for the world seed + block edits and relays movement/edits/chat
// between all connected peers. No central game server — only PeerJS's free
// signaling broker is used to introduce peers.

const ROOM_PREFIX = "magacraft-";

// PeerJS options: free public STUN servers so WebRTC can punch through most NATs.
// (Strict/symmetric NATs may still need a TURN server — add one here if a friend
// can't connect: config.iceServers.push({ urls, username, credential }).)
const PEER_OPTS = {
  debug: 1,
  config: {
    iceServers: [
      { urls: "stun:stun.l.google.com:19302" },
      { urls: "stun:stun1.l.google.com:19302" },
      { urls: "stun:global.stun.twilio.com:3478" },
    ],
  },
};

function shortCode() {
  // 5-char human-friendly room code.
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let s = "";
  for (let i = 0; i < 5; i++) s += chars[Math.floor(Math.random() * chars.length)];
  return s;
}

export class Net {
  constructor() {
    this.peer = null;
    this.isHost = false;
    this.localId = null;
    this.code = null;
    this.hostConn = null;          // client -> host connection
    this.conns = new Map();        // host: peerId -> conn
    this.names = new Map();        // peerId -> display name
    this.editsMap = new Map();     // "x,y,z" -> id  (host authoritative edit log)
    this.members = new Map();      // peerId -> cabinet member index
    this.seed = 0;
    this.name = "Patriot";
    this.member = 0;               // local cabinet character index
    this.mode = "sandbox";         // "sandbox" | "zombies"

    // Callbacks wired up by main.js
    this.onReady = () => {};        // (code)
    this.onWorldInit = () => {};    // (seed, editsArray)  [client]
    this.onPeerJoin = () => {};     // (id, name)
    this.onPeerLeave = () => {};    // (id)
    this.onMove = () => {};         // (id, transform)
    this.onRemoteBlock = () => {};  // (x,y,z,id)
    this.onChat = () => {};         // (name, text)
    this.onError = () => {};        // (message)
    this.onGame = () => {};         // (fromId, data) — generic game-mode channel (zombies co-op)
  }

  editsArray() {
    const out = [];
    for (const [key, id] of this.editsMap) {
      const [x, y, z] = key.split(",").map(Number);
      out.push({ x, y, z, id });
    }
    return out;
  }

  recordEdit(x, y, z, id) {
    this.editsMap.set(`${x},${y},${z}`, id);
  }

  // ---- Hosting ----
  host(seed, name, member = 0, mode = "sandbox") {
    this.isHost = true;
    this.seed = seed >>> 0;
    this.name = name || "Patriot";
    this.member = member;
    this.mode = mode;
    this.code = shortCode();
    this.peer = new Peer(ROOM_PREFIX + this.code, PEER_OPTS);

    this.peer.on("open", (id) => {
      this.localId = id;
      this.names.set(id, this.name);
      this.members.set(id, this.member);
      this.onReady(this.code);
    });
    this.peer.on("error", (err) => this.onError(this._humanError(err)));
    this.peer.on("connection", (conn) => this._acceptClient(conn));
  }

  _acceptClient(conn) {
    conn.on("open", () => {
      this.conns.set(conn.peer, conn);
    });
    conn.on("data", (msg) => this._hostHandle(conn, msg));
    conn.on("close", () => this._dropClient(conn.peer));
    conn.on("error", () => this._dropClient(conn.peer));
  }

  _dropClient(peerId) {
    if (!this.conns.has(peerId)) return;
    this.conns.delete(peerId);
    this.names.delete(peerId);
    this._broadcast({ t: "despawn", id: peerId });
    this.onPeerLeave(peerId);
  }

  _hostHandle(conn, msg) {
    switch (msg.t) {
      case "join": {
        this.names.set(conn.peer, msg.name || "Patriot");
        this.members.set(conn.peer, msg.member || 0);
        // Tell the newcomer everything: seed, edits, mode, and who's already here.
        const players = [];
        for (const [id, nm] of this.names) {
          if (id === conn.peer) continue;
          players.push({ id, name: nm, member: this.members.get(id) || 0, transform: this._lastTransform?.[id] || null });
        }
        conn.send({
          t: "welcome",
          seed: this.seed,
          mode: this.mode,
          edits: this.editsArray(),
          you: conn.peer,
          host: this.localId,
          hostMember: this.member,
          players,
        });
        // Announce the newcomer to everyone else.
        this._broadcastExcept(conn.peer, { t: "spawn", id: conn.peer, name: msg.name, member: msg.member || 0 });
        this.onPeerJoin(conn.peer, msg.name || "Patriot", msg.member || 0);
        break;
      }
      case "move":
        this._stashTransform(conn.peer, msg);
        this.onMove(conn.peer, msg);
        this._relayExcept(conn.peer, { t: "move", id: conn.peer, ...msg });
        break;
      case "block":
        this.recordEdit(msg.x, msg.y, msg.z, msg.id);
        this.onRemoteBlock(msg.x, msg.y, msg.z, msg.id);
        this._relayExcept(conn.peer, { t: "block", ...msg });
        break;
      case "chat":
        this.onChat(this.names.get(conn.peer) || "Patriot", msg.text);
        this._relayExcept(conn.peer, { t: "chat", name: this.names.get(conn.peer), text: msg.text });
        break;
      case "game":
        // Client -> host input/request. Only the host processes; it broadcasts
        // authoritative state separately. Not relayed to other clients.
        this.onGame(conn.peer, msg.d);
        break;
    }
  }

  _stashTransform(id, m) {
    if (!this._lastTransform) this._lastTransform = {};
    this._lastTransform[id] = { x: m.x, y: m.y, z: m.z, yaw: m.yaw, pitch: m.pitch };
  }

  // ---- Joining ----
  join(code, name, member = 0) {
    this.isHost = false;
    this.name = name || "Patriot";
    this.member = member;
    this.code = code.trim().toUpperCase();
    this.peer = new Peer(PEER_OPTS);
    this.peer.on("open", (id) => {
      this.localId = id;
      const conn = this.peer.connect(ROOM_PREFIX + this.code, { reliable: true });
      this.hostConn = conn;
      conn.on("open", () => conn.send({ t: "join", name: this.name, member: this.member }));
      conn.on("data", (msg) => this._clientHandle(msg));
      conn.on("close", () => this.onError("Disconnected from host."));
      conn.on("error", () => this.onError("Could not reach that rally code."));
    });
    this.peer.on("error", (err) => this.onError(this._humanError(err)));
  }

  _clientHandle(msg) {
    switch (msg.t) {
      case "welcome":
        this.seed = msg.seed;
        this.mode = msg.mode || "sandbox";
        for (const { x, y, z, id } of msg.edits) this.recordEdit(x, y, z, id);
        this.onWorldInit(msg.seed, msg.edits, this.mode);
        // host avatar
        this.onPeerJoin(msg.host, "Host", msg.hostMember || 0);
        for (const p of msg.players) {
          this.onPeerJoin(p.id, p.name, p.member || 0);
          if (p.transform) this.onMove(p.id, p.transform);
        }
        break;
      case "spawn":
        this.onPeerJoin(msg.id, msg.name || "Patriot", msg.member || 0);
        break;
      case "despawn":
        this.onPeerLeave(msg.id);
        break;
      case "move":
        this.onMove(msg.id, msg);
        break;
      case "block":
        this.recordEdit(msg.x, msg.y, msg.z, msg.id);
        this.onRemoteBlock(msg.x, msg.y, msg.z, msg.id);
        break;
      case "chat":
        this.onChat(msg.name || "Patriot", msg.text);
        break;
      case "game":
        this.onGame(msg.from, msg.d);
        break;
    }
  }

  // ---- Outgoing helpers ----
  sendMove(t) {
    if (this.isHost) {
      this._stashTransform(this.localId, t);
      this._broadcast({ t: "move", id: this.localId, ...t });
    } else if (this.hostConn && this.hostConn.open) {
      this.hostConn.send({ t: "move", ...t });
    }
  }

  sendBlock(x, y, z, id) {
    this.recordEdit(x, y, z, id);
    if (this.isHost) {
      this._broadcast({ t: "block", x, y, z, id });
    } else if (this.hostConn && this.hostConn.open) {
      this.hostConn.send({ t: "block", x, y, z, id });
    }
  }

  sendChat(text) {
    if (this.isHost) {
      this.onChat(this.name, text);
      this._broadcast({ t: "chat", name: this.name, text });
    } else if (this.hostConn && this.hostConn.open) {
      this.hostConn.send({ t: "chat", text });
    }
  }

  _broadcast(obj) {
    for (const conn of this.conns.values()) if (conn.open) conn.send(obj);
  }
  _broadcastExcept(exceptId, obj) {
    for (const [id, conn] of this.conns) if (id !== exceptId && conn.open) conn.send(obj);
  }
  // host relays a peer's message to all other peers
  _relayExcept(exceptId, obj) {
    this._broadcastExcept(exceptId, obj);
  }

  _humanError(err) {
    const type = err && err.type ? err.type : "";
    if (type === "peer-unavailable") return "No rally found with that code.";
    if (type === "unavailable-id") return "That room code is taken — try again.";
    if (type === "network" || type === "server-error")
      return "Signaling server unreachable. Check your connection.";
    return "Network error: " + (err?.message || type || "unknown");
  }

  get playerCount() {
    return 1 + this.conns.size;
  }
}
