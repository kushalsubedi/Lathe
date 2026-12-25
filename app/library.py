"""Adding music and finding lyrics.

Songs come from two places: files uploaded from your own devices, and openly licensed
recordings on the Internet Archive (archive.org). Lyrics come from LRCLIB (lrclib.net).
"""
import json, os, queue, re, secrets, shutil, threading, time, unicodedata, urllib.error, urllib.request
from urllib.parse import quote, urlencode, urlsplit

MUSIC = os.environ.get("MUSIC_DIR", "")
ARCHIVE = os.environ.get("ARCHIVE_URL", "https://archive.org")
LRCLIB = os.environ.get("LRCLIB_URL", "https://lrclib.net")  # set to nothing to keep lyrics searches off the internet
MAX_FILE = 600 * 1024 * 1024
SPARE = 1024 ** 3  # always leave this much room on the disk
AGENT = {"User-Agent": "Lathe/2 (personal music player)"}
AUDIO = {".mp3", ".flac", ".m4a", ".ogg", ".opus", ".wav"}


class Problem(Exception):
    """An error whose text is meant for the person using the app."""


def can_add():
    return bool(MUSIC) and os.path.isdir(MUSIC) and os.access(MUSIC, os.W_OK | os.X_OK)


# ---------- files ----------
def safe_name(name, limit=150):
    """A file name that works on Linux, Mac and NTFS. Keeps every language's letters."""
    name = unicodedata.normalize("NFC", str(name))
    name = re.sub(r'[<>:"/\\|?*\x00-\x1f\x7f]', " ", name)
    name = re.sub(r"\s+", " ", name).strip(" .")
    if re.fullmatch(r"(con|prn|aux|nul|com\d|lpt\d)(\..*)?", name, re.I):
        name = "_" + name
    while len(name.encode()) > limit:
        name = name[:-1].rstrip(" .")
    return name


def looks_like_audio(head, ext):
    if ext == ".mp3":
        return head[:3] == b"ID3" or (len(head) > 1 and head[0] == 0xFF and head[1] & 0xE0 == 0xE0)
    return {".flac": head[:4] == b"fLaC" or head[:3] == b"ID3", ".m4a": head[4:8] == b"ftyp",
            ".ogg": head[:4] == b"OggS", ".opus": head[:4] == b"OggS",
            ".wav": head[:4] == b"RIFF"}.get(ext, False)


_naming = threading.Lock()


def store(read, size, folder, filename, progress=lambda n: None):
    """Write a song into the library. Returns 'added', or 'have' if the same file is already there."""
    if not can_add():
        raise Problem("Lathe can't write to your Music folder. Check the setup step in the README.")
    stem, ext = os.path.splitext(filename)
    ext, stem = ext.lower(), safe_name(stem) or "Untitled"
    if ext not in AUDIO:
        raise Problem("That isn't a type of audio file Lathe can add.")
    if size is not None and not 0 < size <= MAX_FILE:
        raise Problem("That file is empty or larger than 600 MB.")
    if shutil.disk_usage(MUSIC).free - (size or MAX_FILE) < SPARE:
        raise Problem("Your music disk is nearly full.")
    target = os.path.join(MUSIC, *[p for p in map(safe_name, folder) if p])
    os.makedirs(target, exist_ok=True)
    part, done = os.path.join(target, f".lathe-{secrets.token_hex(6)}.part"), 0
    try:
        with open(part, "xb") as f:
            while size is None or done < size:
                chunk = read(min(262144, size - done) if size is not None else 262144)
                if not chunk:
                    break
                if not done and not looks_like_audio(chunk, ext):
                    raise Problem("That file isn't really audio.")
                done += len(chunk)
                if done > MAX_FILE:
                    raise Problem("That file is larger than 600 MB.")
                f.write(chunk)
                progress(done)
        if not done or (size is not None and done != size):
            raise Problem("The transfer stopped partway. Try again.")
        with _naming:
            for n in range(1, 100):
                final = os.path.join(target, stem + (f" ({n})" if n > 1 else "") + ext)
                if not os.path.exists(final):
                    os.rename(part, final)
                    return "added"
                if os.path.getsize(final) == done:
                    return "have"
        raise Problem("There are too many files with that name.")
    finally:
        if os.path.exists(part):
            os.unlink(part)


# ---------- the internet ----------
class SameSite(urllib.request.HTTPRedirectHandler):
    """The Archive redirects downloads to its own storage servers. Follow it nowhere else."""
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        u = urlsplit(newurl)
        if u.netloc != urlsplit(ARCHIVE).netloc and not (u.hostname or "").endswith(".archive.org"):
            raise Problem("The Internet Archive sent an unexpected address.")
        return super().redirect_request(req, fp, code, msg, headers, newurl)


_archive = urllib.request.build_opener(SameSite)


def fetch_json(url, opener=None, timeout=25):
    try:
        with (opener.open if opener else urllib.request.urlopen)(urllib.request.Request(url, headers=AGENT), timeout=timeout) as r:
            return json.loads(r.read(20_000_000))
    except (TimeoutError, ValueError) as e:
        raise urllib.error.URLError(e) from e


def one(v):
    return str((v[0] if v else "") if isinstance(v, list) else v or "")


def licence(url):
    url = one(url)
    m = re.search(r"creativecommons\.org/licenses/([a-z-]+)/", url)
    if m:
        return "CC " + m[1].upper()
    return "Public domain" if re.search(r"creativecommons\.org/(publicdomain|licenses/publicdomain)", url) else ""


def find(text):
    """Search openly licensed music on the Internet Archive."""
    words = [w for w in re.findall(r"[\w'’]+", text)[:10] if w.upper() not in ("AND", "OR", "NOT", "TO")]
    if not words:
        return []
    q = (" AND ".join(f'"{w}"' for w in words) + " AND mediatype:audio AND format:(MP3) AND licenseurl:(*creativecommons.org*)"
         " AND NOT collection:(podcasts OR audio_podcast OR audio_religion OR audio_sermons OR librivoxaudio OR audio_bookspoetry OR radio-aporee-maps)")
    params = [("q", q), ("rows", 40), ("page", 1), ("output", "json"), ("sort[]", "downloads desc")]
    params += [("fl[]", f) for f in ("identifier", "title", "creator", "year", "licenseurl")]
    docs = fetch_json(f"{ARCHIVE}/advancedsearch.php?{urlencode(params)}", _archive)["response"]["docs"]
    return [{"id": d["identifier"], "title": one(d.get("title")) or d["identifier"], "artist": one(d.get("creator")),
             "year": one(d.get("year")), "licence": licence(d.get("licenseurl"))} for d in docs if licence(d.get("licenseurl"))]


def seconds(v):
    try:
        total = 0.0
        for p in str(v or 0).split(":"):
            total = total * 60 + float(p)
        return round(total)
    except ValueError:
        return 0


def item(ident):
    if not re.fullmatch(r"[\w.-]{1,120}", ident):
        raise Problem("That item doesn't exist.")
    d = fetch_json(f"{ARCHIVE}/metadata/{ident}", _archive)
    meta = d.get("metadata") or {}
    lic = licence(meta.get("licenseurl"))
    if not lic:
        raise Problem("This recording has no open licence, so Lathe won't download it.")
    album, artist, best = one(meta.get("title")) or ident, one(meta.get("creator")), {}
    for f in d.get("files") or []:
        name = f.get("name", "")
        if not name.lower().endswith(".mp3") or f.get("private") == "true":
            continue
        # The same track often comes in several bitrates. Keep the largest.
        key = re.sub(r"(_(64|128|256|320)kb|_vbr)$", "", name[:-4], flags=re.I)
        size = int(f.get("size") or 0)
        if key not in best or size > best[key]["size"]:
            base = re.sub(r"^\d{1,3}[\s._-]+", "", os.path.basename(key)).replace("_", " ").strip()
            best[key] = {"file": name, "title": one(f.get("title")) or base or album, "artist": one(f.get("creator") or f.get("artist")) or artist,
                         "seconds": seconds(f.get("length")), "size": size, "track": int((re.match(r"\d+", one(f.get("track"))) or [0])[0]),
                         "url": f"{ARCHIVE}/download/{ident}/{quote(name)}"}
    tracks = sorted(best.values(), key=lambda t: (t["track"] or 9999, t["file"]))
    return {"id": ident, "title": album, "artist": artist, "licence": lic, "page": f"{ARCHIVE}/details/{ident}", "tracks": tracks[:300]}


# Downloads run one after another in the background, so closing the phone doesn't stop them.
_jobs, _todo, _guard = {}, queue.Queue(), threading.Lock()


def jobs(user):
    with _guard:
        return [{k: j[k] for k in ("id", "title", "state", "done", "size", "error")} for j in _jobs.values() if j["user"] == user][-100:]


def from_archive(ident, files):
    it = item(ident)  # look it up again, so only real files of openly licensed items can be fetched
    wanted = [t for t in it["tracks"] if t["file"] in files]
    if not wanted:
        raise Problem("That song isn't available any more.")
    return [{"title": t["title"], "artist": t["artist"], "size": t["size"], "source": "The Internet Archive",
             "folder": [it["artist"] or "Internet Archive", it["title"]],
             "open": lambda url=t["url"]: _archive.open(urllib.request.Request(url, headers=AGENT), timeout=60)} for t in wanted]


def enqueue(user, wanted, finished):
    added = []
    with _guard:
        for old in [k for k, j in _jobs.items() if j["state"] not in ("waiting", "working")][:-60]:
            del _jobs[old]
        for t in wanted:
            j = {"id": secrets.token_hex(6), "user": user, "title": t["title"], "state": "waiting", "done": 0, "size": t["size"],
                 "error": "", "track": t, "finished": finished}
            _jobs[j["id"]] = j
            added.append(j["id"])
            _todo.put(j)
    return added


def _work():
    fresh = False
    while True:
        j = _todo.get()
        j["state"], t = "working", j["track"]
        try:
            with t["open"]() as r:
                size = int(r.headers["Content-Length"]) if r.headers.get("Content-Length") else None
                j["size"] = size or j["size"]
                name = f"{t['artist']} - {t['title']}" if t["artist"] else t["title"]
                j["state"] = store(r.read, size, t["folder"], safe_name(name, 140) + ".mp3",
                                   lambda n: j.update(done=n))
                fresh = fresh or j["state"] == "added"
        except Problem as e:
            j.update(state="failed", error=str(e))
        except Exception as e:
            print("download failed:", repr(e), flush=True)
            j.update(state="failed", error=f"{t['source']} didn't send this file. Try again later.")
        if fresh and _todo.empty():
            fresh = False
            try:
                j["finished"]()
            except Exception as e:
                print("scan request failed:", repr(e), flush=True)


threading.Thread(target=_work, daemon=True).start()


# ---------- lyrics ----------
def parse(rec):
    if rec.get("syncedLyrics"):
        lines = []
        for row in rec["syncedLyrics"].splitlines():
            stamps = re.findall(r"\[(\d+):(\d+(?:\.\d+)?)\]", row)
            words = re.sub(r"\[[^\]]*\]", "", row).strip()
            lines += [{"start": round((int(m) * 60 + float(s)) * 1000), "value": words} for m, s in stamps]
        if lines:
            return {"synced": True, "lines": sorted(lines, key=lambda x: x["start"])}
    if rec.get("plainLyrics"):
        return {"synced": False, "lines": [{"value": x} for x in rec["plainLyrics"].splitlines()]}
    return None


def lyrics(title, artist, album, duration):
    """Find lyrics by song name and length. The length keeps covers and live versions from matching."""
    if not LRCLIB or not title:
        return None
    fold = lambda s: re.sub(r"\W+", "", str(s or "").casefold())
    if artist:
        try:
            got = parse(fetch_json(f"{LRCLIB}/api/get?" + urlencode({"track_name": title, "artist_name": artist, "album_name": album, "duration": duration}), timeout=15))
            if got:
                return got
        except urllib.error.HTTPError as e:
            if e.code not in (400, 404):
                raise
    params = {"track_name": title, **({"artist_name": artist} if artist else {})}
    near = [r for r in fetch_json(f"{LRCLIB}/api/search?" + urlencode(params), timeout=15)
            if abs((r.get("duration") or 0) - duration) <= 3 and (artist or fold(r.get("trackName")) == fold(title))]
    near.sort(key=lambda r: (not r.get("syncedLyrics"), abs(r["duration"] - duration)))
    return next(filter(None, map(parse, near)), None)
