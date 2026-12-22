// Relay for the office speaker.
//
// The Google speaker is refused when it fetches some audio directly (oitzerhanigunim.org, Google Drive),
// while the same files play fine when this relay fetches them and passes them on.
//
//   /r/<file name>   ->  https://api.oitzerhanigunim.org/api/files/recordings/<file name>   (Oitzer HaNigunim recording)
//   /d/<file id>     ->  a Google Drive file shared as "Anyone with the link"                (audio file)
//   /df/<folder id>  ->  JSON list of a shared Google Drive folder: its songs and its sub-folders' songs
//   /dtags?ids=...   ->  artist / title / album read from the MP3 files' tags
//   /dart/<file id>  ->  a song's embedded cover picture
//
// Zing:   the Zing tab's sign-in, browsing, search and audio (see the Zing section below).
// Anything else is refused, so this can't be used as a general proxy.

const OITZER = "https://api.oitzerhanigunim.org/api/files/recordings/";
const DRIVE_FILE = id => `https://drive.usercontent.google.com/download?id=${id}&export=download&confirm=t`;
const DRIVE_FOLDER = id => `https://drive.google.com/embeddedfolderview?id=${id}`;
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36";
const DRIVE_ID = /^[A-Za-z0-9_-]{10,100}$/;
const AUDIO = /\.(mp3|m4a|aac|wav|ogg|opus|flac)$/i;

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === "/now" || url.pathname === "/now/ws") return nowBoard(request, env);   // GET, POST and the live WebSocket
    if (request.method === "OPTIONS") return new Response(null, { headers: cors() });
    if (url.pathname.startsWith("/zing/")) return zingRoute(request, url, env);
    if (request.method !== "GET" && request.method !== "HEAD") return new Response("method not allowed", { status: 405 });
    if (url.pathname === "/" || url.pathname === "/health") return new Response("ok", { headers: cors() });


    if (url.pathname.startsWith("/r/")) {
      const file = url.pathname.slice(3);                // keeps the original %-encoding
      if (!file || file.includes("/") || file.includes("..")) return new Response("bad file name", { status: 400 });
      return relayAudio(request, OITZER + file, 86400);
    }

    if (url.pathname.startsWith("/d/")) {
      const id = url.pathname.slice(3);
      if (!DRIVE_ID.test(id)) return new Response("bad file id", { status: 400 });
      return relayAudio(request, DRIVE_FILE(id), 3600);
    }

    if (url.pathname === "/dtags") return dtags(url);
    if (url.pathname.startsWith("/dart/")) {
      const id = url.pathname.slice(6);
      if (!DRIVE_ID.test(id)) return new Response("bad file id", { status: 400 });
      try { return await dart(id); } catch (e) { return new Response("could not read the file", { status: 502, headers: cors() }); }
    }

    if (url.pathname.startsWith("/dlyrics/")) {
      const id = url.pathname.slice(9);
      if (!DRIVE_ID.test(id)) return new Response("bad file id", { status: 400 });
      try { return lyricsJson(await dlyrics(id)); } catch (e) { return lyricsJson(null); }
    }
    if (url.pathname === "/lyrics") {
      try { return lyricsJson(await lrclib(url)); } catch (e) { return lyricsJson(null); }
    }

    if (url.pathname.startsWith("/df/")) {
      const id = url.pathname.slice(4);
      if (!DRIVE_ID.test(id)) return new Response("bad folder id", { status: 400 });
      try {
        return json(await driveTree(id));
      } catch (e) {
        return json({ error: "could not read folder (is it shared as 'Anyone with the link'?)" }, 502);
      }
    }

    return new Response("not found", { status: 404 });
  },
};

// Fetch an audio file and pass it on, keeping range requests working so the speaker can seek/buffer.
async function relayAudio(request, target, cacheTtl) {
  const headers = new Headers({ "User-Agent": UA, "Accept": "*/*" });
  const range = request.headers.get("Range");
  if (range) headers.set("Range", range);

  const upstream = await fetch(target, {
    method: request.method,
    headers,
    redirect: "follow",
    cf: { cacheEverything: true, cacheTtl },
  });

  const out = cors();
  for (const h of ["Content-Type", "Content-Length", "Content-Range", "Accept-Ranges", "Last-Modified", "ETag"]) {
    const v = upstream.headers.get(h);
    if (v) out.set(h, v);
  }
  const type = out.get("Content-Type") || "";
  if (!type.startsWith("audio/")) out.set("Content-Type", "audio/mpeg");   // Drive sometimes says octet-stream
  if (!out.has("Accept-Ranges")) out.set("Accept-Ranges", "bytes");
  out.set("Cache-Control", `public, max-age=${cacheTtl}`);
  return new Response(upstream.body, { status: upstream.status, headers: out });
}

// ---- Google Drive folder listing (public folders only) ----
async function listFolder(id) {
  const r = await fetch(DRIVE_FOLDER(id), { headers: { "User-Agent": UA }, cf: { cacheTtl: 120 } });
  if (!r.ok) throw new Error("folder " + r.status);
  const t = await r.text();
  const title = (/<title>([\s\S]*?)<\/title>/.exec(t) || [])[1];
  const items = [];
  for (const block of t.split('<div class="flip-entry" ').slice(1)) {
    const eid = /id="entry-([A-Za-z0-9_-]+)"/.exec(block);
    const href = /<a href="([^"]+)"/.exec(block);
    const name = /flip-entry-title">([\s\S]*?)<\/div>/.exec(block);
    if (eid && name) items.push({ id: eid[1], name: decode(name[1]).trim(), folder: !!href && href[1].includes("/folders/") });
  }
  return { name: title ? decode(title).trim() : "", items };
}

async function driveTree(id) {
  const root = await listFolder(id);
  const songs = f => f.items.filter(x => !x.folder && AUDIO.test(x.name)).map(x => ({ id: x.id, name: x.name }));
  const subs = root.items.filter(x => x.folder).slice(0, 50);
  const albums = await Promise.all(subs.map(async s => {
    try { const f = await listFolder(s.id); return { id: s.id, name: s.name, songs: songs(f) }; }
    catch (e) { return { id: s.id, name: s.name, songs: [] }; }
  }));
  return { id, name: root.name, songs: songs(root), albums };
}

// ---- MP3 tags (ID3) of Drive files: artist / title / album, and the cover picture ----
//   /dtags?ids=<id>,<id>,...  -> JSON { <id>: { title, artist, album, albumArtist, art } }   (up to 20 ids per call)
//   /dart/<id>                -> the song's embedded cover picture (404 if it has none)
// Only the first part of each file is read (the tags sit at the start), not the whole song.
const TAG_BYTES = 131072;          // 128 KB covers the text tags of almost every MP3
const ART_MAX = 4 * 1024 * 1024;   // never read more than 4 MB looking for a cover

async function driveHead(id, bytes) {
  const r = await fetch(DRIVE_FILE(id), { headers: { "User-Agent": UA, Range: `bytes=0-${bytes - 1}` }, redirect: "follow" });
  if (!r.ok && r.status !== 206) throw new Error("drive " + r.status);
  return new Uint8Array(await r.arrayBuffer());
}

const u32 = (b, o) => ((b[o] << 24) >>> 0) + (b[o + 1] << 16) + (b[o + 2] << 8) + b[o + 3];
const syncsafe = (b, o) => ((b[o] & 0x7f) << 21) | ((b[o + 1] & 0x7f) << 14) | ((b[o + 2] & 0x7f) << 7) | (b[o + 3] & 0x7f);
const ascii = (b, o, n) => String.fromCharCode(...b.subarray(o, o + n));

function id3(buf) {
  if (buf.length < 10 || buf[0] !== 0x49 || buf[1] !== 0x44 || buf[2] !== 0x33) return null;   // "ID3"
  const ver = buf[3], flags = buf[5], size = syncsafe(buf, 6);
  let o = 10;
  const end = Math.min(buf.length, 10 + size);
  if (flags & 0x40 && ver >= 3) o += ver === 4 ? syncsafe(buf, 10) : u32(buf, 10) + 4;     // skip extended header
  const frames = [];
  const hdr = ver === 2 ? 6 : 10;
  while (o + hdr <= end) {
    const fid = ascii(buf, o, ver === 2 ? 3 : 4);
    if (!/^[A-Z0-9]{3,4}$/.test(fid)) break;                                                  // padding reached
    const fsize = ver === 2 ? (buf[o + 3] << 16) | (buf[o + 4] << 8) | buf[o + 5]
                : ver === 4 ? syncsafe(buf, o + 4) : u32(buf, o + 4);
    if (fsize <= 0) break;
    frames.push({ id: fid, start: o + hdr, size: fsize, complete: o + hdr + fsize <= buf.length });
    o += hdr + fsize;
  }
  return { ver, size, frames };
}

// Text in old MP3s is often Hebrew saved as Windows-1255 but labelled "Latin-1".
function decode1255(b) {
  let s = "";
  for (const c of b) {
    if (c >= 0xe0 && c <= 0xfa) s += String.fromCharCode(0x05d0 + c - 0xe0);
    else if (c >= 0xc0 && c <= 0xd2) s += String.fromCharCode(0x05b0 + c - 0xc0);
    else s += String.fromCharCode(c);
  }
  return s;
}
function idText(b) {
  if (!b.length) return "";
  const enc = b[0], d = b.subarray(1);
  let s;
  if (enc === 1) {
    if (d[0] === 0xfe && d[1] === 0xff) s = new TextDecoder("utf-16be").decode(d.subarray(2));
    else if (d[0] === 0xff && d[1] === 0xfe) s = new TextDecoder("utf-16le").decode(d.subarray(2));
    else s = new TextDecoder("utf-16le").decode(d);
  } else if (enc === 2) s = new TextDecoder("utf-16be").decode(d);
  else if (enc === 3) s = new TextDecoder("utf-8").decode(d);
  else s = decode1255(d);
  return s.split("\u0000").filter(Boolean)[0]?.trim() || "";
}

function readTags(buf) {
  const t = id3(buf);
  if (!t) return { title: "", artist: "", album: "", albumArtist: "", art: false };
  const get = (...ids) => {
    const f = t.frames.find(x => ids.includes(x.id) && x.complete);
    return f ? idText(buf.subarray(f.start, f.start + f.size)) : "";
  };
  return {
    title: get("TIT2", "TT2"),
    artist: get("TPE1", "TP1"),
    album: get("TALB", "TAL"),
    albumArtist: get("TPE2", "TP2"),
    art: t.frames.some(x => x.id === "APIC" || x.id === "PIC"),
  };
}

// APIC: enc, mime\0, type, description\0 (in enc), data      PIC (v2.2): enc, 3-char format, type, description\0, data
function extractArt(buf, t) {
  const f = t.frames.find(x => (x.id === "APIC" || x.id === "PIC") && x.complete);
  if (!f) return null;
  const b = buf.subarray(f.start, f.start + f.size);
  const enc = b[0];
  let o = 1, mime;
  if (f.id === "PIC") { mime = ascii(b, 1, 3).toLowerCase() === "png" ? "image/png" : "image/jpeg"; o = 4; }
  else { const z = b.indexOf(0, 1); mime = ascii(b, 1, z - 1) || "image/jpeg"; o = z + 1; if (!mime.includes("/")) mime = "image/" + mime.toLowerCase(); }
  o += 1;                                                         // picture type
  if (enc === 1 || enc === 2) { while (o + 1 < b.length && !(b[o] === 0 && b[o + 1] === 0)) o += 2; o += 2; }
  else { while (o < b.length && b[o] !== 0) o++; o += 1; }
  return { mime, data: b.subarray(o) };
}

async function dtags(url) {
  const ids = (url.searchParams.get("ids") || "").split(",").map(s => s.trim()).filter(id => DRIVE_ID.test(id)).slice(0, 20);
  const out = {};
  await Promise.all(ids.map(async id => {
    try { out[id] = readTags(await driveHead(id, TAG_BYTES)); }
    catch (e) { out[id] = null; }
  }));
  const h = cors();
  h.set("Content-Type", "application/json; charset=utf-8");
  h.set("Cache-Control", "public, max-age=86400");
  return new Response(JSON.stringify(out), { headers: h });
}

async function dart(id) {
  let buf = await driveHead(id, TAG_BYTES);
  let t = id3(buf);
  if (!t) return new Response("no tags", { status: 404, headers: cors() });
  let art = extractArt(buf, t);
  if (!art && t.frames.some(x => x.id === "APIC" || x.id === "PIC") && t.size + 10 > buf.length) {
    buf = await driveHead(id, Math.min(t.size + 10, ART_MAX));    // the picture is further in: read up to the end of the tags
    t = id3(buf);
    art = t && extractArt(buf, t);
  }
  if (!art || !art.data.length) return new Response("no picture", { status: 404, headers: cors() });
  const h = cors();
  h.set("Content-Type", art.mime);
  h.set("Cache-Control", "public, max-age=604800");
  return new Response(art.data, { headers: h });
}

// ---- Lyrics ----
//   /dlyrics/<id>                      -> lyrics saved inside a Drive MP3 (USLT, or timed SYLT)
//   /lyrics?title=&artist=&duration=   -> lrclib.net (free lyrics site; the office PCs can't reach it directly)
// Every lyrics answer has the same shape: { text, synced, rtl, source } (synced is LRC: "[mm:ss.xx] line"), or { none: true }.
const lrcTime = s => { const m = Math.floor(s / 60), r = s - m * 60; return `[${String(m).padStart(2, "0")}:${r.toFixed(2).padStart(5, "0")}]`; };
const hasHebrew = s => /[֐-׿]/.test(s || "");
function lyricsJson(x) {
  const h = cors(); h.set("Content-Type", "application/json; charset=utf-8");
  h.set("Cache-Control", x ? "public, max-age=86400" : "public, max-age=3600");
  return new Response(JSON.stringify(x || { none: true }), { headers: h });
}

// text after the encoding byte, a 3-letter language and a description (ending in a zero byte, or two for UTF-16)
function skipDesc(b, o, enc) {
  if (enc === 1 || enc === 2) { while (o + 1 < b.length && !(b[o] === 0 && b[o + 1] === 0)) o += 2; return o + 2; }
  while (o < b.length && b[o] !== 0) o++; return o + 1;
}
function decText(enc, d) {
  if (enc === 1) {
    if (d[0] === 0xfe && d[1] === 0xff) return new TextDecoder("utf-16be").decode(d.subarray(2));
    if (d[0] === 0xff && d[1] === 0xfe) return new TextDecoder("utf-16le").decode(d.subarray(2));
    return new TextDecoder("utf-16le").decode(d);
  }
  if (enc === 2) return new TextDecoder("utf-16be").decode(d);
  if (enc === 3) return new TextDecoder("utf-8").decode(d);
  return decode1255(d);
}

async function dlyrics(id) {
  let buf = await driveHead(id, TAG_BYTES);
  let t = id3(buf);
  if (!t) return null;
  const want = x => ["USLT", "ULT", "SYLT", "SLT"].includes(x.id);
  if (t.frames.some(x => want(x) && !x.complete) || (t.size + 10 > buf.length && !t.frames.some(want))) {
    buf = await driveHead(id, Math.min(t.size + 10, ART_MAX));   // lyrics may sit after a big cover picture
    t = id3(buf); if (!t) return null;
  }
  let text = "", synced = "";
  const sy = t.frames.find(x => (x.id === "SYLT" || x.id === "SLT") && x.complete);
  if (sy) {
    const b = buf.subarray(sy.start, sy.start + sy.size), enc = b[0], fmt = b[4];
    let o = skipDesc(b, 6, enc);
    const lines = [];
    while (o < b.length - 4) {
      const e = skipDesc(b, o, enc);
      const s = decText(enc, b.subarray(o, e - (enc === 1 || enc === 2 ? 2 : 1))).replace(/^\n/, "").trim();
      if (e + 4 > b.length) break;
      const ms = u32(b, e);
      if (fmt === 2 && s) lines.push(lrcTime(ms / 1000) + " " + s);
      o = e + 4;
    }
    synced = lines.join("\n");
  }
  const us = t.frames.find(x => (x.id === "USLT" || x.id === "ULT") && x.complete);
  if (us) {
    const b = buf.subarray(us.start, us.start + us.size), enc = b[0];
    const o = skipDesc(b, 4, enc);
    text = decText(enc, b.subarray(o)).replace(/\u0000/g, "").replace(/\r\n?/g, "\n").trim();
    if (!synced && /^\[\d+:\d+/m.test(text)) { synced = text; text = ""; }   // LRC saved as plain lyrics
  }
  if (text.split("\n").filter(Boolean).length < 3 && /https?:|t\.me\//.test(text)) text = "";   // an ad link, not lyrics
  if (!text && !synced) return null;
  if (!text) text = synced.replace(/^\[[^\]]*\]\s*/gm, "");
  return { text, synced, rtl: hasHebrew(text), source: "tags" };
}

async function lrclib(url) {
  const title = (url.searchParams.get("title") || "").trim().slice(0, 200);
  const artist = (url.searchParams.get("artist") || "").trim().slice(0, 200);
  const dur = Math.round(+url.searchParams.get("duration") || 0);
  if (!title) return null;
  const H = { "User-Agent": "OfficeMusic/1.0 (https://mendy100.github.io/office-music/)" };
  const shape = x => x && (x.syncedLyrics || x.plainLyrics) && !x.instrumental
    ? { text: x.plainLyrics || (x.syncedLyrics || "").replace(/^\[[^\]]*\]\s*/gm, ""), synced: x.syncedLyrics || "",
        rtl: hasHebrew(x.plainLyrics || x.syncedLyrics), source: "lrclib", found: `${x.artistName} - ${x.trackName}` } : null;
  if (artist) {
    const q = new URLSearchParams({ track_name: title, artist_name: artist }); if (dur) q.set("duration", dur);
    const r = await fetch("https://lrclib.net/api/get?" + q, { headers: H, cf: { cacheTtl: 86400 } });
    if (r.ok) { const x = shape(await r.json()); if (x) return x; }
  }
  const r = await fetch("https://lrclib.net/api/search?" + new URLSearchParams({ q: (artist + " " + title).trim() }), { headers: H, cf: { cacheTtl: 86400 } });
  if (!r.ok) return null;
  const list = (await r.json()).filter(x => !x.instrumental && (x.syncedLyrics || x.plainLyrics));
  const norm = s => (s || "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  const nt = norm(title);
  // only accept a result whose song name matches, and (when we know it) whose length is close
  const ok = list.filter(x => norm(x.trackName) === nt || norm(x.trackName).includes(nt) || nt.includes(norm(x.trackName)))
                 .filter(x => !dur || !x.duration || Math.abs(x.duration - dur) <= 4);
  ok.sort((a, b) => (!!b.syncedLyrics - !!a.syncedLyrics));
  return shape(ok[0]);
}

function decode(s) {
  return s.replace(/&#(\d+);/g, (_, n) => String.fromCharCode(+n))
          .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCharCode(parseInt(n, 16)))
          .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
}

// ---- Zing (zingmusic.app) ----
// ONE Zing login is shared by everyone who uses the page. Someone signs in on the Zing tab; the relay checks it with
// Zing (Google sign-in) and keeps only the *refresh token* + email in a Durable Object (binding "ZING_STORE"). The password is
// never stored. Anyone can then browse and play; "sign out" on the page removes it, and signing in again replaces it.
//
//   GET  /zing/status               -> { signedIn, email }
//   POST /zing/login   {email,password}
//   POST /zing/logout
//   GET  /zing/home                 -> every section of Zing's own home screen, live
//   GET  /zing/kids  /zing/podcasts  /zing/top?period=  /zing/list/<genres|playlists|artistplaylists|artists|torah>?skip=
//   GET  /zing/search?q=&tab=TRACKS|ALBUMS|ARTISTS|PLAYLISTS
//   GET  /zing/album/<id>  /zing/playlist/<id>  /zing/artist/<id>  /zing/genre/<id>
//   GET  /zing/p/<trackId>.mp3      -> the audio (the speaker fetches this)
//
// Only fixed queries run; this is not a general Zing proxy. The page-origin check below is a deterrent, not a lock:
// anyone who can reach the page can use (or sign out) the shared login. That is by design for the office.
const ZING_FIREBASE_KEY = "AIzaSyByyRIbRvi6MLOjfWqdv73B88x2QsVkOZA";   // Zing's public web key (it's in their page source)
const ZING_API = "https://jewishmusic.fm:8443";
const ZING_HEADERS = {
  "content-type": "application/json",
  "x-app-platform": "web", "x-platform": "web",
  "x-app-version": "4.0.5", "x-app-bundleid": "fm.jewishmusic.web",
};
const PAGE_ORIGIN = "https://mendy100.github.io";

let zTok = null, zTokExp = 0, zTokFor = null;   // cached sign-in token (while this worker stays warm), and which login it is for

const authError = msg => Object.assign(new Error(msg), { status: 401 });

// The shared login lives in one small Durable Object (Cloudflare's built-in storage), binding "ZING_STORE".
export class ZingStore {
  constructor(state) { this.state = state; }
  async fetch(request) {
    const { op, value } = await request.json();
    if (op === "put") await this.state.storage.put("login", value);
    else if (op === "delete") await this.state.storage.delete("login");
    const out = op === "get" ? (await this.state.storage.get("login")) ?? null : null;
    return new Response(JSON.stringify({ value: out }));
  }
}

async function zingStore(env, op, value) {
  if (!env.ZING_STORE) throw Object.assign(new Error("relay has no ZING_STORE storage set up"), { status: 500 });
  const stub = env.ZING_STORE.get(env.ZING_STORE.idFromName("office"));
  const r = await stub.fetch("https://store/", { method: "POST", body: JSON.stringify({ op, value }) });
  return (await r.json()).value;
}

let zRec = null, zRecAt = 0;   // the login record, remembered for 30 s so audio requests don't each hit storage
async function zingRecord(env) {
  if (zRecAt && Date.now() - zRecAt < 30000) return zRec;
  const v = await zingStore(env, "get");
  zRec = v ? JSON.parse(v) : null; zRecAt = Date.now();
  return zRec;
}
async function zingSaveRecord(env, rec) {
  if (rec) await zingStore(env, "put", JSON.stringify(rec)); else await zingStore(env, "delete");
  zRec = rec; zRecAt = Date.now();
}

async function zingAuth(env, force = false) {
  const rec = await zingRecord(env);
  if (!rec || !rec.refresh) throw authError("not signed in to Zing");
  if (!force && zTok && zTokFor === rec.refresh && Date.now() < zTokExp - 5 * 60 * 1000) return zTok;
  const r = await fetch(`https://securetoken.googleapis.com/v1/token?key=${ZING_FIREBASE_KEY}`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: "grant_type=refresh_token&refresh_token=" + encodeURIComponent(rec.refresh),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.id_token) throw authError("the Zing login expired, sign in again");
  zTok = j.id_token; zTokExp = Date.now() + (+j.expires_in || 3600) * 1000; zTokFor = rec.refresh;
  if (j.refresh_token && j.refresh_token !== rec.refresh) {
    await zingSaveRecord(env, { email: rec.email, refresh: j.refresh_token });
    zTokFor = j.refresh_token;
  }
  return zTok;
}

async function zingGql(env, query, variables) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const token = await zingAuth(env, attempt > 0);
    const r = await fetch(ZING_API + "/graphql", {
      method: "POST",
      headers: { ...ZING_HEADERS, authorization: "Bearer " + token },
      body: JSON.stringify({ query, variables }),
    });
    if ((r.status === 401 || r.status === 403) && attempt === 0) continue;   // token went stale: refresh once
    const j = await r.json();
    if (j.errors && !j.data) throw new Error(j.errors[0].message);
    return j.data;
  }
}

const loginError = m => /INVALID_LOGIN|INVALID_PASSWORD|EMAIL_NOT_FOUND|INVALID_EMAIL/.test(m) ? "wrong email or password"
                      : /TOO_MANY/.test(m) ? "too many tries, wait a bit" : "sign-in failed";

async function zingRoute(request, url, env) {
  const path = url.pathname;
  if (path.startsWith("/zing/p/")) return zingPlay(request, url, env);

  // The page is the only intended caller. (A browser always sends Origin; this isn't a lock, just a deterrent.)
  const origin = request.headers.get("Origin");
  if (origin && origin !== PAGE_ORIGIN && !/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)) {
    return zjson({ error: "forbidden" }, 403);
  }
  try {
    if (path === "/zing/status" && request.method === "GET") {
      const rec = await zingRecord(env);
      return zjson({ signedIn: !!rec, email: rec ? rec.email : null });
    }
    if (path === "/zing/login" && request.method === "POST") {
      const b = await request.json().catch(() => ({}));
      const email = String(b.email || "").trim(), password = String(b.password || "");
      if (!email || !password) return zjson({ error: "enter the email and password" }, 400);
      const r = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${ZING_FIREBASE_KEY}`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ email, password, returnSecureToken: true }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || !j.refreshToken) return zjson({ error: loginError(j.error && j.error.message || "") }, 401);
      await zingSaveRecord(env, { email, refresh: j.refreshToken });   // the password is NOT kept
      zTok = j.idToken; zTokExp = Date.now() + (+j.expiresIn || 3600) * 1000; zTokFor = j.refreshToken;
      return zjson({ signedIn: true, email });
    }
    if (path === "/zing/logout" && request.method === "POST") {
      await zingSaveRecord(env, null);
      zTok = null;
      return zjson({ signedIn: false, email: null });
    }
    if (request.method !== "GET") return zjson({ error: "method not allowed" }, 405);

    if (path === "/zing/home") return zjson(await zingHome(env));
    if (path === "/zing/kids") return zjson(await zingKids(env));
    if (path === "/zing/podcasts") return zjson(await zingPodcasts(env));
    if (path === "/zing/top") return zjson(await zingTop(env, url));
    const li = /^\/zing\/list\/(genres|playlists|artistplaylists|artists|torah)$/.exec(path);
    if (li) return zjson(await zingList(env, li[1], url));
    if (path === "/zing/search") return zjson(await zingSearch(env, url));
    const as = /^\/zing\/artist\/(\d{1,9})\/songs$/.exec(path);
    if (as) return zjson(await zingArtistSongs(env, +as[1]));
    const ly = /^\/zing\/lyrics\/(\d{1,9})$/.exec(path);
    if (ly) return zjson(await zingLyrics(env, +ly[1]));
    const m = /^\/zing\/(album|playlist|artist|genre)\/(\d{1,9})$/.exec(path);
    if (m) return zjson(await zingPage(env, m[1], +m[2], url));
    return zjson({ error: "not found" }, 404);
  } catch (e) {
    return zjson({ error: String(e.message || e) }, e.status || 502);
  }
}

// ---- shapes the page uses ----
const nameOf = x => ((x && (x.enName || x.heName)) || "").trim();
const peopleOf = list => (list || []).map(nameOf).filter(Boolean).join(", ");
const ALBUM = "id enName heName premium albumType artists{enName heName} images{cdnMedium}";
const albumCard = a => ({ id: a.id, name: nameOf(a), sub: peopleOf(a.artists), image: a.images && a.images.cdnMedium || null,
                          premium: !!a.premium, type: a.albumType || "" });
const playlistCard = p => ({ id: p.id, name: nameOf(p), sub: p.playlistTracksCount ? `${p.playlistTracksCount} songs` : "",
                             image: p.cdnImage || null, premium: !!p.premium });
const artistCard = a => ({ id: a.id, name: nameOf(a), sub: "", image: a.images && a.images.cdnMedium || null });
const PLAYLIST = "id enName heName cdnImage playlistTracksCount premium";
const ARTIST = "id enName heName images{cdnMedium}";
const trackItem = (t, album) => {
  const al = t.album || album || {};
  return { id: t.id, name: nameOf(t), artist: peopleOf(t.artists) || peopleOf(al.artists), duration: Math.round(t.duration || 0),
           premium: !!al.premium, image: al.images && (al.images.cdnMedium || al.images.cdnSmall) || null };
};
const TRACK = "id enName heName duration album{id premium images{cdnMedium} artists{enName heName}} artists{enName heName}";

// The home screen has the same sections, in the same order, as zingmusic.app. Each section is asked for separately,
// so if Zing changes one of them the rest still show. Kept for a minute so many open pages don't hammer Zing.
const zMemo = new Map();
async function zCached(key, seconds, make) {
  const hit = zMemo.get(key);
  if (hit && hit.until > Date.now()) return hit.value;
  const value = await make();
  if (zMemo.size > 200) zMemo.clear();
  zMemo.set(key, { value, until: Date.now() + seconds * 1000 });
  return value;
}
async function zParts(parts) {
  const names = Object.keys(parts);
  const got = await Promise.allSettled(names.map(n => parts[n]()));
  const bad = got.filter(g => g.status === "rejected");
  if (bad.length === names.length) throw bad[0].reason;
  const out = {}; const failed = {};
  got.forEach((g, i) => { if (g.status === "fulfilled") out[names[i]] = g.value; else { out[names[i]] = []; failed[names[i]] = String(g.reason && g.reason.message || g.reason); } });
  if (Object.keys(failed).length) out.failed = failed;
  return out;
}

const NEWEST = "orderBy:[{releasedAt:desc},{id:desc}]";
const zAlbums = async (env, genre, take = 18, skip = 0) =>
  (await zingGql(env, `query($g:Int!,$n:Int!,$s:Int!){x:albums(take:$n,skip:$s,where:{genres:{some:{id:{equals:$g}}}},${NEWEST}){${ALBUM}}}`,
    { g: genre, n: take, s: skip })).x.map(albumCard);

// a "single" is an album with one song: the card plays that song
const zSingles = async (env, take = 18) =>
  (await zingGql(env, `query($n:Int!){x:albums(take:$n,where:{genres:{some:{id:{equals:36}}}},${NEWEST}){${ALBUM}
    tracks(take:1,orderBy:{trackNumber:asc}){id enName heName duration artists{enName heName}}}}`, { n: take })).x
    .map(a => ({ ...albumCard(a), track: a.tracks && a.tracks[0] ? trackItem(a.tracks[0], a) : null }));

const zBanners = async (env, page) =>
  (await zingGql(env, `query($w:BannerWhereInput){x:banners(take:8,where:$w,orderBy:[{index:{sort:asc}}]){id enName heName url
    enImagesRel{cdnLarge cdnMedium} heImagesRel{cdnLarge cdnMedium}}}`, { w: { showOnPages: { has: page } } })).x
    .map(b => {
      const i = b.enImagesRel || b.heImagesRel || {};
      const m = /(album|artist|playlist|genre|track|podcast)s?\/(\d{1,9})/.exec(b.url || "");
      return { id: b.id, name: nameOf(b), image: i.cdnLarge || i.cdnMedium || null, url: b.url || null,
               to: m ? { type: m[1] === "podcast" ? "album" : m[1], id: +m[2] } : null };
    }).filter(b => b.image);

const zTop = async (env, input) => {
  const d = await zingGql(env, `query($i:MostPlayedInput!){x:getMostPlayed(input:$i){tracksWithEntities{track{${TRACK}}}}}`, { i: { type: "TRACKS", ...input } });
  return (d.x && d.x.tracksWithEntities || []).map(x => x.track).filter(t => t && t.album).map(t => trackItem(t));
};

const zPlaylists = async (env, genre, take = 12, skip = 0) =>
  (await zingGql(env, `query($g:Int!,$n:Int!,$s:Int!){x:playlists(take:$n,skip:$s,where:{private:{equals:false},featured:{equals:true},
    playlistTracks:{some:{}},playlistGenres:{some:{id:{equals:$g}}}},orderBy:{index:{sort:asc}}){${PLAYLIST} playlistTracks(take:300){track{duration}}}}`,
    { g: genre, n: take, s: skip })).x.map(p => {
      const min = Math.round((p.playlistTracks || []).reduce((n, x) => n + (x.track && x.track.duration || 0), 0) / 60);
      const c = playlistCard(p);
      if (min) c.sub += ` · ${min >= 60 ? Math.floor(min / 60) + " hr " : ""}${min % 60 ? min % 60 + " min" : ""}`.trimEnd();
      return c;
    });

const zGenres = async (env, take) =>
  (await zingGql(env, `query($n:Int!){x:genres(take:$n,orderBy:{index:{sort:asc}}){id enName heName icon{gradient imageImages{cdnMedium}}}}`, { n: take })).x
    .map(g => ({ id: g.id, name: nameOf(g), image: g.icon && g.icon.imageImages && g.icon.imageImages.cdnMedium || null, gradient: g.icon && g.icon.gradient || null }));

// the first dozen genres (the ones on the home screen) also say how many albums they hold
const zGenresCounted = async env => {
  const list = await zGenres(env, 80);
  try {
    const n = await zingGql(env, `{${list.slice(0, 12).map(g => `g${g.id}:albumsCount(where:{genres:{some:{id:{equals:${g.id}}}}})`).join(" ")}}`);
    list.forEach(g => { if (n["g" + g.id]) g.count = n["g" + g.id]; });
  } catch (e) { /* the counts are only decoration */ }
  return list;
};

const zHomeArtists = async env =>
  ((await zingGql(env, `{x:homeArtists(input:{limit:20}){reason artist{${ARTIST}}}}`)).x || []).filter(x => x.artist)
    .map(x => ({ ...artistCard(x.artist), sub: /TREND/i.test(x.reason || "") ? "Trending" : "" }));

const zArtists = async (env, where, order, take, skip = 0) =>
  (await zingGql(env, `query($w:ArtistWhereInput!,$n:Int!,$s:Int!){x:artists(take:$n,skip:$s,where:$w,orderBy:[${order}]){${ARTIST}}}`,
    { w: where, n: take, s: skip })).x.map(artistCard);
const inCategory = name => ({ categories: { some: { enName: { contains: name, mode: "insensitive" } } } });

const zRadio = async env =>
  (await zingGql(env, `{x:channels(take:24,skip:0){id enName heName images cdnImages url premium}}`)).x.map(c => {
    const pic = v => typeof v === "string" ? v : Array.isArray(v) ? pic(v[0]) : v && typeof v === "object" ? pic(v.cdnMedium || v.medium || v.cdnLarge || v.large || Object.values(v)[0]) : null;
    return { id: c.id, name: nameOf(c), image: pic(c.cdnImages) || pic(c.images), url: c.url || null, premium: !!c.premium };
  }).filter(c => c.url);

// like Zing's home screen: 4 kids' stories, 4 kids' songs and 2 lullaby albums, newest first, taking turns
const zKidsPicks = async env => {
  const lists = await Promise.all([[12, 4], [53, 4], [65, 2]].map(([g, n]) => zAlbums(env, g, n)));
  const out = new Map();
  for (let i = 0; i < 4; i++) for (const l of lists) if (l[i] && !out.has(l[i].id)) out.set(l[i].id, l[i]);
  return [...out.values()];
};

const zingHome = env => zCached("home", 60, () => zParts({
  banners: () => zBanners(env, "home"),
  newAlbums: () => zAlbums(env, 34),
  singles: () => zSingles(env),
  top: () => zTop(env, { period: "WEEK", limit: 20 }),
  kids: () => zKidsPicks(env),
  playlists: () => zPlaylists(env, 7),
  artistPlaylists: () => zPlaylists(env, 6),
  genres: () => zGenresCounted(env),
  artists: () => zHomeArtists(env),
  torah: () => zArtists(env, inCategory("torah shiurim"), "{enName:asc}", 16),
  radio: () => zRadio(env),
}));

const zingKids = env => zCached("kids", 60, () => zParts({
  banners: () => zBanners(env, "kids"),
  songs: () => zTop(env, { period: "WEEK", limit: 20, section: "KIDS_SONGS" }),
  stories: () => zTop(env, { period: "WEEK", limit: 20, section: "KIDS_STORIES" }),
  albums: () => zAlbums(env, 45, 36),
  artists: () => zArtists(env, inCategory("kids"), "{totalPlays:desc}", 20),
}));

const zingPodcasts = env => zCached("podcasts", 60, () => zParts({
  banners: () => zBanners(env, "podcasts"),
  shows: async () => {
    const d = await zingGql(env, `query($i:MostPlayedInput!){x:getMostPlayed(input:$i){albumsWithEntities{album{${ALBUM}}}}}`,
      { i: { type: "ALBUMS", period: "MONTH", section: "PODCASTS", limit: 40 } });
    return (d.x && d.x.albumsWithEntities || []).map(x => x.album).filter(Boolean).map(albumCard);
  },
  english: () => zAlbums(env, 48, 24),
  hebrew: () => zAlbums(env, 49, 24),
  yiddish: () => zAlbums(env, 50, 24),
}));

// "Show more" lists, a page at a time
async function zingList(env, name, url) {
  const skip = Math.min(Math.max(parseInt(url.searchParams.get("skip"), 10) || 0, 0), 20000), size = 48;
  const make = {
    genres: () => skip ? [] : zGenres(env, 200),
    playlists: () => zPlaylists(env, 7, size, skip),
    artistplaylists: () => zPlaylists(env, 6, size, skip),
    artists: () => zArtists(env, {}, "{totalPlays:desc},{id:asc}", size, skip),
    torah: () => zArtists(env, inCategory("torah shiurim"), "{enName:asc},{id:asc}", size, skip),
  }[name];
  const items = await zCached(`list ${name} ${skip}`, 60, make);
  return { items, more: name !== "genres" && items.length === size };
}

async function zingTop(env, url) {
  const pick = (k, ok) => ok.includes(url.searchParams.get(k)) ? url.searchParams.get(k) : ok[0];
  const period = pick("period", ["WEEK", "DAY", "MONTH", "YEAR", "ALL_TIME", "TRENDING"]);
  const input = period === "TRENDING" ? { period: "WEEK", sort: "TRENDING", limit: 50 } : { period, limit: 50 };
  return { period, tracks: await zCached("top " + period, 60, () => zTop(env, input)) };
}

async function zingSearch(env, url) {
  const q = (url.searchParams.get("q") || "").trim().slice(0, 100);
  const tab = ["TRACKS", "ALBUMS", "ARTISTS", "PLAYLISTS"].includes(url.searchParams.get("tab")) ? url.searchParams.get("tab") : "TRACKS";
  if (!q) return { tab, items: [] };
  const s = await zingGql(env, "query($input:SearchInput!){search(input:$input){hits{id}}}", { input: { term: q, tab, size: 30 } });
  const ids = s.search.hits.map(h => +h.id).filter(Boolean);
  if (!ids.length) return { tab, items: [] };
  const where = "(where:{id:{in:$ids}})";
  let list, shape;
  if (tab === "TRACKS")         { list = (await zingGql(env, `query($ids:[Int!]){x:tracks${where}{${TRACK}}}`, { ids })).x;       shape = t => trackItem(t); }
  else if (tab === "ALBUMS")    { list = (await zingGql(env, `query($ids:[Int!]){x:albums${where}{${ALBUM}}}`, { ids })).x;       shape = albumCard; }
  else if (tab === "ARTISTS")   { list = (await zingGql(env, `query($ids:[Int!]){x:artists${where}{${ARTIST}}}`, { ids })).x;     shape = artistCard; }
  else                          { list = (await zingGql(env, `query($ids:[Int!]){x:playlists${where}{${PLAYLIST}}}`, { ids })).x; shape = playlistCard; }
  const byId = new Map(list.map(x => [x.id, x]));
  return { tab, items: ids.map(id => byId.get(id)).filter(Boolean).map(shape) };
}

// some lyrics are saved as web-page markup: keep just the words, one line per paragraph
const htmlText = s => !/<(p|br|span|div)\b/i.test(s) ? s.trim()
  : decode(s.replace(/<br\s*\/?>/gi, "\n").replace(/<\/(p|div)>/gi, "\n").replace(/<[^>]+>/g, "")).replace(/\n{3,}/g, "\n\n").trim();

// Every song by an artist (on their own albums and as a guest), newest first, for "Play all" on the artist page.
async function zingArtistSongs(env, id) {
  const has = `{some:{id:{equals:$id}}}`;
  const order = `orderBy:[{album:{releasedAt:desc}},{trackNumber:asc}]`;
  let d;
  try {
    d = await zingGql(env, `query($id:Int!){x:tracks(take:500,where:{OR:[{artists:${has}},{album:{is:{artists:${has}}}}]},${order}){${TRACK}}}`, { id });
  } catch (e) {
    d = await zingGql(env, `query($id:Int!){x:tracks(take:500,where:{artists:${has}},${order}){${TRACK}}}`, { id });
  }
  const seen = new Set();
  return { id, tracks: (d.x || []).filter(t => !seen.has(t.id) && seen.add(t.id)).map(t => trackItem(t)) };
}

// Zing keeps lyrics on each track (some typed in, some made by Zing automatically), often with timings.
async function zingLyrics(env, id) {
  const d = await zingGql(env, `query($id:Int!){track(where:{id:$id}){id enLyrics heLyrics syncedEnLyrics syncedHeLyrics
    generatedEnLyrics generatedHeLyrics generatedSyncedEnLyrics generatedSyncedHeLyrics}}`, { id });
  const t = d.track; if (!t) return { none: true };
  const pick = (...k) => { for (const x of k) if (t[x] && String(t[x]).trim()) return { key: x, v: t[x] }; return null; };
  const text = pick("heLyrics", "enLyrics", "generatedHeLyrics", "generatedEnLyrics");
  const synced = pick("syncedHeLyrics", "syncedEnLyrics", "generatedSyncedHeLyrics", "generatedSyncedEnLyrics");
  if (!text && !synced) return { none: true };
  return { text: text ? htmlText(text.v) : "", synced: synced ? synced.v : "", rtl: /He/.test((text || synced).key),
           generated: /generated/.test((text || synced).key), source: "zing" };
}

async function zingPage(env, kind, id, url) {
  if (kind === "album") {
    const d = await zingGql(env, `query($id:Int!){album(where:{id:$id}){id enName heName premium albumType releasedAt
      images{cdnLarge cdnMedium} artists{id enName heName}
      tracks(orderBy:{trackNumber:asc}){id enName heName duration artists{enName heName}}}}`, { id });
    const a = d.album; if (!a) throw Object.assign(new Error("not found"), { status: 404 });
    return { kind, id: a.id, name: nameOf(a), premium: !!a.premium, type: a.albumType || "",
             year: a.releasedAt ? a.releasedAt.slice(0, 4) : "",
             image: a.images && (a.images.cdnLarge || a.images.cdnMedium) || null,
             artists: (a.artists || []).map(x => ({ id: x.id, name: nameOf(x) })),
             tracks: a.tracks.map(t => trackItem(t, a)) };
  }
  if (kind === "playlist") {
    const d = await zingGql(env, `query($id:Int!){playlist(where:{id:$id}){${PLAYLIST}
      playlistTracks(take:300,orderBy:[{trackPosition:asc}]){track{${TRACK}}}}}`, { id });
    const p = d.playlist; if (!p) throw Object.assign(new Error("not found"), { status: 404 });
    return { kind, id: p.id, name: nameOf(p), premium: !!p.premium, image: p.cdnImage || null,
             tracks: p.playlistTracks.map(x => x.track).filter(Boolean).map(t => trackItem(t)) };
  }
  if (kind === "artist") {
    const d = await zingGql(env, `query($id:Int!){artist(where:{id:$id}){id enName heName images{cdnLarge cdnMedium}}
      albums(take:80,where:{artists:{some:{id:{equals:$id}}}},orderBy:{releasedAt:desc}){${ALBUM}}}`, { id });
    const a = d.artist; if (!a) throw Object.assign(new Error("not found"), { status: 404 });
    return { kind, id: a.id, name: nameOf(a), image: a.images && (a.images.cdnLarge || a.images.cdnMedium) || null,
             albums: d.albums.map(albumCard) };
  }
  const skip = Math.min(Math.max(parseInt(url && url.searchParams.get("skip"), 10) || 0, 0), 20000), size = 60;
  const d = await zingGql(env, `query($id:Int!,$s:Int!,$n:Int!){genre(where:{id:$id}){id enName heName icon{gradient imageImages{cdnMedium}}}
    albums(take:$n,skip:$s,where:{genres:{some:{id:{equals:$id}}}},${NEWEST}){${ALBUM}}}`, { id, s: skip, n: size });
  const g = d.genre; if (!g) throw Object.assign(new Error("not found"), { status: 404 });
  return { kind: "genre", id: g.id, name: nameOf(g), gradient: g.icon && g.icon.gradient || null,
           image: g.icon && g.icon.imageImages && g.icon.imageImages.cdnMedium || null,
           albums: d.albums.map(albumCard), more: d.albums.length === size };
}

async function zingPlay(request, url, env) {
  const m = /^\/zing\/p\/(\d{1,9})(\.mp3)?$/.exec(url.pathname);
  if (!m || (request.method !== "GET" && request.method !== "HEAD")) return new Response("bad request", { status: 400, headers: cors() });
  const range = request.headers.get("Range");
  try {
    let upstream;
    for (let attempt = 0; attempt < 2; attempt++) {
      const token = await zingAuth(env, attempt > 0);
      const headers = new Headers({ "User-Agent": "Mozilla/5.0" });
      if (range) headers.set("Range", range);
      // audio-file answers with a redirect to a signed download link; fetch follows it for us
      upstream = await fetch(`${ZING_API}/api/audio-file?trackId=${m[1]}&appVersion=4.0.5&token=${encodeURIComponent(token)}`,
        { method: request.method, headers, redirect: "follow" });
      if (upstream.status !== 401 && upstream.status !== 403) break;
    }
    if (!upstream.ok && upstream.status !== 206) {
      return new Response("zing said " + upstream.status, { status: upstream.status === 403 ? 403 : 502, headers: cors() });
    }
    const out = cors();
    for (const h of ["Content-Type", "Content-Length", "Content-Range", "Accept-Ranges", "Last-Modified", "ETag"]) {
      const v = upstream.headers.get(h);
      if (v) out.set(h, v);
    }
    if (!out.has("Accept-Ranges")) out.set("Accept-Ranges", "bytes");
    out.set("Cache-Control", "no-store");
    return new Response(upstream.body, { status: upstream.status, headers: out });
  } catch (e) {
    return new Response(String(e.message || e), { status: e.status || 502, headers: cors() });
  }
}


function json(obj, status = 200) {
  const h = cors();
  h.set("Content-Type", "application/json; charset=utf-8");
  h.set("Cache-Control", "public, max-age=120");
  return new Response(JSON.stringify(obj), { status, headers: h });
}

function zjson(obj, status = 200) {
  const h = cors(); h.set("Content-Type", "application/json; charset=utf-8"); h.set("Cache-Control", "no-store");
  return new Response(JSON.stringify(obj), { status, headers: h });
}

// ---- live "now playing" board ----
// Every office page keeps a WebSocket to /now/ws. A page that is connected to the speaker sends what's playing
// ({type:"set", now:{...}}) whenever it changes; the board saves it and pushes it to every open page at once,
// so all PCs show the current song even if they didn't start it.   GET /now returns the last state.
const NOW_ORIGINS = /^https:\/\/mendy100\.github\.io$|^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/;

async function nowBoard(request, env) {
  const origin = request.headers.get("Origin");
  if (origin && !NOW_ORIGINS.test(origin)) return new Response("forbidden", { status: 403, headers: cors() });
  if (!env.NOW_BOARD) return new Response("now board not set up", { status: 500, headers: cors() });
  const stub = env.NOW_BOARD.get(env.NOW_BOARD.idFromName("office"));
  const res = await stub.fetch(request);
  if (res.status === 101) return res;                      // WebSocket: pass straight through
  const h = cors(); h.set("Content-Type", "application/json; charset=utf-8"); h.set("Cache-Control", "no-store");
  return new Response(res.body, { status: res.status, headers: h });
}

const str = (v, n) => typeof v === "string" ? v.slice(0, n) : "";
const num = v => (typeof v === "number" && isFinite(v) && v >= 0 && v < 1e7) ? v : 0;
function cleanNow(d) {
  if (!d || typeof d !== "object") return null;
  const state = ["playing", "paused", "stopped"].includes(d.state) ? d.state : "stopped";
  const img = str(d.image, 600);
  return {
    state, url: str(d.url, 800), title: str(d.title, 200), artist: str(d.artist, 200), source: str(d.source, 30),
    by: str(d.by, 60), image: /^https:\/\//.test(img) ? img : "", position: num(d.position), duration: num(d.duration),
    live: !!d.live, at: Date.now(),
  };
}

export class NowBoard {
  constructor(state) { this.state = state; }

  async fetch(request) {
    if (request.headers.get("Upgrade") === "websocket") {
      const [client, server] = Object.values(new WebSocketPair());
      this.state.acceptWebSocket(server);                    // hibernation API: free while nobody talks
      server.send(JSON.stringify({ type: "now", now: (await this.state.storage.get("now")) || null }));
      return new Response(null, { status: 101, webSocket: client });
    }
    if (request.method === "POST") {
      const now = cleanNow(await request.json().catch(() => null));
      if (!now) return new Response(JSON.stringify({ error: "bad data" }), { status: 400 });
      await this.save(now);
      return new Response(JSON.stringify({ ok: true }));
    }
    return new Response(JSON.stringify({ now: (await this.state.storage.get("now")) || null }));
  }

  async webSocketMessage(ws, msg) {
    let d; try { d = JSON.parse(msg); } catch (e) { return; }
    if (d && d.type === "set") { const now = cleanNow(d.now); if (now) await this.save(now); }
    else if (d && d.type === "ping") ws.send(JSON.stringify({ type: "pong" }));
  }
  webSocketClose(ws) { try { ws.close(); } catch (e) {} }
  webSocketError(ws) { try { ws.close(); } catch (e) {} }

  async save(now) {
    await this.state.storage.put("now", now);
    const m = JSON.stringify({ type: "now", now });
    for (const ws of this.state.getWebSockets()) { try { ws.send(m); } catch (e) {} }
  }
}

function cors() {
  return new Headers({
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "Range, Content-Type",
    "Access-Control-Expose-Headers": "Content-Length, Content-Range, Accept-Ranges",
  });
}
