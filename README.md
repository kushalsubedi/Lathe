# Lathe

A music player for phone and laptop, with Wrapped, on top of Navidrome.

## Deploy (from the machine with kubectl)

    kubectl apply --server-side -k .
    kubectl -n lathe rollout status deploy/lathe

Open `http://<worker1-ip>:30080` and sign in with your Navidrome account.

## Install it as an app

Installing needs HTTPS. On Proxmox:

    tailscale serve --bg --https=8443 http://<worker1-ip>:30080

Open `https://<proxmox-name>.<tailnet>.ts.net:8443`, then use Add to Home Screen (phone) or Install (Chrome or Edge).

## Change it

Edit anything in `app/` and run the apply command again. To try changes locally:

    NAVIDROME_URL=http://10.10.10.50:4533 python3 app/server.py     # http://localhost:8080

| File | What it does |
|---|---|
| `app/server.py` | Sign-in, Navidrome proxy, play history, Wrapped numbers |
| `app/app.js` | Library, queue, playback, lyrics, play counting |
| `app/library.py` | Uploads, Internet Archive search and downloads, online lyrics |
| `app/discover.py` | Jamendo and YouTube search |
| `app/foryou.js` | How mixes are made (`makeMixes`), the For you page, the YouTube player |
| `app/add.js` | The Add music page |
| `app/ring.js` | Waveform analysis and the ring |
| `app/wrapped.js` | Wrapped cards and the share picture |
| `app/ui.js` | Title clean-up, drawn covers, colours from covers |

If Navidrome moves, change `NAVIDROME_URL` in `lathe.yaml`.

## Adding music

Set `MUSIC_DIR` to your music folder, and make sure the user Lathe runs as can write there. Without it,
everything else still works and the Add music page says it is off. Only Navidrome admins can add music.

In a Proxmox container, map the folder so that only Lathe can write to it. On Proxmox:

    apt install -y bindfs && mkdir -p /mnt/lathe-music
    N=$((100000 + $(pct exec 110 -- id -u lathe)))
    echo "/mnt/storage/Music /mnt/lathe-music fuse.bindfs force-user=$N,force-group=$N,create-as-mounter,chown-ignore,chgrp-ignore,chmod-ignore,nofail,x-systemd.requires-mounts-for=/mnt/storage,x-systemd.before=pve-guests.service 0 0" >> /etc/fstab
    systemctl daemon-reload && mount /mnt/lathe-music
    pct set 110 -mp0 /mnt/lathe-music,mp=/music && pct reboot 110

Free music comes from archive.org, and only items with a Creative Commons or public domain licence.
Lyrics missing from your files are looked up on lrclib.net, which sees the song's title, artist, album and length.
Set `LRCLIB_URL=` (empty) to turn that off.

## Mixes, Jamendo and YouTube

Mixes come from your plays in Lathe, your hearts, song genres and the styles picked on For you. They change daily.
To tune them, edit `liking` in `app/foryou.js`.

Jamendo and YouTube each need a free key, entered on the For you page and kept in Lathe's database on the server.
Jamendo: devportal.jamendo.com. YouTube: enable YouTube Data API v3 in Google Cloud and create an API key.
YouTube allows 100 searches a day by default, so results are reused for a day (until Lathe restarts).
YouTube videos play only in YouTube's own player and aren't counted in Wrapped.

## Radio and downloads

Radio in the player fills Up next with songs like the one playing. It uses Navidrome's Last.fm suggestions when
Navidrome has a Last.fm key, and otherwise picks songs by the same artist or in the same genre.

Download on an album, artist, playlist, mix or Favourites keeps the songs on that device, as the original files.
They play from the Downloads tab when the server can't be reached.

## What counts as a play

30 seconds heard, or half of a shorter song. Skipping ahead doesn't count. Only plays made in Lathe are in Wrapped.

## Back up your history

It is one SQLite database on worker1, in `/var/lib/lathe`. This saves a copy here:

    kubectl -n lathe exec deploy/lathe -- python3 -c "import sqlite3,sys;[print(l) for l in sqlite3.connect('/data/lathe.db').iterdump() if 'sessions' not in l and 'settings' not in l]" > lathe-backup.sql
