"""Daily Mincha: play an MP3 from this PC on the Office speaker, then put back
whatever was playing before (and the volume).

Settings live in mincha.json next to this file:
  {"mp3": "C:\\Users\\...\\Mincha.mp3", "volume": 40}

Run by Windows Task Scheduler; can also be run by hand to test:
  python mincha.py
"""
import functools
import http.server
import json
import os
import socket
import sys
import threading
import time
import urllib.parse

import pychromecast

SPEAKER_IP = "192.168.1.185"
SPEAKER_NAME = "Office speaker"
PORT = 8091
DMR = "CC1AD845"            # Google's built-in media player app on the speaker
MAX_MINUTES = 15            # safety stop

HERE = os.path.dirname(os.path.abspath(__file__))
LOG = os.path.join(HERE, "mincha.log")


def log(*parts):
    line = time.strftime("%Y-%m-%d %H:%M:%S ") + " ".join(str(p) for p in parts)
    print(line)
    with open(LOG, "a", encoding="utf-8") as f:
        f.write(line + "\n")


def lan_ip():
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        s.connect((SPEAKER_IP, 9))
        return s.getsockname()[0]
    finally:
        s.close()


def serve_folder(folder):
    """Serve only the MP3's folder, read-only, to the office network, for the length of the song."""
    class Quiet(http.server.SimpleHTTPRequestHandler):
        def log_message(self, *a):
            pass
    handler = functools.partial(Quiet, directory=folder)
    httpd = http.server.ThreadingHTTPServer(("0.0.0.0", PORT), handler)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    return httpd


def connect():
    try:
        cc = pychromecast.get_chromecast_from_host((SPEAKER_IP, None, None, None, None))
        cc.wait(timeout=10)
        return cc
    except Exception:
        found, _browser = pychromecast.get_listed_chromecasts(friendly_names=[SPEAKER_NAME], timeout=10)
        if not found:
            raise RuntimeError("Speaker not found")
        found[0].wait(timeout=10)
        return found[0]


def main():
    with open(os.path.join(HERE, "mincha.json"), encoding="utf-8") as f:
        cfg = json.load(f)
    mp3 = cfg["mp3"]
    volume = int(cfg.get("volume", 40))
    if not os.path.isfile(mp3):
        log("MP3 not found:", mp3)
        return

    httpd = serve_folder(os.path.dirname(mp3))
    url = f"http://{lan_ip()}:{PORT}/{urllib.parse.quote(os.path.basename(mp3))}"

    cc = connect()
    mc = cc.media_controller
    time.sleep(1)

    # remember what was on, so we can put it back afterwards
    prev_volume = cc.status.volume_level
    prev = None
    if cc.status.app_id == DMR:
        mc.update_status()
        time.sleep(1)
        st = mc.status
        if st.player_state in ("PLAYING", "BUFFERING", "PAUSED") and st.content_id:
            prev = {"url": st.content_id, "title": st.title or "", "type": st.content_type or "audio/mpeg"}
    log("before:", cc.status.display_name, "| volume", round((prev_volume or 0) * 100), "| was playing:", prev and prev["title"])

    if cc.status.app_id and cc.status.app_id != DMR:
        cc.quit_app()
        time.sleep(2)
    if cc.status.app_id != DMR:
        cc.start_app(DMR)
        time.sleep(2)

    cc.set_volume(volume / 100)
    mc.play_media(url, "audio/mpeg", title="מנחה", stream_type="BUFFERED")
    mc.block_until_active(timeout=15)
    log("playing Mincha at volume", volume)

    # wait for the song to finish (or for someone to stop / change it)
    started = time.time()
    time.sleep(8)
    while time.time() - started < MAX_MINUTES * 60:
        time.sleep(3)
        try:
            mc.update_status()
            time.sleep(0.5)
        except Exception:
            pass
        st = mc.status
        if st.content_id != url:
            log("someone changed the music, leaving it")
            prev = None
            break
        if st.player_state == "IDLE":
            log("Mincha finished:", st.idle_reason)
            break

    # put things back
    if prev_volume is not None:
        cc.set_volume(prev_volume)
    if prev:
        mc.play_media(prev["url"], prev["type"], title=prev["title"], stream_type="LIVE")
        mc.block_until_active(timeout=15)
        log("resumed:", prev["title"])
    httpd.shutdown()
    time.sleep(2)


if __name__ == "__main__":
    try:
        main()
    except Exception as e:
        log("ERROR:", repr(e))
    sys.stdout.flush()
    os._exit(0)   # never send a clean "goodbye" to the speaker; that would stop the music
