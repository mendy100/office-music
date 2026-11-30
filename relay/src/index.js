// Relay for the office speaker: fetches an Oitzer HaNigunim recording and passes it on.
// The Google speaker is refused when it connects to oitzerhanigunim.org directly,
// so the office page sends it here instead.
//
// Only relays recordings:  /r/<file name>  ->  https://api.oitzerhanigunim.org/api/files/recordings/<file name>
// Anything else is refused, so this can't be used as a general proxy.

const ORIGIN = "https://api.oitzerhanigunim.org/api/files/recordings/";

export default {
  async fetch(request) {
    const url = new URL(request.url);

    if (request.method === "OPTIONS") {
      return new Response(null, { headers: cors() });
    }
    if (request.method !== "GET" && request.method !== "HEAD") {
      return new Response("method not allowed", { status: 405 });
    }
    if (url.pathname === "/" || url.pathname === "/health") {
      return new Response("ok", { headers: cors() });
    }
    if (!url.pathname.startsWith("/r/")) {
      return new Response("not found", { status: 404 });
    }

    const file = url.pathname.slice(3);                  // keeps the original %-encoding
    if (!file || file.includes("/") || file.includes("..")) {
      return new Response("bad file name", { status: 400 });
    }

    const headers = new Headers({
      "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36",
      "Accept": "*/*",
    });
    const range = request.headers.get("Range");
    if (range) headers.set("Range", range);

    const upstream = await fetch(ORIGIN + file, {
      method: request.method,
      headers,
      cf: { cacheEverything: true, cacheTtl: 86400 },   // recordings don't change; keep a copy near the office
    });

    const out = cors();
    for (const h of ["Content-Type", "Content-Length", "Content-Range", "Accept-Ranges", "Last-Modified", "ETag"]) {
      const v = upstream.headers.get(h);
      if (v) out.set(h, v);
    }
    if (!out.has("Accept-Ranges")) out.set("Accept-Ranges", "bytes");
    out.set("Cache-Control", "public, max-age=86400");
    return new Response(upstream.body, { status: upstream.status, headers: out });
  },
};

function cors() {
  return new Headers({
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "Range",
    "Access-Control-Expose-Headers": "Content-Length, Content-Range, Accept-Ranges",
  });
}
