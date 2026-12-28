#!/usr/bin/env python3
"""Fetch OSM snapshots for Haflong 3D from the Overpass API.

Bbox (S, W, N, E): 25.140, 92.995, 25.190, 93.040
Centre: 25.1645049, 93.0175990 (Haflong town node).

Outputs (raw Overpass JSON, same shape as the previous snapshots:
{version, generator, osm3s, elements}):
  data/osm-highways.json  way[highway], `out geom;`
                          -> node id list + full geometry per way,
                             all tags kept (bridge/layer/name/ref/
                             width/surface/...).
  data/osm-water.json     water areas (natural=water,
                          waterway=riverbank, landuse=reservoir/basin)
                          as ways AND relations, plus
                          waterway=river/stream/canal ways, plus
                          leisure=pitch and natural=wood ways
                          (kept, may be unused). `out geom;`
                          -> ways carry nodes+geometry, relations
                             carry members with geometry.
  data/osm-pois.json      named nodes/ways/relations: place, amenity,
                          tourism, leisure, railway=station, shop,
                          office, building; plus natural, man_made,
                          healthcare, telecom so legacy POIs from the
                          previous snapshot (named lakes, Hanging
                          Bridge, PHE reservoir, Urban Health Centre,
                          Telephone Exchange) are not lost.
                          highway/waterway ways are excluded (they
                          live in the other two files). `out center;`
                          -> nodes carry lat/lon, ways/relations carry
                             a center, matching the previous file.

Stdlib only. Each query POSTs to overpass-api.de; on failure
(timeout, HTTP error, rate limit) it retries once against the
overpass.kumi.systems mirror. A failed query leaves the existing
file untouched and makes the script exit non-zero.

OSM data is (c) OpenStreetMap contributors, ODbL.
"""

import json
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "data"

S, W, N, E = 25.140, 92.995, 25.190, 93.040
BBOX = f"{S},{W},{N},{E}"  # Overpass bbox order: south,west,north,east

ENDPOINTS = [
    "https://overpass-api.de/api/interpreter",
    "https://overpass.kumi.systems/api/interpreter",  # mirror, retry only
]
USER_AGENT = (
    "haflong-3d-data-fetch/1.0 "
    "(+https://github.com/Omdas11/haflong-3d; OSM snapshot for 3D town model)"
)
TIMEOUT_S = 180

HEADER = f"[out:json][timeout:{TIMEOUT_S}][bbox:{BBOX}];\n"

QUERIES = {
    "osm-buildings.json": HEADER + """
(way["building"]["building"!="no"];relation["building"]["building"!="no"];);
out geom;
""",
    "osm-highways.json": HEADER + """
way["highway"];
out geom;
""",
    "osm-water.json": HEADER + """
(
  way["natural"="water"];
  relation["natural"="water"];
  way["waterway"="riverbank"];
  relation["waterway"="riverbank"];
  way["landuse"~"^(reservoir|basin)$"];
  relation["landuse"~"^(reservoir|basin)$"];
  way["waterway"~"^(river|stream|canal)$"];
  way["leisure"="pitch"];
  way["natural"="wood"];
);
out geom;
""",
    "osm-pois.json": HEADER + """
(
  nwr["name"]["place"][!"highway"][!"waterway"];
  nwr["name"]["amenity"][!"highway"][!"waterway"];
  nwr["name"]["tourism"][!"highway"][!"waterway"];
  nwr["name"]["leisure"][!"highway"][!"waterway"];
  nwr["name"]["railway"="station"][!"highway"][!"waterway"];
  nwr["name"]["shop"][!"highway"][!"waterway"];
  nwr["name"]["office"][!"highway"][!"waterway"];
  nwr["name"]["building"][!"highway"][!"waterway"];
  nwr["name"]["natural"][!"highway"][!"waterway"];
  nwr["name"]["man_made"][!"highway"][!"waterway"];
  nwr["name"]["healthcare"][!"highway"][!"waterway"];
  nwr["name"]["telecom"][!"highway"][!"waterway"];
);
out center;
""",
}


def fetch(query: str) -> dict:
    """POST one Overpass QL query; retry once on the mirror endpoint."""
    last_err = None
    for i, url in enumerate(ENDPOINTS):
        req = urllib.request.Request(
            url,
            data=urllib.parse.urlencode({"data": query}).encode(),
            headers={"User-Agent": USER_AGENT},
            method="POST",
        )
        try:
            with urllib.request.urlopen(req, timeout=TIMEOUT_S) as resp:
                payload = json.loads(resp.read().decode("utf-8"))
        except (urllib.error.URLError, TimeoutError, ValueError) as err:
            last_err = err
            print(f"  {url} failed: {err}", file=sys.stderr)
            if i + 1 < len(ENDPOINTS):
                print("  retrying once on mirror...", file=sys.stderr)
                time.sleep(5)
            continue
        if not isinstance(payload.get("elements"), list):
            raise RuntimeError(f"unexpected Overpass payload from {url}: "
                               f"{str(payload)[:200]}")
        # Overpass can return HTTP 200 with a remark on timeout/OOM and
        # partial elements; treat that as failure rather than saving it.
        remark = payload.get("remark", "")
        if remark:
            last_err = RuntimeError(f"Overpass remark: {remark}")
            print(f"  {url}: {last_err}", file=sys.stderr)
            if i + 1 < len(ENDPOINTS):
                time.sleep(5)
            continue
        print(f"  via {url}")
        return payload
    raise RuntimeError(f"all Overpass endpoints failed: {last_err}")


def main() -> int:
    DATA.mkdir(exist_ok=True)
    failures = 0
    for i, (filename, query) in enumerate(QUERIES.items()):
        if i:
            time.sleep(2)  # be polite between queries
        print(f"{filename}: querying bbox {BBOX} ...")
        try:
            payload = fetch(query)
        except RuntimeError as err:
            print(f"{filename}: FAILED, existing file left untouched: {err}",
                  file=sys.stderr)
            failures += 1
            continue
        out = DATA / filename
        tmp = out.with_suffix(".json.tmp")
        tmp.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n",
                       encoding="utf-8")
        tmp.replace(out)  # atomic-ish: never leave a half-written snapshot
        els = payload["elements"]
        kinds = {}
        for el in els:
            kinds[el["type"]] = kinds.get(el["type"], 0) + 1
        print(f"{filename}: {len(els)} elements {kinds}, "
              f"{out.stat().st_size} bytes, "
              f"osm_base={payload.get('osm3s', {}).get('timestamp_osm_base')}")
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
