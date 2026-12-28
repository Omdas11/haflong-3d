#!/usr/bin/env python3
"""Compare local NRSC Bhuvan CartoDEM GeoTIFF(s) with the raw GLO-30 samples."""
import argparse
import json
from pathlib import Path
import subprocess
import tempfile

import numpy as np

ROOT = Path(__file__).resolve().parents[1]


def compare(paths):
    glo = json.loads((ROOT / "data/glo30.json").read_text())
    lon, lat = map(np.asarray, (glo["lons"], glo["lats"]))
    ref = np.asarray(glo["elev"])
    dx, dy = np.diff(lon).mean()/2, np.diff(lat).mean()/2
    # GDAL takes pixel boundaries. The Copernicus arrays give sample centres.
    extent = [lon[0]-dx, lat[0]-dy, lon[-1]+dx, lat[-1]+dy]
    with tempfile.TemporaryDirectory() as folder:
        out = Path(folder) / "grid.xyz"
        subprocess.run(["gdalwarp", "-q", "-of", "XYZ", "-ot", "Float32",
                        "-t_srs", "EPSG:4326", "-te", *map(str, extent),
                        "-ts", str(len(lon)), str(len(lat)), "-r", "bilinear",
                        "-dstnodata", "-9999", *paths, out], check=True)
        # XYZ rows run north to south. The reference begins at the south.
        heights = np.loadtxt(out, usecols=2).reshape(ref.shape)[::-1]
    valid = np.isfinite(heights) & (heights != -9999)
    if not valid.any():
        raise ValueError("No valid CartoDEM samples in the Haflong map extent")
    delta = (heights-ref)[valid]
    return dict(samples=len(delta), total=ref.size, coverage_pct=round(100*valid.mean(), 2),
                median_difference_m=round(float(np.median(delta)), 2),
                mean_absolute_difference_m=round(float(np.abs(delta).mean()), 2),
                p95_absolute_difference_m=round(float(np.percentile(np.abs(delta),95)), 2))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("tiles", nargs="+", type=Path)
    args = parser.parse_args()
    print(json.dumps(compare([p.resolve(strict=True) for p in args.tiles]), indent=2))
