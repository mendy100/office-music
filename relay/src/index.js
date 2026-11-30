// Relay for the office speaker.
//
// The Google speaker is refused when it fetches some audio directly (oitzerhanigunim.org, Google Drive),
// while the same files play fine when this relay fetches them and passes them on.
//
//   /r/<file name>   ->  https://api.oitzerhanigunim.org/api/files/recordings/<file name>   (Oitzer HaNigunim recording)
//   /d/<file id>     ->  a Google Drive file shared as "Anyone with the link"                (audio file)
//   /df/<folder id>  ->  JSON list of a shared Google Drive folder: its songs and its sub-folders' songs
//
// Zing:   /zing/search and /zing/p/<trackId>  (see the Zing section below).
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

    if (request.method === "OPTIONS") return new Response(null, { headers: cors() });
    if (request.method !== "GET" && request.method !== "HEAD") return new Response("method not allowed", { status: 405 });
    if (url.pathname === "/" || url.pathname === "/health") return new Response("ok", { headers: cors() });

    if (url.pathname === "/zing/search") return zingSearch(request, url, env);
    if (url.pathname.startsWith("/zing/p/")) return zingPlay(request, url, env);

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

function decode(s) {
  return s.replace(/&#(\d+);/g, (_, n) => String.fromCharCode(+n))
          .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCharCode(parseInt(n, 16)))
          .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
}

// ---- Zing (zingmusic.app) ----
// The person signs in to Zing on the page's Zing tab; the page keeps the login in that Chrome only and sends the relay
// a short-lived Zing sign-in token (header "Authorization: Bearer ..." for search, "?t=..." in the speaker's audio link).
// Optional fallback: store a login as Cloudflare secrets (never in this repo), used when no token is sent:
//   npx wrangler secret put ZING_EMAIL      npx wrangler secret put ZING_PASSWORD
//   /zing/search?q=<words>   -> JSON list of tracks (only callable from the office page)
//   /zing/p/<trackId>.mp3    -> the audio (the speaker fetches this)
const ZING_FIREBASE_KEY = "AIzaSyByyRIbRvi6MLOjfWqdv73B88x2QsVkOZA";   // Zing's public web key (it's in their page source)
const ZING_API = "https://jewishmusic.fm:8443";
const ZING_HEADERS = {
  "content-type": "application/json",
  "x-app-platform": "web", "x-platform": "web",
  "x-app-version": "4.0.5", "x-app-bundleid": "fm.jewishmusic.web",
};
const PAGE_ORIGIN = "https://mendy100.github.io";

let zingToken = null, zingTokenExp = 0, zingSigningIn = null;   // kept while this worker stays warm

async function zingAuth(env, force = false) {
  if (!force && zingToken && Date.now() < zingTokenExp - 5 * 60 * 1000) return zingToken;
  if (!env.ZING_EMAIL || !env.ZING_PASSWORD) throw new Error("Zing login is not set up on the relay");
  zingSigningIn ||= (async () => {
    const r = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${ZING_FIREBASE_KEY}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: env.ZING_EMAIL, password: env.ZING_PASSWORD, returnSecureToken: true }),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !j.idToken) throw new Error("Zing sign-in failed: " + (j.error && j.error.message || r.status));
    zingToken = j.idToken;
    zingTokenExp = Date.now() + (+j.expiresIn || 3600) * 1000;
    return zingToken;
  })().finally(() => { zingSigningIn = null; });
  return zingSigningIn;
}

async function zingGql(env, query, variables, clientToken) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const token = clientToken || await zingAuth(env, attempt > 0);
    const r = await fetch(ZING_API + "/graphql", {
      method: "POST",
      headers: { ...ZING_HEADERS, authorization: "Bearer " + token },
      body: JSON.stringify({ query, variables }),
    });
    if ((r.status === 401 || r.status === 403) && attempt === 0 && !clientToken) continue;   // token went stale: sign in again once
    const j = await r.json();
    if (j.errors && !j.data) throw new Error(j.errors[0].message);
    return j.data;
  }
}

async function zingSearch(request, url, env) {
  // The page is the only intended caller. (A browser always sends Origin; this isn't a lock, just a deterrent.)
  const origin = request.headers.get("Origin");
  if (origin && origin !== PAGE_ORIGIN && !/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)) {
    return json({ error: "forbidden" }, 403);
  }
  const q = (url.searchParams.get("q") || "").trim().slice(0, 100);
  if (!q) return json({ tracks: [] });
  const auth = request.headers.get("Authorization") || "";
  const ct = auth.startsWith("Bearer ") ? auth.slice(7) : null;   // the person's own Zing sign-in token, from the page
  if (!ct && !(env.ZING_EMAIL && env.ZING_PASSWORD)) return json({ error: "sign in to Zing first" }, 401);
  try {
    const s = await zingGql(env,
      "query($input:SearchInput!){search(input:$input){hits{id}}}",
      { input: { term: q, tab: "TRACKS", size: 25 } }, ct);
    const ids = s.search.hits.map(h => +h.id).filter(Boolean);
    if (!ids.length) return json({ tracks: [] });
    const t = await zingGql(env,
      "query($ids:[Int!]){tracks(where:{id:{in:$ids}}){id enName heName duration album{premium images{cdnSmall}} artists{enName heName}}}",
      { ids }, ct);
    const byId = new Map(t.tracks.map(x => [x.id, x]));
    const tracks = ids.map(id => byId.get(id)).filter(Boolean).map(x => ({
      id: x.id,
      name: x.enName || x.heName || "",
      heName: x.heName || "",
      artist: (x.artists || []).map(a => a.enName || a.heName).filter(Boolean).join(", "),
      duration: Math.round(x.duration || 0),
      premium: !!(x.album && x.album.premium),
      image: x.album && x.album.images && x.album.images.cdnSmall || null,
    }));
    return json({ tracks });
  } catch (e) {
    return json({ error: String(e.message || e) }, 502);
  }
}

async function zingPlay(request, url, env) {
  const m = /^\/zing\/p\/(\d{1,9})(\.mp3)?$/.exec(url.pathname);
  if (!m) return new Response("bad track id", { status: 400 });
  const range = request.headers.get("Range");
  const ct = url.searchParams.get("t");     // sign-in token the page put in the link it gave the speaker
  if (!ct && !(env.ZING_EMAIL && env.ZING_PASSWORD)) return new Response("sign in to Zing first", { status: 401, headers: cors() });
  try {
    let upstream;
    for (let attempt = 0; attempt < (ct ? 1 : 2); attempt++) {
      const token = ct || await zingAuth(env, attempt > 0);
      const headers = new Headers({ "User-Agent": "Mozilla/5.0" });
      if (range) headers.set("Range", range);
      // audio-file answers with a redirect to a signed download link; fetch follows it for us
      upstream = await fetch(`${ZING_API}/api/audio-file?trackId=${m[1]}&appVersion=4.0.5&token=${encodeURIComponent(token)}`,
        { method: request.method, headers, redirect: "follow" });
      if (upstream.status !== 401 && upstream.status !== 403) break;
    }
    if (!upstream.ok && upstream.status !== 206) return new Response("zing said " + upstream.status, { status: upstream.status === 403 ? 403 : 502, headers: cors() });
    const out = cors();
    for (const h of ["Content-Type", "Content-Length", "Content-Range", "Accept-Ranges", "Last-Modified", "ETag"]) {
      const v = upstream.headers.get(h);
      if (v) out.set(h, v);
    }
    if (!out.has("Accept-Ranges")) out.set("Accept-Ranges", "bytes");
    out.set("Cache-Control", "no-store");
    return new Response(upstream.body, { status: upstream.status, headers: out });
  } catch (e) {
    return new Response(String(e.message || e), { status: 502, headers: cors() });
  }
}

function json(obj, status = 200) {
  const h = cors();
  h.set("Content-Type", "application/json; charset=utf-8");
  h.set("Cache-Control", "public, max-age=120");
  return new Response(JSON.stringify(obj), { status, headers: h });
}

function cors() {
  return new Headers({
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "Range, Authorization",
    "Access-Control-Expose-Headers": "Content-Length, Content-Range, Accept-Ranges",
  });
}
