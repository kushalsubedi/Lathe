"""Music from outside your library: Jamendo (play and download) and YouTube (search, played in YouTube's own player)."""
import html, os, re, threading, time, urllib.error, urllib.request
from collections import OrderedDict
from datetime import date
from urllib.parse import urlencode, urlsplit

import library
from library import AGENT, Problem, one

JAMENDO = os.environ.get("JAMENDO_URL", "https://api.jamendo.com")
YOUTUBE = os.environ.get("YOUTUBE_URL", "https://www.googleapis.com")
_tracks, _cache, _guard = OrderedDict(), OrderedDict(), threading.Lock()


def cached(key, seconds, make):
    """Keep recent answers in memory. YouTube allows only 100 searches a day."""
    with _guard:
        hit = _cache.get(key)
    if hit and time.time() - hit[0] < seconds:
        return hit[1]
    value = make()
    with _guard:
        _cache[key] = (time.time(), value)
        while len(_cache) > 300:
            _cache.popitem(last=False)
    return value


# ---------- Jamendo ----------
def jamendo(client, **params):
    if not client:
        raise Problem("Connect Jamendo first.")
    q = {"client_id": client, "format": "json", "audioformat": "mp32", "audiodlformat": "mp32", **params}
    d = library.fetch_json(f"{JAMENDO}/v3.0/tracks/?{urlencode(q)}")
    head = d.get("headers", {})
    if head.get("status") != "success":
        code = head.get("code")
        print("Jamendo:", code, head.get("error_message"), flush=True)
        raise Problem("Jamendo didn't accept the client ID. Check it and connect again." if code in (5, 11, 12) else "Jamendo couldn't do that right now. Try again later.")
    out = []
    for t in d.get("results") or []:
        if not t.get("audio"):
            continue
        with _guard:
            _tracks[str(t["id"])] = t
            while len(_tracks) > 3000:
                _tracks.popitem(last=False)
        out.append({"id": f"jam-{t['id']}", "title": t.get("name") or "Untitled", "artist": t.get("artist_name") or "", "album": t.get("album_name") or "",
                    "cover": f"jam-{t['id']}" if t.get("image") or t.get("album_image") else "", "duration": int(t.get("duration") or 0),
                    "licence": library.licence(t.get("license_ccurl")), "page": t.get("shareurl") or "",
                    "canSave": bool(t.get("audiodownload_allowed") and t.get("audiodownload"))})
    return out


def jamendo_search(client, text):
    return cached(("js", client, text.casefold()), 3600, lambda: jamendo(client, search=text, limit=25, order="relevance"))


def jamendo_mix(client, styles):
    """A few popular tracks from each style, different every day."""
    def make():
        lists = []
        for s in styles[:6]:
            tag = re.sub(r"\W+", "", s.casefold())
            if tag:
                for page in (date.today().toordinal() % 6 * 12, 0):  # small styles may not have a sixth page
                    got = jamendo(client, fuzzytags=tag, limit=12, offset=page, order="popularity_month")
                    if got:
                        lists.append(got)
                        break
        out, seen = [], set()
        for row in range(12):  # take turns, so no style crowds out the others
            for x in lists:
                if row < len(x) and x[row]["id"] not in seen:
                    seen.add(x[row]["id"])
                    out.append(x[row])
        return out[:40]
    return cached(("jm", client, tuple(styles), date.today()), 86400, make)


def jamendo_track(client, ident):
    n = ident.removeprefix("jam-")
    if not n.isdigit():
        raise Problem("That song doesn't exist.")
    if n not in _tracks:
        jamendo(client, id=n)
    if n not in _tracks:
        raise Problem("That song isn't on Jamendo any more.")
    return _tracks[n]


def ours(url):
    host = urlsplit(url).hostname or ""
    if host != urlsplit(JAMENDO).hostname and not host.endswith((".jamendo.com", ".jamendo.net")):
        raise Problem("Jamendo sent an unexpected address.")
    return url


class JamendoOnly(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        ours(newurl)
        return super().redirect_request(req, fp, code, msg, headers, newurl)


_opener = urllib.request.build_opener(JamendoOnly)


def jamendo_open(url, headers=None):
    return _opener.open(urllib.request.Request(ours(url), headers={**AGENT, **(headers or {})}), timeout=60)


def jamendo_job(client, ident):
    t = jamendo_track(client, ident)
    if not (t.get("audiodownload_allowed") and t.get("audiodownload")):
        raise Problem("This artist allows listening but not downloading.")
    return {"title": t["name"], "artist": t.get("artist_name", ""), "size": 0, "open": lambda: jamendo_open(t["audiodownload"]),
            "folder": [t.get("artist_name") or "Jamendo", t.get("album_name") or "Singles"], "source": "Jamendo"}


# ---------- YouTube ----------
def youtube(key, text):
    if not key:
        raise Problem("Connect YouTube first.")

    def make():
        q = {"part": "snippet", "type": "video", "videoEmbeddable": "true", "videoCategoryId": 10, "maxResults": 25, "q": text, "key": key}
        try:
            d = library.fetch_json(f"{YOUTUBE}/youtube/v3/search?{urlencode(q)}")
        except urllib.error.HTTPError as e:
            why = e.read(5000).decode("utf-8", "replace")
            print("YouTube:", e.code, re.sub(r"\s+", " ", why)[:300].replace(key, "***"), flush=True)
            if "quota" in why.lower() or "rateLimit" in why:
                raise Problem("You've used today's free YouTube searches. They reset at midnight Pacific time.") from None
            raise Problem("YouTube didn't accept the key. Check that the YouTube Data API v3 is enabled for it.") from None
        return [{"id": i["id"]["videoId"], "title": html.unescape(i["snippet"]["title"]), "channel": html.unescape(i["snippet"].get("channelTitle", ""))}
                for i in d.get("items", []) if re.fullmatch(r"[\w-]{6,20}", i.get("id", {}).get("videoId", ""))]
    return cached(("yt", key, text.casefold()), 86400, make)
