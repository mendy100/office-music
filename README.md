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

- **Google Drive**: songs from shared Drive folders. Folders in **`drive-folders.json`** show for everyone;
  the **+ Add a Drive folder** button adds a folder only in that person's Chrome (`localStorage`).
  Each sub-folder shows as an album with a **Play album** button (a Cast queue). To add songs, drop audio
  files into a folder. Folders must be shared as "Anyone with the link".
  Single Drive file links can also be added in **My streams**.

### Why the relay exists

The speaker is **refused when it fetches some audio directly**: oitzerhanigunim.org (Cloudflare protection)
and Google Drive. The same files play fine when anything else fetches them, so the relay fetches and passes them on:

```
https://oitzer-relay.mendy-041.workers.dev/r/<file name>   -> Oitzer HaNigunim recording
https://oitzer-relay.mendy-041.workers.dev/d/<file id>     -> Google Drive audio file (shared "Anyone with the link")
https://oitzer-relay.mendy-041.workers.dev/df/<folder id>  -> JSON list of a shared Drive folder (songs + albums)
```

It only does these three things and refuses anything else, so it can't be used as a general proxy.
It runs on Cloudflare's free plan (100,000 requests/day), in the mendy@donorfuse.com Cloudflare account.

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
- **Zing** (the Zing tab, styled like Zing: home sections, categories, albums, playlists, artists, search) goes through
  the relay. There is **one shared Zing login for the whole office**: someone signs in once on the Zing tab and everyone
  can then play Zing; **Sign out** (top right of the tab) removes it for everyone, and signing in again switches account.
  The relay keeps only the login's *refresh token* and email in a small Cloudflare Durable Object (binding `ZING_STORE`,
  created automatically by `wrangler deploy`, nothing to set up); the password is sent only
  to Zing's sign-in (Google) and is **never stored**. **Never put the Zing login in this repo (it is public).**
  Anyone who can open the page can sign in/out (the relay only checks the page's origin, which is a deterrent, not a lock).
  Zing's `Z+` (premium) tracks only play if the login has a subscription. Relay endpoints: `/zing/status`, `/zing/login`,
  `/zing/logout`, `/zing/home`, `/zing/search`, `/zing/album|playlist|artist|genre/<id>` (used by the page) and
  `/zing/p/<trackId>.mp3` (fetched by the speaker).
- The office uses a **Techloq** filter. Some sites are blocked on the PCs but not for the speaker.
