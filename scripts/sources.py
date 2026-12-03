#!/usr/bin/env python3
"""Finds the source packages of an image's manifest (scripts/manifest.mjs) in
the Ubuntu and ROS archives, and reports their size; with --download DIR it
fetches them (each file checked against the index's SHA-256).

  python3 -I scripts/sources.py MANIFEST.tsv [--download DIR] [--urls OUT.txt]

A source version that the live archive no longer lists is reported as
missing: snapshot.ubuntu.com / snapshots.ros.org would have it.
"""
import argparse, csv, gzip, hashlib, lzma, os, re, sys, urllib.request

UBUNTU = "http://archive.ubuntu.com/ubuntu"
PORTS = "http://ports.ubuntu.com/ubuntu-ports"  # arm64 binaries; sources are the same
ROS = "http://packages.ros.org/ros2/ubuntu"
SUITES = ["resolute", "resolute-updates", "resolute-security"]
COMPONENTS = ["main", "restricted", "universe", "multiverse"]


def fetch(url):
    with urllib.request.urlopen(url, timeout=120) as r:
        return r.read()


def parse_sources(text, base, out):
    for para in text.split("\n\n"):
        f, cur = {}, None
        for line in para.split("\n"):
            if line.startswith((" ", "\t")) and cur:
                f[cur] += "\n" + line.strip()
            elif ":" in line:
                cur, v = line.split(":", 1)
                f[cur] = v.strip()
        if "Package" not in f:
            continue
        files = []
        for l in f.get("Checksums-Sha256", "").split("\n"):
            p = l.split()
            if len(p) == 3:
                files.append((p[0], int(p[1]), p[2]))
        key = (f["Package"], f["Version"])
        out.setdefault(key, (base + "/" + f["Directory"], files, f.get("Section", "")))


def indexes():
    idx = {}
    for suite in SUITES:
        for comp in COMPONENTS:
            url = f"{UBUNTU}/dists/{suite}/{comp}/source/Sources.xz"
            try:
                parse_sources(lzma.decompress(fetch(url)).decode("utf-8", "replace"), UBUNTU, idx)
            except Exception as e:
                print(f"sources: {url}: {e}", file=sys.stderr)
    url = f"{ROS}/dists/resolute/main/source/Sources.gz"
    parse_sources(gzip.decompress(fetch(url)).decode("utf-8", "replace"), ROS, idx)
    return idx


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("manifest")
    ap.add_argument("--download")
    ap.add_argument("--urls")
    a = ap.parse_args()
    want = set()
    with open(a.manifest) as fh:
        for row in csv.DictReader(fh, delimiter="\t"):
            want.add((row["source"], row["source_version"]))
            for bu in filter(None, (x.strip() for x in row["built_using"].split(","))):
                name, _, ver = bu.partition(" (= ")
                want.add((name.strip(), ver.rstrip(")").strip()))
    idx = indexes()
    total, found, missing, urls = 0, [], [], []
    for key in sorted(want):
        # ROS binaries carry the source version plus a build stamp
        # (5.9.3-1resolute.20260915.033923); the source is 5.9.3-1resolute.
        if key not in idx and key[0].startswith("ros-"):
            key = (key[0], re.sub(r"\.\d{8}\.\d{6}$", "", key[1]))
        if key in idx:
            base, files, _ = idx[key]
            found.append(key)
            for sha, size, name in files:
                total += size
                urls.append((f"{base}/{name}", sha, size, f"{key[0]}/{key[1]}/{name}"))
        else:
            missing.append(key)
    ros = sum(1 for k in found if idx[k][0].startswith(ROS))
    print(f"source packages: {len(want)} wanted, {len(found)} found ({ros} ROS, {len(found) - ros} Ubuntu), {len(missing)} missing")
    print(f"total size: {total / 1048576:.0f} MiB in {len(urls)} files")
    biggest = sorted(((sum(s for _, s, _ in idx[k][1]), k) for k in found), reverse=True)[:10]
    print("largest:", ", ".join(f"{k[0]} {s / 1048576:.0f} MiB" for s, k in biggest))
    for k in missing:
        print(f"missing: {k[0]} {k[1]}")
    if a.urls:
        with open(a.urls, "w") as fh:
            for url, sha, size, path in urls:
                fh.write(f"{url}\t{sha}\t{size}\t{path}\n")
    if a.download:
        for url, sha, size, path in urls:
            dest = os.path.join(a.download, path)
            if os.path.exists(dest) and os.path.getsize(dest) == size:
                continue
            os.makedirs(os.path.dirname(dest), exist_ok=True)
            data = fetch(url)
            if hashlib.sha256(data).hexdigest() != sha:
                sys.exit(f"sources: {url}: SHA-256 mismatch")
            with open(dest + ".tmp", "wb") as fh:
                fh.write(data)
            os.replace(dest + ".tmp", dest)
    return 1 if missing else 0


if __name__ == "__main__":
    sys.exit(main())
