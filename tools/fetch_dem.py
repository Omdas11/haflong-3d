#!/usr/bin/env python3
"""Extract the Haflong bbox from Copernicus DEM GLO-30 into data/glo30.json.

Tiles (1x1 degree, 1 arcsec posting, point grid: postings sit on exact
arcsecond coordinates) are downloaded to /tmp (not the repo) from the
public AWS bucket; the bbox crosses lon 93.0 so both E092 and E093
tiles are needed:
  https://copernicus-dem-30m.s3.amazonaws.com/
    Copernicus_DSM_COG_10_N25_00_E09{2,3}_00_DEM/
    Copernicus_DSM_COG_10_N25_00_E09{2,3}_00_DEM.tif

Output data/glo30.json:
  {bbox: [S, W, N, E], lats: [...], lons: [...], elev: [[rows]],
   source, attribution, ...}
  lats ASCENDING (south to north; elev[0] is the southernmost row,
  same orientation as data/elevation.json), lons ascending
  (west to east). Elevations in metres, rounded to 0.1 m.
  Nodata (non-finite or <= -1000) is filled from neighbours and
  counted in "nodata_filled".

Needs rasterio (pip3 install --break-system-packages rasterio).

Licence: COP-DEM-GLO-30-F (free, worldwide). The terrain is adapted
data, so the required notice is the "produced using ..." string in
ATTRIBUTION below; see also the liability sentence.
"""

import json
import math
import urllib.request
from pathlib import Path

import numpy as np
import rasterio
from rasterio.windows import Window

ROOT = Path(__file__).resolve().parent.parent
S, W, N, E = 25.140, 92.995, 25.190, 93.040
STEP = 1.0 / 3600.0  # 1 arcsec
TILE_DIR = Path("/tmp")
TILES = ["E092", "E093"]
URL = ("https://copernicus-dem-30m.s3.amazonaws.com/"
       "Copernicus_DSM_COG_10_N25_00_{lon}_00_DEM/"
       "Copernicus_DSM_COG_10_N25_00_{lon}_00_DEM.tif")
ATTRIBUTION = (
    "produced using Copernicus WorldDEM-30 \u00a9 DLR e.V. 2010-2014 and "
    "\u00a9 Airbus Defence and Space GmbH 2014-2018 provided under "
    "COPERNICUS by the European Union and ESA; all rights reserved"
)
LIABILITY = (
    "The organisations in charge of the Copernicus programme by law or "
    "by delegation do not incur any liability for any use of the "
    "Copernicus WorldDEM-30"
)


def download(lon: str) -> Path:
    path = TILE_DIR / f"Copernicus_DSM_COG_10_N25_00_{lon}_00_DEM.tif"
    if path.exists() and path.stat().st_size > 1_000_000:
        # Verify it opens and is complete before trusting the cache.
        try:
            with rasterio.open(path) as ds:
                assert (ds.width, ds.height) == (3600, 3600)
            print(f"{path.name}: cached in /tmp")
            return path
        except Exception:
            print(f"{path.name}: cached copy unreadable, re-downloading")
    url = URL.format(lon=lon)
    for attempt in range(1, 4):
        print(f"downloading {url} (attempt {attempt}) ...")
        req = urllib.request.Request(
            url, headers={"User-Agent": "haflong-3d-data-fetch/1.0"})
        try:
            with urllib.request.urlopen(req, timeout=300) as resp, \
                    open(path, "wb") as fh:
                expected = int(resp.headers.get("Content-Length") or 0)
                while chunk := resp.read(1 << 20):
                    fh.write(chunk)
            if expected and path.stat().st_size != expected:
                raise IOError(f"short read: {path.stat().st_size} "
                              f"of {expected} bytes")
            with rasterio.open(path) as ds:
                assert (ds.width, ds.height) == (3600, 3600)
            return path
        except Exception as err:
            print(f"  failed: {err}")
            if attempt == 3:
                raise
    raise RuntimeError("unreachable")


def tile_window(ds, lats_desc, lons):
    """Read the sub-grid of one tile covering the requested postings.

    Point grid: posting (row, col) centre is
    lat = north - row/3600, lon = west + col/3600, where west/north
    are the CENTRE of posting (0, 0) -- the transform origin is the
    corner, half a posting further west/north (transform.c for E093
    is 92.999861..., centre of col 0 is exactly 93.0). Using the
    corner shifts the whole tile by one posting at the seam.
    Returns (array, row0, col0) in output-grid coordinates, or None
    if the tile covers no postings.
    """
    west = ds.transform.c + ds.transform.a / 2
    north = ds.transform.f + ds.transform.e / 2
    cols = [round((lon - west) * 3600) for lon in lons]
    rows = [round((north - lat) * 3600) for lat in lats_desc]
    keep_c = [i for i, c in enumerate(cols) if 0 <= c < ds.width]
    keep_r = [i for i, r in enumerate(rows) if 0 <= r < ds.height]
    if not keep_c or not keep_r:
        return None
    c0, c1 = cols[keep_c[0]], cols[keep_c[-1]]
    r0, r1 = rows[keep_r[0]], rows[keep_r[-1]]
    arr = ds.read(1, window=Window(c0, r0, c1 - c0 + 1, r1 - r0 + 1))
    assert arr.shape == (len(keep_r), len(keep_c)), (
        f"window {arr.shape} != kept postings "
        f"{(len(keep_r), len(keep_c))}: posting alignment bug")
    return arr, keep_r[0], keep_c[0]


def fill_nodata(grid: np.ndarray) -> int:
    """Fill nodata cells by iterative neighbour averaging. Returns count."""
    bad = ~np.isfinite(grid) | (grid <= -1000.0)
    count = int(bad.sum())
    if count == 0:
        return 0
    if count == grid.size:
        raise RuntimeError("entire DEM window is nodata")
    work = np.where(bad, np.nan, grid)
    while np.isnan(work).any():
        padded = np.pad(work, 1, constant_values=np.nan)
        neigh = np.stack([padded[:-2, 1:-1], padded[2:, 1:-1],
                          padded[1:-1, :-2], padded[1:-1, 2:]])
        with np.errstate(all="ignore"):
            fill = np.nanmean(neigh, axis=0)
        newly = np.isnan(work) & np.isfinite(fill)
        work = np.where(newly, fill, work)
    grid[:] = work
    return count


def main() -> None:
    n_rows = round((N - S) / STEP) + 1   # 181
    n_cols = round((E - W) / STEP) + 1   # 163
    lats_desc = [N - i * STEP for i in range(n_rows)]
    lons = [W + j * STEP for j in range(n_cols)]
    grid = np.full((n_rows, n_cols), np.nan, dtype=np.float64)
    for lon in TILES:
        path = download(lon)
        with rasterio.open(path) as ds:
            got = tile_window(ds, lats_desc, lons)
        if got is None:
            print(f"{lon}: covers no bbox postings (unexpected)")
            continue
        arr, r0, c0 = got
        grid[r0:r0 + arr.shape[0], c0:c0 + arr.shape[1]] = arr
        print(f"{lon}: filled rows {r0}..{r0 + arr.shape[0] - 1}, "
              f"cols {c0}..{c0 + arr.shape[1] - 1}")
    if np.isnan(grid).any():
        # Distinguish "no tile covered it" (bug) from tile nodata.
        missing = int(np.isnan(grid).sum())
        print(f"warning: {missing} cells not covered / nodata before fill")
    nodata = fill_nodata(grid)
    # Flip to ascending latitude (south first, like data/elevation.json).
    grid = grid[::-1]
    lats = lats_desc[::-1]
    out = {
        "bbox": [S, W, N, E],
        "lats": [round(v, 7) for v in lats],
        "lons": [round(v, 7) for v in lons],
        "elev": [[round(float(v), 1) for v in row] for row in grid],
        "lat_order": "ascending (south to north); elev[0] is southernmost row",
        "lon_order": "ascending (west to east)",
        "rows": n_rows,
        "cols": n_cols,
        "posting_arcsec": 1,
        "units": "metres",
        "nodata_filled": nodata,
        "source": ("Copernicus DEM GLO-30 (COP-DEM-GLO-30-F), tiles "
                   "Copernicus_DSM_COG_10_N25_00_E092_00_DEM and "
                   "Copernicus_DSM_COG_10_N25_00_E093_00_DEM via "
                   "copernicus-dem-30m.s3.amazonaws.com; DOI "
                   "https://doi.org/10.5270/ESA-c5d3d65"),
        "attribution": ATTRIBUTION,
        "liability_notice": LIABILITY,
    }
    dest = ROOT / "data" / "glo30.json"
    dest.write_text(json.dumps(out) + "\n", encoding="utf-8")
    flat = [v for row in out["elev"] for v in row]
    print(f"{dest}: {n_rows}x{n_cols} grid, elev {min(flat)}..{max(flat)} m, "
          f"nodata filled {nodata}, {dest.stat().st_size} bytes")


if __name__ == "__main__":
    main()
