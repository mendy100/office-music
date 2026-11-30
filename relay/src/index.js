// Relay for the office speaker.
//
// The Google speaker is refused when it fetches some audio directly (oitzerhanigunim.org, Google Drive),
// while the same files play fine when this relay fetches them and passes them on.
//
//   /r/<file name>   ->  https://api.oitzerhanigunim.org/api/files/recordings/<file name>   (Oitzer HaNigunim recording)
//   /d/<file id>     ->  a Google Drive file shared as "Anyone with the link"                (audio file)
//   /df/<folder id>  ->  JSON list of a shared Google Drive folder: its songs and its sub-folders' songs
//
// Anything else is refused, so this can't be used as a general proxy.

const OITZER = "https://api.oitzerhanigunim.org/api/files/recordings/";
const DRIVE_FILE = id => `https://drive.usercontent.google.com/download?id=${id}&export=download&confirm=t`;
const DRIVE_FOLDER = id => `https://drive.google.com/embeddedfolderview?id=${id}`;
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36";
const DRIVE_ID = /^[A-Za-z0-9_-]{10,100}$/;
const AUDIO = /\.(mp3|m4a|aac|wav|ogg|opus|flac)$/i;

export default {
  async fetch(request) {
    const url = new URL(request.url);

    if (request.method === "OPTIONS") return new Response(null, { headers: cors() });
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

function json(obj, status = 200) {
  const h = cors();
  h.set("Content-Type", "application/json; charset=utf-8");
  h.set("Cache-Control", "public, max-age=120");
  return new Response(JSON.stringify(obj), { status, headers: h });
}

function cors() {
  return new Headers({
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "Range",
    "Access-Control-Expose-Headers": "Content-Length, Content-Range, Accept-Ranges",
  });
}
