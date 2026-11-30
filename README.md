# Office Music (אפיס מוזיק)

A web remote for the office's Google Home Mini ("**Office speaker**").
Anyone on the office network opens the page in **Chrome**, picks something, and it plays on the speaker.

**Live page:** https://mendy100.github.io/office-music/

## How it works

There is **no server**. The page uses Chrome's built-in **Google Cast** (the Cast Web Sender SDK): the
person's own Chrome tells the speaker *"play this link"*, and the **speaker downloads the audio itself**.
That is why it plays smoothly: the speaker buffers ahead. (Chrome's "Cast tab" and Bluetooth send audio
live instead, and those skip on the office's busy 2.4 GHz Wi-Fi.)

Cast only finds the speaker from the **same network**, so people outside the office can open the page
but can't play anything.

## What's in this repository

| File | What it is |
|---|---|
| `index.html` | The whole office page: layout, styles and all the code. |
| `channels.json` | The Yiddish24 channels (name, stream link, picture). Edit this to add or remove channels for everyone. |
| `icons/` | Channel pictures (from Yiddish24). |
| `relay/` | A small **Cloudflare Worker** used by the אוצר הניגונים tab (see below). |
| `tools/mincha.py` | A Python script that plays an MP3 from a PC on the speaker at a set time (meant for Windows Task Scheduler). |
| `oitzer-speaker.user.js` | An optional Tampermonkey script that makes the play buttons on oitzerhanigunim.org play on the speaker. |

## Tabs on the page

- **Yiddish24 channels** (`channels.json`): live stream links that the speaker plays directly.
- **מיינע**: streams a person adds themselves (link + picture). Saved only in that person's Chrome (`localStorage`).
- **אוצר הניגונים**: browses oitzerhanigunim.org using its public API (`https://api.oitzerhanigunim.org/api/...`):
  `song-index` (all niggunim), `song-detail/{id}` (info), `nigun-recordings/{id}` (recordings).

### Why the relay exists

oitzerhanigunim.org's Cloudflare protection **refuses requests that come straight from the speaker**,
while the same MP3 plays fine when anything else fetches it. The relay fetches the recording and passes it on:

```
https://oitzer-relay.mendy-041.workers.dev/r/<file name>
  -> https://api.oitzerhanigunim.org/api/files/recordings/<file name>
```

It only relays that one folder of recordings and refuses anything else, so it can't be used as a general proxy.
It runs on Cloudflare's free plan (100,000 requests/day).

## Making changes

**The page:** edit `index.html` or `channels.json`, commit, and push to `main`.
GitHub Pages republishes in about a minute. Press **Ctrl+F5** in Chrome to see the new version.

**The relay** (needs access to the Cloudflare account):

```
cd relay
npx wrangler login
npx wrangler deploy
```

## Things to know

- **Speaker:** "Office speaker", Google Home Mini, on the office Wi-Fi. It plays MP3/AAC/HLS links.
- **Cast needs a secure page** (https) and **Chrome**. It doesn't work on iPad/Safari or Fire tablets.
- When a sender disconnects *cleanly*, the speaker stops the music. The page avoids that; keep it that way.
- **Zing** (the Zing tab) goes through the relay. Each Chrome signs in once on the Zing tab with the Zing email and
  password. The password goes only to Zing's sign-in (Google), it is **not** saved; the page keeps just a refresh token in
  that Chrome's `localStorage` and hands the relay a short-lived token. **Never put the Zing login in this repo (it is public).**
  Optional fallback: the relay can instead hold a login as Cloudflare secrets (`npx wrangler secret put ZING_EMAIL` and
  `ZING_PASSWORD`, run from `relay/`), used only when the page sends no token.
  Zing's `Z+` (premium) tracks only play if the login has a subscription. The relay endpoints are
  `/zing/search?q=` (used by the page) and `/zing/p/<trackId>.mp3?t=<token>` (fetched by the speaker).
- The office uses a **Techloq** filter. Some sites are blocked on the PCs but not for the speaker.
