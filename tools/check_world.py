#!/usr/bin/env python3
"""Automated Phase 1 check: no road surface below terrain.

Samples every road point (centre + both edges) from site/data/world.json
against the baked heightfield site/data/height.bin.gz, using the same
triangle interpolation as the client (cell a=(i,j) b=(i+1,j) c=(i,j+1)
d=(i+1,j+1), triangles a-b-d and a-d-c). Bridge decks are excluded
(they are supposed to be above ground) but their clearance is reported.
Exit code 1 if any non-bridge sample is below terrain by > 0.02 m.
"""
import gzip, json, math, os, sys
import numpy as np

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
world = json.load(open(f'{ROOT}/site/data/world.json'))
g = world['meta']['grid']
raw = gzip.open(f'{ROOT}/site/data/height.bin.gz', 'rb').read()
q = np.frombuffer(raw, dtype='<i2').astype(np.float64).reshape(g['nz'], g['nx'])
if g.get('encoding') == 'row-delta-i16':
    q = np.cumsum(q, axis=1)
H = q * g['heightScale'] + g['heightBase']
assert H.shape == (g['nz'], g['nx']), H.shape

def height_at(x, z):
    fx = min(max((x - g['x0']) / g['dx'], 0), g['nx'] - 1.001)
    fz = min(max((z - g['z0']) / g['dx'], 0), g['nz'] - 1.001)
    i, j = int(fx), int(fz); tx, tz = fx - i, fz - j
    a, b = H[j, i], H[j, i+1]
    c, d = H[j+1, i], H[j+1, i+1]
    if tz <= tx:      # triangle a-b-d
        return a + (b - a) * tx + (d - b) * tz
    else:             # triangle a-d-c
        return a + (d - c) * tx + (c - a) * tz

samples = below = 0
worst = 1e9; worst_info = None
bridge_samples = 0; bridge_min_clear = 1e9
for r in world['roads']:
    pts = r['pts']; hw = r['width'] / 2
    for i, (x, z, h) in enumerate(pts):
        # direction for edge offsets
        if i < len(pts) - 1:
            dx, dz = pts[i+1][0]-x, pts[i+1][1]-z
        else:
            dx, dz = x-pts[i-1][0], z-pts[i-1][1]
        L = math.hypot(dx, dz) or 1
        nx_, nz_ = -dz/L, dx/L
        for off in (0.0, -hw, hw):
            sx, sz = x + nx_*off, z + nz_*off
            clear = (h + 0.06) - height_at(sx, sz)   # ribbon sits at h+0.06
            if r['bridge']:
                if 0.2*len(pts) <= i <= 0.8*len(pts):  # mid-span, not approach taper
                    bridge_samples += 1
                    bridge_min_clear = min(bridge_min_clear, clear)
            else:
                samples += 1
                if clear < -0.02: below += 1
                if clear < worst:
                    worst = clear
                    worst_info = (r['id'], r['type'], round(sx, 1), round(sz, 1), round(clear, 3))

print(f'non-bridge road samples: {samples}, below terrain (>0.02 m): {below} '
      f'({100*below/max(samples,1):.3f}%)')
print(f'worst clearance: {worst:.3f} m at way/type/x/z/clear = {worst_info}')
print(f'bridge deck samples: {bridge_samples}, min deck clearance above ground: '
      f'{bridge_min_clear:.2f} m')
# water sanity: bed below level inside polygons (sample polygon centroid area points)
for w in world['water']:
    poly = w['poly']
    xs_ = [p[0] for p in poly]; zs_ = [p[1] for p in poly]
    inside = deep = 0; worst_bed = -1e9
    x = min(xs_)
    while x <= max(xs_):
        z = min(zs_)
        while z <= max(zs_):
            # point in poly
            ins = False; j = len(poly)-1
            for i in range(len(poly)):
                xi, zi = poly[i]; xj, zj = poly[j]
                if ((zi > z) != (zj > z)) and (x < (xj-xi)*(z-zi)/(zj-zi)+xi): ins = not ins
                j = i
            if ins:
                inside += 1
                th = height_at(x, z); worst_bed = max(worst_bed, th)
                if th < w['level'] - 0.3: deep += 1
            z += 4
        x += 4
    print(f"water {w['name'] or '(unnamed)'} level {w['level']} m, inside samples {inside}, "
          f"bed below level-0.3: {100*deep/max(inside,1):.0f}%, highest bed point {worst_bed:.1f} m")
sys.exit(1 if below else 0)
