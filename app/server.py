"""Lathe: a personal music player and listening history on top of Navidrome.

Python standard library only. It serves the web app, signs in to Navidrome,
forwards music requests to it, and keeps every play in one SQLite file.
"""
import hashlib, http.client, json, os, re, secrets, sqlite3, threading, time, urllib.error
from datetime import date, datetime, timedelta, timezone
from http.cookies import SimpleCookie
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qsl, urlencode, urlsplit

import discover, library

ND = urlsplit(os.environ.get("NAVIDROME_URL", "http://10.10.10.50:4533"))
DATA = os.environ.get("DATA_DIR", "./data")
PORT = int(os.environ.get("PORT", "8080"))
HERE = os.path.dirname(os.path.abspath(__file__))
YEAR = 365 * 86400

STATIC = {
    "index.html": "text/html; charset=utf-8", "style.css": "text/css; charset=utf-8",
    "app.js": "text/javascript; charset=utf-8", "ui.js": "text/javascript; charset=utf-8",
    "foryou.js": "text/javascript; charset=utf-8", "add.js": "text/javascript; charset=utf-8", "ring.js": "text/javascript; charset=utf-8", "wrapped.js": "text/javascript; charset=utf-8",
    "sw.js": "text/javascript; charset=utf-8", "manifest.webmanifest": "application/manifest+json",
    "anek.woff2": "font/woff2", "icon-192.png": "image/png", "icon-512.png": "image/png",
}
# The only Navidrome calls the browser may make. None can change or delete files.
ALLOWED = {"ping", "search3", "getAlbumList2", "getAlbum", "getArtists", "getArtist", "getPlaylists",
           "getPlaylist", "getStarred2", "getLyricsBySongId", "getCoverArt", "stream", "star",
           "unstar", "scrobble", "getScanStatus", "getSimilarSongs"}

_local = threading.local()


def db():
    if not hasattr(_local, "c"):
        c = sqlite3.connect(os.path.join(DATA, "lathe.db"), timeout=15, isolation_level=None)
        c.row_factory = sqlite3.Row
        c.execute("PRAGMA journal_mode=WAL")
        _local.c = c
    return _local.c


def init_db():
    os.makedirs(DATA, exist_ok=True)
    db().executescript("""
    CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY, user TEXT, t TEXT, s TEXT, created INTEGER);
    CREATE TABLE IF NOT EXISTS plays(
      id TEXT, user TEXT, song_id TEXT, song_key TEXT, title TEXT, artist TEXT, album TEXT, cover TEXT,
      started INTEGER,            -- unix seconds, UTC
      day TEXT, hour INTEGER,     -- the listener's local date and hour at that moment
      seconds INTEGER,            -- time actually heard
      PRIMARY KEY(user, id));
    CREATE TABLE IF NOT EXISTS settings(name TEXT PRIMARY KEY, value TEXT);
    CREATE TABLE IF NOT EXISTS lyrics(song TEXT PRIMARY KEY, found TEXT, at INTEGER);
    CREATE INDEX IF NOT EXISTS plays_day ON plays(user, day);
    """)
    db().execute("DELETE FROM sessions WHERE created < ?", (int(time.time()) - YEAR,))


def nd_request(method, params, headers=None):
    cls = http.client.HTTPSConnection if ND.scheme == "https" else http.client.HTTPConnection
    conn = cls(ND.hostname, ND.port, timeout=60)
    conn.request("GET", f"{ND.path.rstrip('/')}/rest/{method}?{urlencode(params)}", headers=headers or {})
    return conn, conn.getresponse()


def auth(user, t, s):
    return [("u", user), ("t", t), ("s", s), ("v", "1.16.1"), ("c", "Lathe"), ("f", "json")]


_blank = {"at": 0, "hash": None}


def blank_cover(cred):
    """Navidrome sends one stock picture for songs without a cover. Learn it, so the app can draw its own."""
    if time.time() - _blank["at"] > 3600:
        conn, r = nd_request("getCoverArt", cred + [("id", "")])
        body = r.read()
        conn.close()
        _blank["hash"] = hashlib.sha1(body).digest() if r.headers.get("content-type", "").startswith("image") else None
        _blank["at"] = time.time()
    return _blank["hash"]


def nd_json(method, cred, extra=()):
    conn, r = nd_request(method, cred + list(extra))
    try:
        return json.loads(r.read())["subsonic-response"]
    finally:
        conn.close()


def setting(name, default=None):
    row = db().execute("SELECT value FROM settings WHERE name=?", (name,)).fetchone()
    return json.loads(row[0]) if row else default


def save_setting(name, value):
    db().execute("INSERT OR REPLACE INTO settings VALUES(?,?)", (name, json.dumps(value)))


def about(user):
    return {"user": user, "canAdd": library.can_add(), "jamendo": bool(setting("key:jamendo")), "youtube": bool(setting("key:youtube"))}


def taste(user):
    """Everything the mixes need: chosen styles, and how often, how recently and when each song was played."""
    now = int(time.time())
    songs = [dict(r) for r in db().execute("""SELECT title, artist, count(*) plays, max(started) last,
        sum(started > ?) recent, sum(hour >= 5 AND hour < 12) morning, sum(hour >= 12 AND hour < 17) afternoon,
        sum(hour >= 17 AND hour < 22) evening, sum(hour >= 22 OR hour < 5) night
        FROM plays WHERE user=? GROUP BY song_key""", (now - 30 * 86400, user))]
    return {"styles": setting("styles:" + user, []), "songs": songs}


def find_lyrics(q):
    title, artist, album = (q.get(k, "")[:300] for k in ("title", "artist", "album"))
    length = int(q.get("duration") or 0)
    key = f"{title}\n{artist}\n{length}".casefold()
    row = db().execute("SELECT * FROM lyrics WHERE song=?", (key,)).fetchone()
    # Remember misses for a week, then look again.
    if row and (row["found"] != "null" or time.time() - row["at"] < 7 * 86400):
        return json.loads(row["found"])
    found = library.lyrics(title, artist, album, length)
    db().execute("INSERT OR REPLACE INTO lyrics VALUES(?,?,?)", (key, json.dumps(found), int(time.time())))
    return found


def clean_play(p):
    """Validate one play from the browser. Returns a row, or None if it is unusable."""
    try:
        text = lambda k, n: str(p.get(k) or "")[:n]
        started, off, secs = int(p["started"]), int(p["offset"]), int(p["seconds"])
        if not re.fullmatch(r"[\w-]{8,64}", p["id"]) or not p["songId"] or not p["title"]:
            return None
        if not (0 < started < time.time() + 86400) or abs(off) > 900 or not 1 <= secs <= 86400:
            return None
        local = datetime.fromtimestamp(started, timezone.utc) + timedelta(minutes=off)
        title, artist = text("title", 300), text("artist", 300)
        return (p["id"], text("songId", 100), f"{title}\n{artist}".casefold(), title, artist, text("album", 300),
                text("cover", 200), started, local.date().isoformat(), local.hour, secs)
    except (KeyError, TypeError, ValueError, OverflowError, OSError):
        return None


def save_plays(user, plays):
    rows = [r for r in map(clean_play, plays) if r]
    c = db()
    c.execute("BEGIN IMMEDIATE")
    try:
        # The same play may arrive twice as it goes on, so keep the longest version.
        c.executemany("""INSERT INTO plays(user,id,song_id,song_key,title,artist,album,cover,started,day,hour,seconds)
          VALUES(?,?,?,?,?,?,?,?,?,?,?,?)
          ON CONFLICT(user,id) DO UPDATE SET seconds=max(seconds, excluded.seconds)""", [(user, *r) for r in rows])
        c.execute("COMMIT")
    except Exception:
        c.execute("ROLLBACK")
        raise
    return len(rows)


def wrapped(user, first, last):
    rng, c = (user, first, last), db()
    where = "FROM plays WHERE user=? AND day BETWEEN ? AND ?"
    out = dict(c.execute(f"""SELECT count(*) plays, coalesce(sum(seconds),0) seconds,
        count(DISTINCT song_key) songs, count(DISTINCT nullif(artist,'')) artists {where}""", rng).fetchone())
    # Bare columns next to max() come from that newest row, so covers and ids stay current.
    out["topSongs"] = [dict(r) for r in c.execute(f"""SELECT song_id id, title, artist, album, cover, max(started) latest,
        count(*) plays, sum(seconds) seconds {where} GROUP BY song_key
        ORDER BY plays DESC, seconds DESC, latest DESC LIMIT 5""", rng)]
    out["topArtists"] = [dict(r) for r in c.execute(f"""SELECT artist name, cover, title, album, max(started) latest,
        count(*) plays, sum(seconds) seconds {where} AND artist<>'' GROUP BY artist COLLATE NOCASE
        ORDER BY seconds DESC, plays DESC LIMIT 5""", rng)]
    hours = [0] * 24
    for r in c.execute(f"SELECT hour, sum(seconds) s {where} GROUP BY hour", rng):
        hours[r["hour"]] = r["s"]
    out["hours"] = hours
    days = [dict(r) for r in c.execute(f"""SELECT day, sum(seconds) seconds, count(*) plays {where}
        GROUP BY day ORDER BY day""", rng)]
    out["days"] = len(days)
    out["bestDay"] = max(days, key=lambda d: d["seconds"], default=None)
    best, run, prev = {"length": 0}, 0, None
    for d in days:
        cur = date.fromisoformat(d["day"])
        run = run + 1 if prev and cur - prev == timedelta(days=1) else 1
        if run > best["length"]:
            best = {"length": run, "start": (cur - timedelta(days=run - 1)).isoformat(), "end": d["day"]}
        prev = cur
    out["streak"] = best
    out["newSongs"] = c.execute("""SELECT count(*) FROM (SELECT min(day) f FROM plays WHERE user=? GROUP BY song_key)
        WHERE f BETWEEN ? AND ?""", rng).fetchone()[0]
    out["years"] = [r[0] for r in c.execute(
        "SELECT DISTINCT substr(day,1,4) FROM plays WHERE user=? ORDER BY 1 DESC", (user,))]
    return out


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    server_version, sys_version = "Lathe", ""
    timeout = 900

    def log_message(self, fmt, *args):
        # Leave query strings out of the log.
        print(self.command, urlsplit(getattr(self, "path", "")).path, args[1] if len(args) > 1 else "", flush=True)

    def send(self, code, body=b"", ctype="application/json", **headers):
        if not isinstance(body, bytes):
            body = json.dumps(body).encode()
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        headers.setdefault("Cache_Control", "no-store")
        for k, v in headers.items():
            self.send_header(k.replace("_", "-"), v)
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "strict-origin-when-cross-origin")
        self.send_header("Content-Security-Policy",
                         "default-src 'self'; img-src 'self' data: blob: https://i.ytimg.com; style-src 'self' 'unsafe-inline'; "
                         "media-src 'self' https://archive.org https://*.archive.org; "
                         "frame-src https://www.youtube-nocookie.com; "
                         "frame-ancestors 'none'")
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def session(self):
        m = SimpleCookie(self.headers.get("Cookie", "")).get("lathe")
        return m and db().execute("SELECT * FROM sessions WHERE token=? AND created>?",
                                  (hashlib.sha256(m.value.encode()).hexdigest(), int(time.time()) - YEAR)).fetchone()

    def cookie(self, value, age):
        secure = "; Secure" if self.headers.get("X-Forwarded-Proto") == "https" else ""
        return f"lathe={value}; Path=/; HttpOnly; SameSite=Strict; Max-Age={age}{secure}"

    def body(self):
        n = int(self.headers.get("Content-Length") or 0)
        if n > 2_000_000:
            self.close_connection = True
            raise ValueError("too large")
        data = json.loads(self.rfile.read(n) or b"{}")
        if "application/json" not in self.headers.get("Content-Type", ""):
            raise ValueError("expected JSON")
        return data

    def guard(self, fn):
        try:
            fn()
        except library.Problem as e:
            self.send(400, {"error": str(e)})
        except urllib.error.URLError as e:
            print("internet error:", e, flush=True)
            self.send(502, {"error": "That site isn't answering. Try again in a minute."})
        except (BrokenPipeError, ConnectionResetError, TimeoutError) as e:
            self.close_connection = True
            if isinstance(e, TimeoutError):
                print("timeout", flush=True)
        except (ValueError, AttributeError):
            self.send(400, {"error": "Bad request"})
        except (OSError, http.client.HTTPException) as e:
            print("Navidrome error:", e, flush=True)
            self.close_connection = True
            self.send(502, {"error": "Navidrome isn't answering"})

    def do_GET(self):
        self.guard(self.get)

    do_HEAD = do_GET

    def do_POST(self):
        self.guard(self.post)

    def get(self):
        url = urlsplit(self.path)
        path = url.path
        if path == "/healthz":
            return self.send(200, {"ok": True})
        name = "index.html" if path == "/" else path[1:]
        if name in STATIC:
            with open(os.path.join(HERE, name), "rb") as f:
                data = f.read()
            tag = '"' + hashlib.sha1(data).hexdigest()[:16] + '"'
            if self.headers.get("If-None-Match") == tag:
                return self.send(304, b"", STATIC[name], ETag=tag, Cache_Control="no-cache")
            return self.send(200, data, STATIC[name], ETag=tag, Cache_Control="no-cache")
        ses = self.session()
        if not path.startswith("/api/"):
            return self.send(404, {"error": "Not found"})
        if not ses:
            return self.send(401, {"error": "Sign in first"})
        q = parse_qsl(url.query, keep_blank_values=True)
        if path == "/api/me":
            return self.send(200, about(ses["user"]))
        if path == "/api/lyrics":
            return self.send(200, {"lyrics": find_lyrics(dict(q))})
        if path == "/api/find":
            return self.send(200, {"items": library.find(dict(q).get("q", "")[:200])})
        if path == "/api/find/item":
            return self.send(200, library.item(dict(q).get("id", "")))
        if path == "/api/taste":
            return self.send(200, taste(ses["user"]))
        if path == "/api/jamendo/search":
            return self.send(200, {"songs": discover.jamendo_search(setting("key:jamendo"), dict(q).get("q", "")[:200])})
        if path == "/api/jamendo/mix":
            return self.send(200, {"songs": discover.jamendo_mix(setting("key:jamendo"), taste(ses["user"])["styles"])})
        if path in ("/api/jamendo/stream", "/api/jamendo/cover"):
            return self.jamendo(path[13:], dict(q).get("id", ""))
        if path == "/api/youtube":
            return self.send(200, {"videos": discover.youtube(setting("key:youtube"), dict(q).get("q", "").strip()[:200])})
        if path == "/api/jobs":
            return self.send(200, {"jobs": library.jobs(ses["user"])})
        if path == "/api/wrapped":
            d = dict(q)
            first, last = (date.fromisoformat(d.get(k, "")).isoformat() for k in ("from", "to"))
            return self.send(200, wrapped(ses["user"], first, last))
        if path.startswith("/api/nd/") and path[8:] in ALLOWED:
            return self.proxy(path[8:], q, ses)
        self.send(404, {"error": "Not found"})

    def post(self):
        path = urlsplit(self.path).path
        if path == "/api/upload":
            return self.upload()
        data = self.body()
        if path == "/api/login":
            user, salt = str(data.get("user", "")).strip(), secrets.token_hex(8)
            t = hashlib.md5((str(data.get("password", "")) + salt).encode()).hexdigest()  # Subsonic's scheme
            conn, r = nd_request("ping", auth(user, t, salt))
            ok = json.loads(r.read())["subsonic-response"]["status"] == "ok"
            conn.close()
            if not user or not ok:
                time.sleep(1)
                return self.send(403, {"error": "Wrong username or password"})
            token, user = secrets.token_urlsafe(32), user.lower()
            db().execute("INSERT INTO sessions VALUES(?,?,?,?,?)",
                         (hashlib.sha256(token.encode()).hexdigest(), user, t, salt, int(time.time())))
            return self.send(200, about(user), Set_Cookie=self.cookie(token, YEAR))
        ses = self.session()
        if not ses:
            return self.send(401, {"error": "Sign in first"})
        if path == "/api/logout":
            db().execute("DELETE FROM sessions WHERE token=?", (ses["token"],))
            return self.send(200, {}, Set_Cookie=self.cookie("", 0))
        cred = auth(ses["user"], ses["t"], ses["s"])
        if path == "/api/styles" and isinstance(data.get("styles"), list):
            styles = list(dict.fromkeys(s for s in (re.sub(r"\s+", " ", str(x)).strip()[:40] for x in data["styles"]) if s))[:12]
            save_setting("styles:" + ses["user"], styles)
            return self.send(200, {"styles": styles})
        if path == "/api/playlist" and isinstance(data.get("songs"), list):
            r = nd_json("createPlaylist", cred, [("name", str(data.get("name") or "Mix")[:100])] + [("songId", str(s)[:100]) for s in data["songs"][:100]])
            if r["status"] != "ok":
                raise library.Problem("Navidrome couldn't save the playlist.")
            return self.send(200, {"ok": True})
        if path == "/api/connect" and data.get("service") in ("jamendo", "youtube"):
            self.need_admin(cred, "Only a Navidrome admin can change this.")
            key = str(data.get("key", "")).strip()
            if key:
                if not re.fullmatch(r"[\w-]{4,100}", key):
                    raise library.Problem("That doesn't look like a key. Copy it again without spaces.")
                if data["service"] == "jamendo":  # try it before keeping it
                    discover.jamendo(key, limit=1)
                else:
                    discover.youtube(key, "music")
            save_setting("key:" + data["service"], key)
            return self.send(200, about(ses["user"]))
        if path == "/api/scan":
            return self.send(200, {"ok": nd_json("startScan", cred)["status"] == "ok"})
        if path == "/api/find/save" and isinstance(data.get("files"), list):
            self.need_admin(cred)
            if not library.can_add():
                raise library.Problem("Lathe can't write to your Music folder. Check the setup step in the README.")
            if str(data.get("id", "")).startswith("jam-"):
                wanted = [discover.jamendo_job(setting("key:jamendo"), data["id"])]
            else:
                wanted = library.from_archive(str(data.get("id", "")), set(map(str, data["files"])))
            ids = library.enqueue(ses["user"], wanted, lambda: nd_json("startScan", cred))
            return self.send(200, {"jobs": ids})
        if path == "/api/plays" and isinstance(data.get("plays"), list):
            return self.send(200, {"saved": save_plays(ses["user"], data["plays"][:2000])})
        self.send(404, {"error": "Not found"})

    def jamendo(self, what, ident):
        t = discover.jamendo_track(setting("key:jamendo"), ident)
        if what == "cover":
            with discover.jamendo_open(t.get("image") or t["album_image"]) as r:
                body, ctype = r.read(5_000_000), r.headers.get("Content-Type", "")
            if not ctype.startswith("image/") or "svg" in ctype:
                return self.send(404, {"error": "No cover"})
            return self.send(200, body, ctype, Cache_Control="private, max-age=604800")
        rng = self.headers.get("Range")
        try:
            r = discover.jamendo_open(t["audio"], {"Range": rng} if rng else {})
        except urllib.error.HTTPError as e:
            return self.send(416 if e.code == 416 else 502, {"error": "Jamendo couldn't play this song."})
        with r:
            if "html" in r.headers.get("Content-Type", ""):
                return self.send(502, {"error": "Jamendo couldn't play this song."})
            self.relay(r)

    def need_admin(self, cred, message="Only a Navidrome admin can add music."):
        if not nd_json("getUser", cred, [("username", dict(cred)["u"])]).get("user", {}).get("adminRole"):
            raise library.Problem(message)

    def upload(self):
        """One song per request, sent as the plain file."""
        self.close_connection = True  # if we stop early, don't mistake the rest of the file for a request
        ses, size = self.session(), int(self.headers.get("Content-Length") or 0)
        if not ses:
            return self.send(401, {"error": "Sign in first"})
        if self.headers.get("X-Lathe") != "upload":
            return self.send(400, {"error": "Bad request"})
        self.need_admin(auth(ses["user"], ses["t"], ses["s"]))
        name = dict(parse_qsl(urlsplit(self.path).query)).get("name", "")
        left = size

        def read(n):
            nonlocal left
            chunk = self.rfile.read(min(n, left))
            left -= len(chunk)
            return chunk
        try:
            self.send(200, {"result": library.store(read, size, [], name)})
        except library.Problem:
            # Browsers only show our message once the file has been sent, so take in what is left of it.
            while 0 < left <= library.MAX_FILE and read(262144):
                pass
            raise

    def relay(self, r):
        """Pass a song through as it arrives, including requests for just a part of it."""
        self.send_response(r.status)
        for k in ("Content-Type", "Content-Length", "Content-Range", "Accept-Ranges", "Last-Modified", "ETag"):
            if r.headers.get(k):
                self.send_header(k, r.headers[k])
        if not r.headers.get("Content-Length"):
            self.send_header("Connection", "close")
            self.close_connection = True
        self.send_header("Cache-Control", "private, max-age=86400")
        self.end_headers()
        if self.command == "HEAD":
            return
        try:
            while chunk := r.read(65536):
                self.wfile.write(chunk)
        except (OSError, http.client.HTTPException):
            self.close_connection = True  # headers are gone; all we can do is hang up

    def proxy(self, method, q, ses):
        cred = auth(ses["user"], ses["t"], ses["s"])
        params = [(k, v) for k, v in q if k not in ("u", "t", "s", "p", "v", "c", "f", "apiKey", "jwt")] + cred
        fwd = {k: self.headers[k] for k in ("Range", "If-Range") if self.headers[k]}
        conn, r = nd_request(method, params, fwd)
        try:
            ctype = r.headers.get("Content-Type", "application/octet-stream")
            if method == "getCoverArt":
                body = r.read()
                if not ctype.startswith("image/") or hashlib.sha1(body).digest() == blank_cover(cred):
                    return self.send(404, {"error": "No cover"}, Cache_Control="private, max-age=3600")
                return self.send(200, body, ctype, Cache_Control="private, max-age=604800")
            if method != "stream" or "json" in ctype:
                body = r.read()
                if method == "stream":
                    return self.send(404, {"error": "Song not available"})
                if b'"status":"failed"' in body[:200] and b'"code":40' in body[:400]:
                    db().execute("DELETE FROM sessions WHERE token=?", (ses["token"],))
                    return self.send(401, {"error": "Your Navidrome password changed. Sign in again."})
                return self.send(r.status, body)
            self.relay(r)
        finally:
            conn.close()


if __name__ == "__main__":
    init_db()
    print(f"Lathe on :{PORT}, Navidrome at {ND.geturl()}", flush=True)
    srv = ThreadingHTTPServer(("0.0.0.0", PORT), Handler)
    srv.daemon_threads = True
    srv.serve_forever()
