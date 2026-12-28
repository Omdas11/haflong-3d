#!/usr/bin/env python3
"""Fetch Esri World Imagery tiles (z16) for the Haflong bbox, stitch + crop
to site/satellite.jpg. Attribution: Esri, Maxar, Earthstar Geographics.
The generated image is not committed to git; run this once after cloning."""
import math, urllib.request, io, os, concurrent.futures
from PIL import Image

S, W, N, E = 25.140, 92.995, 25.190, 93.040
Z = 16
ROOT = os.path.dirname(os.path.abspath(__file__))


def px(lat, lon):
    n = 2 ** Z
    x = (lon + 180) / 360 * n * 256
    y = (1 - math.log(math.tan(math.radians(lat)) + 1 / math.cos(math.radians(lat))) / math.pi) / 2 * n * 256
    return x, y


def fetch(tx, ty):
    url = f'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{Z}/{ty}/{tx}'
    req = urllib.request.Request(url, headers={'User-Agent': 'Haflong3D-prototype'})
    return tx, ty, urllib.request.urlopen(req, timeout=30).read()


def main():
    x0, y1 = px(S, W); x1, y0 = px(N, E)
    tx0, tx1 = int(x0 // 256), int(x1 // 256)
    ty0, ty1 = int(y0 // 256), int(y1 // 256)
    canvas = Image.new('RGB', ((tx1 - tx0 + 1) * 256, (ty1 - ty0 + 1) * 256))
    jobs = [(tx, ty) for tx in range(tx0, tx1 + 1) for ty in range(ty0, ty1 + 1)]
    print(f'downloading {len(jobs)} tiles at z{Z}...')
    with concurrent.futures.ThreadPoolExecutor(max_workers=8) as ex:
        for tx, ty, raw in ex.map(lambda j: fetch(*j), jobs):
            canvas.paste(Image.open(io.BytesIO(raw)).convert('RGB'),
                         ((tx - tx0) * 256, (ty - ty0) * 256))
    crop = canvas.crop((round(x0 - tx0 * 256), round(y0 - ty0 * 256),
                        round(x1 - tx0 * 256), round(y1 - ty0 * 256)))
    os.makedirs(f'{ROOT}/site', exist_ok=True)
    out = f'{ROOT}/site/satellite.jpg'
    crop.save(out, quality=84, optimize=True)
    print(out, crop.size, os.path.getsize(out), 'bytes')


if __name__ == '__main__':
    main()
