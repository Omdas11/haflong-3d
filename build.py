#!/usr/bin/env python3
"""Haflong 3D Phase 1 bake.

Inputs : data/osm-highways.json, data/osm-water.json, data/osm-pois.json,
         data/glo30.json (Copernicus GLO-30), data/overrides.json
Outputs: site/data/world.json + site/data/height.bin.gz, and assembles site/
         from index.html + src/ + lib/.

Bake: 4 m heightfield from GLO-30 (spike-filtered), road height profiles
smoothed along length with one shared height per junction node, terrain
cut/fill to road profile with 9 m shoulder blend, lake beds and river
channels carved, bridges kept as decks above ground.
1 unit = 1 metre. x east, z south, origin 25.1645049, 93.0175990.
"""
import collections, gzip, json, math, os, shutil, struct, sys
import numpy as np
import subprocess
import hashlib
from pathlib import Path

ROOT = os.path.dirname(os.path.abspath(__file__))
S, W, N, E = 25.140, 92.995, 25.190, 93.040
LAT0, LON0 = 25.1645049, 93.0175990
MX = 111320 * math.cos(math.radians(LAT0))
MZ = 110574.0
DX = 4.0                      # heightfield spacing, metres
SHOULDER = 9.0                # road cut/fill blend width
ROAD_DROP = 0.2              # carved terrain sits this far below road surface

def proj(lat, lon):
    return ((lon - LON0) * MX, -(lat - LAT0) * MZ)

overrides = json.load(open(f'{ROOT}/data/overrides.json')).get('overrides', {})
def ov(kind, oid):
    return overrides.get(f'{kind}/{oid}', {})

# ---------------------------------------------------------------- DEM base
glo = json.load(open(f'{ROOT}/data/glo30.json'))
glats = np.array(glo['lats']); glons = np.array(glo['lons'])
gelev = np.array(glo['elev'], dtype=np.float64)   # [lat asc][lon asc]
# DSM spike filter on the native 30 m grid (buildings/canopy sit above ground)
_pad = np.pad(gelev, 1, mode='edge')
_med = np.median(np.stack([_pad[dy:dy+gelev.shape[0], dx:dx+gelev.shape[1]]
                           for dy in range(3) for dx in range(3)]), axis=0)
print(f'DSM spike filter (native grid): capped {int((gelev > _med + 7).sum())} cells, '
      f'filled {int((gelev < _med - 10).sum())} pits')
gelev = np.minimum(gelev, _med + 7); gelev = np.maximum(gelev, _med - 10)

def dem_at(lat, lon):
    fy = np.clip((lat - glats[0]) / (glats[-1] - glats[0]) * (len(glats) - 1), 0, len(glats) - 1.001)
    fx = np.clip((lon - glons[0]) / (glons[-1] - glons[0]) * (len(glons) - 1), 0, len(glons) - 1.001)
    y0, x0 = int(fy), int(fx); ty, tx = fy - y0, fx - x0
    return float(gelev[y0, x0] * (1-tx) * (1-ty) + gelev[y0, x0+1] * tx * (1-ty)
                 + gelev[y0+1, x0] * (1-tx) * ty + gelev[y0+1, x0+1] * tx * ty)

def dem_at_xy(x, z):
    return dem_at(LAT0 - z / MZ, LON0 + x / MX)

x_min, x_max = (W - LON0) * MX, (E - LON0) * MX
z_min, z_max = -(N - LAT0) * MZ, -(S - LAT0) * MZ
X0 = math.floor(x_min / DX) * DX; Z0 = math.floor(z_min / DX) * DX
NX = int(math.ceil((x_max - X0) / DX)) + 1
NZ = int(math.ceil((z_max - Z0) / DX)) + 1
print(f'heightfield {NX}x{NZ} @ {DX} m = {NX*NZ} samples, '
      f'x {X0:.0f}..{X0+(NX-1)*DX:.0f} z {Z0:.0f}..{Z0+(NZ-1)*DX:.0f}')

xs = X0 + np.arange(NX) * DX; zs = Z0 + np.arange(NZ) * DX
lons_g = LON0 + xs / MX; lats_g = LAT0 - zs / MZ
fx = np.clip((lons_g - glons[0]) / (glons[-1] - glons[0]) * (len(glons) - 1), 0, len(glons) - 1.001)
fy = np.clip((lats_g - glats[0]) / (glats[-1] - glats[0]) * (len(glats) - 1), 0, len(glats) - 1.001)
ix = fx.astype(int); iy = fy.astype(int); tx = fx - ix; ty = fy - iy
# rows are z (north first, lat descending); gelev rows lat ascending
H = (gelev[np.ix_(iy, ix)] * (1-tx)[None, :] * (1-ty)[:, None]
     + gelev[np.ix_(iy, ix+1)] * tx[None, :] * (1-ty)[:, None]
     + gelev[np.ix_(iy+1, ix)] * (1-tx)[None, :] * ty[:, None]
     + gelev[np.ix_(iy+1, ix+1)] * tx[None, :] * ty[:, None])

for _ in range(2):  # light smoothing of 30 m posting facets
    H = (np.pad(H, ((0,0),(1,1)), mode='edge')[:, :-2] + 2*H
         + np.pad(H, ((0,0),(1,1)), mode='edge')[:, 2:]) / 4
    H = (np.pad(H, ((1,1),(0,0)), mode='edge')[:-2] + 2*H
         + np.pad(H, ((1,1),(0,0)), mode='edge')[2:]) / 4
base = H.copy()
print(f'base terrain {base.min():.1f}..{base.max():.1f} m')

def base_at(x, z):
    fx = min(max((x - X0) / DX, 0), NX - 1.001); fz = min(max((z - Z0) / DX, 0), NZ - 1.001)
    ix, iz = int(fx), int(fz); tx, tz = fx - ix, fz - iz
    return float(base[iz, ix]*(1-tx)*(1-tz) + base[iz, ix+1]*tx*(1-tz)
                 + base[iz+1, ix]*(1-tx)*tz + base[iz+1, ix+1]*tx*tz)

# ------------------------------------------------------------------- roads
WIDTH = {'trunk': 10, 'primary': 9, 'secondary': 8, 'tertiary': 7,
         'unclassified': 6, 'residential': 5.5, 'living_street': 5, 'service': 4,
         'track': 3, 'path': 1.8, 'footway': 1.6, 'steps': 2, 'old_rail_trail': 3}

def clip_segment(a, b):
    x1, y1 = a[1], a[0]; x2, y2 = b[1], b[0]
    dx, dy = x2 - x1, y2 - y1; t0, t1 = 0.0, 1.0
    for p, q in [(-dx, x1-W), (dx, E-x1), (-dy, y1-S), (dy, N-y1)]:
        if p == 0:
            if q < 0: return None
        else:
            r = q / p
            if p < 0:
                if r > t1: return None
                t0 = max(t0, r)
            else:
                if r < t0: return None
                t1 = min(t1, r)
    return t0, t1

def resample(verts, step=5.0):
    """verts: [(x,z,node_id|None)] -> densified list keeping original vertices."""
    out = [verts[0]]
    for i in range(len(verts) - 1):
        a, b = verts[i], verts[i+1]
        d = math.hypot(b[0]-a[0], b[1]-a[1])
        n = int(d // step)
        for k in range(1, n + 1):
            t = k * step / d if d else 0
            if t < 0.999:
                out.append((a[0] + (b[0]-a[0])*t, a[1] + (b[1]-a[1])*t, None))
        out.append(b)
    # drop near-duplicates (keep node ids)
    clean = [out[0]]
    for p in out[1:]:
        if math.hypot(p[0]-clean[-1][0], p[1]-clean[-1][1]) < 0.8 and p[2] is None:
            continue
        clean.append(p)
    return clean

roads = []
for e in json.load(open(f'{ROOT}/data/osm-highways.json'))['elements']:
    tags = e.get('tags', {}); o = ov('way', e['id'])
    if o.get('hidden'): continue
    typ = tags.get('highway', 'unclassified')
    name = o.get('name', tags.get('name', ''))
    if 'Lumding - Silchar MG Line' in name: typ = 'old_rail_trail'
    geom = e.get('geometry', []); nodes = e.get('nodes', [])
    # clip into sub-polylines, preserving node ids where the vertex survives
    lines, cur = [], []
    for i in range(len(geom) - 1):
        a = (geom[i]['lat'], geom[i]['lon']); b = (geom[i+1]['lat'], geom[i+1]['lon'])
        c = clip_segment(a, b)
        if c is None:
            if len(cur) > 1: lines.append(cur)
            cur = []; continue
        t0, t1 = c
        pa = (a[0] + (b[0]-a[0])*t0, a[1] + (b[1]-a[1])*t0, nodes[i] if t0 == 0 and i < len(nodes) else None)
        pb = (a[0] + (b[0]-a[0])*t1, a[1] + (b[1]-a[1])*t1,
              nodes[i+1] if t1 == 1 and i+1 < len(nodes) else None)
        if not cur: cur = [pa, pb]
        elif abs(cur[-1][0]-pa[0]) < 1e-9 and abs(cur[-1][1]-pa[1]) < 1e-9: cur.append(pb)
        else:
            if len(cur) > 1: lines.append(cur)
            cur = [pa, pb]
    if len(cur) > 1: lines.append(cur)
    for line in lines:
        verts = [(*proj(lat, lon), nid) for lat, lon, nid in line]
        pts = resample(verts)
        length = sum(math.hypot(pts[i+1][0]-pts[i][0], pts[i+1][1]-pts[i][1])
                     for i in range(len(pts)-1))
        if length < 3 or len(pts) < 2: continue
        width = float(o.get('width', tags.get('width', WIDTH.get(typ, 5))))
        roads.append({
            'id': e['id'], 'type': typ, 'name': name, 'ref': tags.get('ref', ''),
            'bridge': bool(tags.get('bridge')) and tags.get('bridge') != 'no',
            'layer': int(tags.get('layer', 0) or 0), 'width': width,
            'surface': o.get('surface', tags.get('surface', '')),
            'bridge_extra': float(o.get('bridgeHeight', 0)),
            'pts': pts, 'length': length,
            'h': np.array([base_at(p[0], p[1]) for p in pts]),
        })

stats = collections.Counter(); lengths = collections.Counter()
for r in roads:
    stats[r['type']] += 1; lengths[r['type']] += r['length']
print(f"road pieces {len(roads)}, total {sum(lengths.values())/1000:.2f} km, "
      f"bridges {sum(1 for r in roads if r['bridge'])}")
for k in sorted(stats): print(f'  {k}: {stats[k]} pieces, {lengths[k]/1000:.2f} km')

# ---- profile smoothing + grade limit + shared junction heights
def smooth_profile(r):
    h = r['h'].copy(); pts = r['pts']
    if len(h) >= 5:  # median despike
        h = np.array([np.median(h[max(0,i-2):i+3]) for i in range(len(h))])
    for _ in range(3):  # gaussian-ish, sigma ~ 2 points (~10 m)
        k = np.array([1, 4, 6, 4, 1], float); k /= k.sum()
        h = np.convolve(np.pad(h, 2, mode='edge'), k, mode='valid')
    max_grade = 0.8 if r['type'] in ('steps', 'path', 'footway') else 0.38
    for _ in range(2):
        for i in range(1, len(h)):
            d = math.hypot(pts[i][0]-pts[i-1][0], pts[i][1]-pts[i-1][1])
            h[i] = min(max(h[i], h[i-1] - max_grade*d), h[i-1] + max_grade*d)
        for i in range(len(h)-2, -1, -1):
            d = math.hypot(pts[i+1][0]-pts[i][0], pts[i+1][1]-pts[i][1])
            h[i] = min(max(h[i], h[i+1] - max_grade*d), h[i+1] + max_grade*d)
    r['h'] = h

for r in roads: smooth_profile(r)

node_occ = collections.defaultdict(list)
for ri, r in enumerate(roads):
    for pi, p in enumerate(r['pts']):
        if p[2] is not None: node_occ[p[2]].append((ri, pi))
junctions = {n: occ for n, occ in node_occ.items() if len(occ) > 1}
print(f'junction nodes shared by 2+ road pieces: {len(junctions)}')

for _ in range(3):
    node_h = {n: float(np.median([roads[ri]['h'][pi] for ri, pi in occ]))
              for n, occ in junctions.items()}
    for r in roads:
        anchors = [(pi, node_h[p[2]] - r['h'][pi]) for pi, p in enumerate(r['pts'])
                   if p[2] in node_h]
        if not anchors: continue
        corr = np.zeros(len(r['pts']))
        # distance along road for decay/interpolation
        dist = np.zeros(len(r['pts']))
        for i in range(1, len(dist)):
            dist[i] = dist[i-1] + math.hypot(r['pts'][i][0]-r['pts'][i-1][0],
                                             r['pts'][i][1]-r['pts'][i-1][1])
        ad = [dist[pi] for pi, _ in anchors]; ac = [c for _, c in anchors]
        for i in range(len(corr)):
            if dist[i] <= ad[0]:
                corr[i] = ac[0] * max(0.0, 1 - (ad[0]-dist[i]) / 60)
            elif dist[i] >= ad[-1]:
                corr[i] = ac[-1] * max(0.0, 1 - (dist[i]-ad[-1]) / 60)
            else:
                corr[i] = float(np.interp(dist[i], ad, ac))
        r['h'] = r['h'] + corr
# verify junction agreement
worst_j = 0.0
for n, occ in junctions.items():
    hs = [roads[ri]['h'][pi] for ri, pi in occ]
    worst_j = max(worst_j, max(hs) - min(hs))
print(f'worst junction height disagreement after anchoring: {worst_j:.3f} m')

# bridges: deck above ground, tapered to profile at the ends
for r in roads:
    if not r['bridge']: continue
    ground = np.array([base_at(p[0], p[1]) for p in r['pts']])
    deck = np.maximum(r['h'], ground + 1.5) + r['bridge_extra']
    if len(deck) >= 5:
        k = np.array([1, 4, 6, 4, 1], float); k /= k.sum()
        deck = np.convolve(np.pad(deck, 2, mode='edge'), k, mode='valid')
        deck = np.maximum(deck, ground + 1.0)
    n = len(deck)
    for i in range(n):  # taper first/last 15 m to approach profile
        d_end = min(i, n-1-i) * 5.0
        t = min(1.0, d_end / 15.0)
        deck[i] = r['h'][i] * (1-t) + deck[i] * t
    for i, point in enumerate(r['pts']):
        if point[2] in node_h:
            deck[i] = node_h[point[2]]
    r['h'] = deck

# ------------------------------------------------------------------- water
def earclip(poly):
    """Simple ear clipping, poly = [(x,z)] without repeated last point."""
    pts = list(poly)
    area = sum(pts[i][0]*pts[(i+1) % len(pts)][1] - pts[(i+1) % len(pts)][0]*pts[i][1]
               for i in range(len(pts)))
    if area < 0: pts.reverse()
    def cross(a, b, c):
        return (b[0]-a[0])*(c[1]-a[1]) - (b[1]-a[1])*(c[0]-a[0])
    def in_tri(p, a, b, c):
        return cross(a, b, p) >= 0 and cross(b, c, p) >= 0 and cross(c, a, p) >= 0
    idx = list(range(len(pts))); tris = []; guard = 0
    while len(idx) > 3 and guard < 100000:
        guard += 1; clipped = False
        for k in range(len(idx)):
            i0, i1, i2 = idx[k-1], idx[k], idx[(k+1) % len(idx)]
            a, b, c = pts[i0], pts[i1], pts[i2]
            if cross(a, b, c) <= 0: continue
            if any(in_tri(pts[j], a, b, c) for j in idx if j not in (i0, i1, i2)):
                continue
            tris += [a, b, c]; del idx[k]; clipped = True; break
        if not clipped: break
    if len(idx) == 3:
        tris += [pts[idx[0]], pts[idx[1]], pts[idx[2]]]
    return tris

water, rivers = [], []
for e in json.load(open(f'{ROOT}/data/osm-water.json'))['elements']:
    t = e.get('tags', {}); o = ov(e['type'], e['id'])
    if o.get('hidden'): continue
    geom = e.get('geometry', [])
    if t.get('waterway') in ('river', 'stream', 'canal') and len(geom) > 1:
        # Clip each segment separately. Joining retained vertices across a
        # trip outside the bbox would create a fictitious channel.
        lines = []
        for i, (a, b) in enumerate(zip(geom, geom[1:])):
            start, end = (a['lat'], a['lon']), (b['lat'], b['lon'])
            clip = clip_segment(start, end)
            if clip is None: continue
            def point(t):
                loc = [v + t*(w-v) for v,w in zip(start, end)]
                nid = e['nodes'][i+int(t)] if t in (0,1) else None
                return (*proj(*loc), nid)
            u, v = map(point, clip)
            if not lines or lines[-1][-1] != u: lines.append([u])
            lines[-1].append(v)
        for line in lines:
            pts = resample(line, 6.0)
            if len(pts) < 2: continue
            width = float(o.get('width', t.get('width', 12 if t['waterway'] == 'river' else 4)))
            r = {'id': e['id'], 'name': o.get('name', t.get('name', '')), 'width': width,
                 'pts': pts, 'h': np.array([base_at(p[0], p[1]) for p in pts])}
            # smooth + gentle grade limit (channel must not climb steeply)
            for _ in range(3):
                k = np.array([1, 4, 6, 4, 1], float); k /= k.sum()
                r['h'] = np.convolve(np.pad(r['h'], 2, mode='edge'), k, mode='valid')
            rivers.append(r)
    elif (t.get('natural') == 'water' or t.get('waterway') == 'riverbank'
          or t.get('landuse') in ('reservoir', 'basin')):
        if e['type'] == 'relation' or len(geom)<4 or geom[0] != geom[-1]:
            raise ValueError(f"Review water rings before baking {e['type']}/{e['id']}")

        poly = [proj(g['lat'], g['lon']) for g in geom]
        if poly[0] == poly[-1]: poly = poly[:-1]
        shore = sorted(base_at(x, z) for x, z in poly)
        level = shore[max(0, int(len(shore) * 0.20))] + 0.2
        water.append({'id': e['id'], 'name': o.get('name', t.get('name', '')),
                      'nodes': e['nodes'][:-1], 'level': round(float(level), 2), 'poly': poly,
                      'shore_min': round(shore[0], 1), 'shore_p50': round(shore[len(shore)//2], 1)})
# OSM waterways run downstream. Pool adjacent violations to fit the
# closest non-increasing profile, then propagate shared confluence levels.
joins = collections.defaultdict(list)
for river in rivers:
    pools = []
    for h in river['h']:
        pools.append((h, 1))
        while len(pools)>1 and pools[-2][0] < pools[-1][0]:
            y,n = pools.pop()
            x,m = pools.pop()
            pools.append(((x*m+y*n)/(m+n), m+n))
    river['h'] = np.repeat(*zip(*pools))
    for i, (_, _, node) in enumerate(river['pts']):
        if node is not None: joins[node].append((river['h'], i))
for _ in range(len(rivers)+1):
    for group in joins.values():
        if len(group)<2: continue
        level = min(h[i] for h,i in group)
        for h,i in group: h[i] = level
    for river in rivers: np.minimum.accumulate(river['h'], out=river['h'])
print(f'water polygons {len(water)}, river/stream pieces {len(rivers)}')
for w_ in water:
    print(f"  water {w_['name'] or '(unnamed)'} id={w_['id']} level {w_['level']} m "
          f"(shore min {w_['shore_min']}, median {w_['shore_p50']})")

# ------------------------------------------------------------- terrain bake
def stamp_segments(acc_w, acc_t, acc_max, segs):
    """segs: (ax,az,ha,bx,bz,hb,halfwidth,blend). Weighted target accumulation."""
    for ax, az, ha, bx, bz, hb, hw, blend in segs:
        reach = hw + blend
        i0 = max(0, int((min(ax, bx)-reach-X0)//DX)); i1 = min(NX-1, int((max(ax, bx)+reach-X0)//DX)+1)
        j0 = max(0, int((min(az, bz)-reach-Z0)//DX)); j1 = min(NZ-1, int((max(az, bz)+reach-Z0)//DX)+1)
        if i1 < i0 or j1 < j0: continue
        gx = xs[i0:i1+1][None, :]; gz = zs[j0:j1+1][:, None]
        dx, dz = bx-ax, bz-az; L2 = dx*dx + dz*dz
        tt = 0 if L2 == 0 else np.clip(((gx-ax)*dx + (gz-az)*dz) / L2, 0, 1)
        px, pz = ax + tt*dx, az + tt*dz
        d = np.hypot(gx-px, gz-pz)
        w = np.clip((reach - d) / blend, 0, 1)
        w = w * w * (3 - 2*w)                      # smoothstep
        w = np.where(d <= hw + 2.5, 1.0, w)
        target = ha + (hb-ha) * tt
        acc_w[j0:j1+1, i0:i1+1] += w*w
        acc_t[j0:j1+1, i0:i1+1] += w*w*target
        acc_max[j0:j1+1, i0:i1+1] = np.maximum(acc_max[j0:j1+1, i0:i1+1], w)

def apply_stamps(H, acc_w, acc_t, acc_max):
    mask = acc_w > 1e-6
    avg = np.where(mask, acc_t / np.maximum(acc_w, 1e-9), H)
    blend = np.clip(acc_max * 1.15, 0, 1)
    return np.where(mask, H*(1-blend) + avg*blend, H)

# 1) water: lake beds + river channels
acc_w = np.zeros_like(H); acc_t = np.zeros_like(H); acc_max = np.zeros_like(H)
segs = []
for rv in rivers:
    for i in range(len(rv['pts'])-1):
        a, b = rv['pts'][i], rv['pts'][i+1]
        segs.append((a[0], a[1], rv['h'][i]-0.6, b[0], b[1], rv['h'][i+1]-0.6,
                     rv['width']/2, 8.0))
stamp_segments(acc_w, acc_t, acc_max, segs)
for w_ in water:  # lake bed: stamp polygon boundary inward via segment stamps
    poly = w_['poly']; bed = w_['level'] - 1.6
    # fill interior: stamp a grid of interior points as zero-length segments
    px = [p[0] for p in poly]; pz = [p[1] for p in poly]
    i0 = max(0, int((min(px)-X0)//DX)); i1 = min(NX-1, int((max(px)-X0)//DX)+1)
    j0 = max(0, int((min(pz)-Z0)//DX)); j1 = min(NZ-1, int((max(pz)-Z0)//DX)+1)
    gx = xs[i0:i1+1][None, :] * np.ones((j1-j0+1, 1))
    gz = zs[j0:j1+1][:, None] * np.ones((1, i1-i0+1))
    inside = np.zeros(gx.shape, bool)
    for k in range(len(poly)):
        x1, z1 = poly[k]; x2, z2 = poly[(k+1) % len(poly)]
        cond = ((z1 > gz) != (z2 > gz))
        xint = np.where(cond, (x2-x1) * (gz-z1) / (z2-z1 if z2 != z1 else 1e-9) + x1, 0)
        inside ^= cond & (gx < xint)
    # distance to boundary for shore blend
    dmin = np.full(gx.shape, 1e9)
    for k in range(len(poly)):
        ax, az = poly[k]; bx, bz = poly[(k+1) % len(poly)]
        dx, dz = bx-ax, bz-az; L2 = dx*dx + dz*dz
        tt = 0 if L2 == 0 else np.clip(((gx-ax)*dx + (gz-az)*dz) / L2, 0, 1)
        dmin = np.minimum(dmin, np.hypot(gx-(ax+tt*dx), gz-(az+tt*dz)))
    wgt = np.where(inside, np.clip(dmin / 10.0, 0, 1), 0)
    wgt = wgt*wgt*(3-2*wgt)
    acc_w[j0:j1+1, i0:i1+1] += wgt*wgt
    acc_t[j0:j1+1, i0:i1+1] += wgt*wgt*bed
    acc_max[j0:j1+1, i0:i1+1] = np.maximum(acc_max[j0:j1+1, i0:i1+1], wgt)
H = apply_stamps(H, acc_w, acc_t, acc_max)

# Protect bridge approaches from the fitted water surface. Propagate minimum
# heights along connected ways with a distance-based slope bound so raising
# an endpoint cannot introduce a vertical step in the adjoining street.
import heapq
edges = collections.defaultdict(list)
levels = {}
locations = {}
for ri, road in enumerate(roads):
    for i,(x,z,nid) in enumerate(road['pts']):
        key = (nid,0) if nid is not None else (-ri-1,i)
        locations[key] = (x,z)
        h = road['h'][i]
        if road['bridge']:
            for body in water:
                if min(math.hypot(x-a,z-b) for a,b in body['poly']) < 12:
                    h = max(h,body['level']+1)
        levels[key] = max(levels.get(key,h),h)
        if i:
            a,b,prev_id = road['pts'][i-1]
            near_join = nid in junctions or prev_id in junctions
            slope = .12 if near_join else (.8 if road['type'] in ('steps','footway','path') else .38)
            delta = slope*math.hypot(x-a,z-b)
            edges[key].append((prev,delta))
            edges[prev].append((key,delta))
        prev = key
keys = list(levels)
coords = np.array([locations[k] for k in keys])
for rv in rivers:
    for i,(x,z,_) in enumerate(rv['pts']):
        nearby = np.flatnonzero((coords[:,0]-x)**2+(coords[:,1]-z)**2 < (rv['width']/2+5)**2)
        for j in nearby:
            levels[keys[j]] = max(levels[keys[j]], rv['h'][i]+1)
queue = [(-h,k) for k,h in levels.items()]
heapq.heapify(queue)
while queue:
    value,k = heapq.heappop(queue)
    if -value < levels[k]: continue
    for other,cost in edges[k]:
        candidate = -value-cost
        if candidate > levels[other]:
            levels[other] = candidate
            heapq.heappush(queue,(-candidate,other))
for ri,road in enumerate(roads):
    for i,(_,_,nid) in enumerate(road['pts']):
        road['h'][i] = levels[(nid,0) if nid is not None else (-ri-1,i)]

# 2) roads cut/fill (bridges excluded: decks fly over)
acc_w = np.zeros_like(H); acc_t = np.zeros_like(H); acc_max = np.zeros_like(H)
segs = []
for r in roads:
    if r['bridge']: continue
    hw = r['width']/2
    for i in range(len(r['pts'])-1):
        a, b = r['pts'][i], r['pts'][i+1]
        segs.append((a[0], a[1], r['h'][i]-ROAD_DROP, b[0], b[1], r['h'][i+1]-ROAD_DROP,
                     hw, SHOULDER))
print(f'stamping {len(segs)} road segments into terrain...')
stamp_segments(acc_w, acc_t, acc_max, segs)
H = apply_stamps(H, acc_w, acc_t, acc_max)
# cap pass: terrain inside the road corridor must never poke through the
# ribbon (switchbacks / uphill shoulders). Retaining-wall cuts are real here.
for ax, az, ha, bx, bz, hb, hw, blend in segs:
    reach = hw + 8.0
    i0 = max(0, int((min(ax,bx)-reach-X0)//DX)); i1 = min(NX-1, int((max(ax,bx)+reach-X0)//DX)+1)
    j0 = max(0, int((min(az,bz)-reach-Z0)//DX)); j1 = min(NZ-1, int((max(az,bz)+reach-Z0)//DX)+1)
    if i1 < i0 or j1 < j0: continue
    gx = xs[i0:i1+1][None, :]; gz = zs[j0:j1+1][:, None]
    dx, dz = bx-ax, bz-az; L2 = dx*dx + dz*dz
    tt = 0 if L2 == 0 else np.clip(((gx-ax)*dx + (gz-az)*dz) / L2, 0, 1)
    d = np.hypot(gx-(ax+tt*dx), gz-(az+tt*dz))
    cap = ha + (hb-ha)*tt + np.maximum(0, d-(hw+3.5)) * 0.35
    sub = H[j0:j1+1, i0:i1+1]
    H[j0:j1+1, i0:i1+1] = np.minimum(sub, cap)
# water cap: bed inside a lake polygon must sit below its surface
# (shore blend in the last 3 m so banks meet the waterline)
for w_ in water:
    poly = w_['poly']
    px = [p[0] for p in poly]; pz = [p[1] for p in poly]
    i0 = max(0, int((min(px)-X0)//DX)); i1 = min(NX-1, int((max(px)-X0)//DX)+1)
    j0 = max(0, int((min(pz)-Z0)//DX)); j1 = min(NZ-1, int((max(pz)-Z0)//DX)+1)
    gx = xs[i0:i1+1][None, :] * np.ones((j1-j0+1, 1))
    gz = zs[j0:j1+1][:, None] * np.ones((1, i1-i0+1))
    inside = np.zeros(gx.shape, bool)
    for k in range(len(poly)):
        x1, z1 = poly[k]; x2, z2 = poly[(k+1) % len(poly)]
        cond = ((z1 > gz) != (z2 > gz))
        xint = np.where(cond, (x2-x1) * (gz-z1) / (z2-z1 if z2 != z1 else 1e-9) + x1, 0)
        inside ^= cond & (gx < xint)
    dmin = np.full(gx.shape, 1e9)
    for k in range(len(poly)):
        ax, az = poly[k]; bx, bz = poly[(k+1) % len(poly)]
        dx, dz = bx-ax, bz-az; L2 = dx*dx + dz*dz
        tt = 0 if L2 == 0 else np.clip(((gx-ax)*dx + (gz-az)*dz) / L2, 0, 1)
        dmin = np.minimum(dmin, np.hypot(gx-(ax+tt*dx), gz-(az+tt*dz)))
    cap = w_['level'] - 0.15 + np.clip(3.0 - dmin, 0, 3) * 0.4
    sub = H[j0:j1+1, i0:i1+1]
    H[j0:j1+1, i0:i1+1] = np.where(inside, np.minimum(sub, cap), sub)
print(f'baked terrain {H.min():.1f}..{H.max():.1f} m')

# ------------------------------------------------------------------ places
landmarks = [
    ('Haflong Govt. College', 25.1724977, 93.0176976),
    ('District Council Lake', 25.1645914, 93.0159482),
    ('Hanging Bridge', 25.1656751, 93.0162682),
    ('Tribal Market', 25.1705348, 93.0159663),
    ('New Haflong Station', 25.1480102, 93.0320565),
    ('Circuit House', 25.1634388, 93.0212105),
    ('Synod View Point', 25.1759986, 93.0162087),
    ('DC Office', 25.1671758, 93.0187648),
    ('ASTC Bus Stand', 25.1790864, 93.0129066),
    ('Sarkari Bagan Market', 25.1837207, 93.0141710),
    ('Dibarai Lake', 25.1726436, 93.0084937),
    ('Abraham View Point', 25.1475100, 93.0265810),
    ('District Museum', 25.1647677, 93.0181035),
    ('Haflong Police Station', 25.1680766, 93.0190969),
]
places = [{'name': n, 'x': round(proj(lat, lon)[0], 1), 'z': round(proj(lat, lon)[1], 1),
           'big': True} for n, lat, lon in landmarks]
seen = {n for n, _, _ in landmarks}
KEEP = ('suburb','village','hamlet','school','college','hospital','marketplace',
        'place_of_worship','viewpoint','park','garden','museum','police','fire_station',
        'townhall','station','fuel','bank','post_office','stadium','sports_centre')
for e in json.load(open(f'{ROOT}/data/osm-pois.json'))['elements']:
    t = e.get('tags', {})
    o = ov(e['type'], e['id'])
    if o.get('hidden'): continue
    name = o.get('name', t.get('name', '')).strip()
    if not name or name in seen: continue
    lat = e.get('lat', e.get('center', {}).get('lat'))
    lon = e.get('lon', e.get('center', {}).get('lon'))
    if lat is None: continue
    kind = (t.get('amenity') or t.get('tourism') or t.get('leisure') or t.get('natural')
            or t.get('place') or t.get('railway') or '')
    if kind not in KEEP: continue
    x, z = proj(lat, lon)
    places.append({'id': f"{e['type']}/{e['id']}", 'name': name, 'x': round(x, 1), 'z': round(z, 1), 'big': False})
    seen.add(name)
best = {}
for r in roads:
    label = r['ref'] or r['name']
    if not label or 'MG Line' in label: continue
    if label not in best or r['length'] > best[label][0]:
        mid = r['pts'][len(r['pts'])//2]
        best[label] = (r['length'], mid)
for label, (_, mid) in best.items():
    if label not in seen:
        places.append({'name': label, 'x': round(mid[0], 1), 'z': round(mid[1], 1), 'big': False})
        seen.add(label)
print(f'places {len(places)} ({sum(1 for p in places if p["big"])} landmarks)')

# ------------------------------------------------------------------ output
os.makedirs(f'{ROOT}/site/data', exist_ok=True)
height_base = math.floor(H.min() / 10) * 10
q = np.round((H - height_base) / 0.1).astype(np.int32)
delta = np.diff(q, axis=1, prepend=np.zeros_like(q[:, :1]))  # col0 absolute, rest deltas
delta = delta.astype('<i2')  # row-delta encoding, ~2.5x smaller gz
raw = delta.tobytes()
with open(f'{ROOT}/site/data/height.bin.gz', 'wb') as f:
    f.write(gzip.compress(raw, mtime=0))
print(f'Intermediate height.bin.gz {os.path.getsize(f"{ROOT}/site/data/height.bin.gz")} bytes '
      f'(raw {len(raw)}), base {height_base} m, step 0.1 m')

world = {
    'meta': {
        'schemaVersion': 1,
        'originLat': LAT0, 'originLon': LON0, 'bbox': [S, W, N, E],
        'grid': {'x0': X0, 'z0': Z0, 'dx': DX, 'nx': NX, 'nz': NZ,
                 'heightFile': 'data/height.bin.gz',
                 'heightBase': height_base, 'heightScale': 0.1,
                 'encoding': 'row-delta-i16', 'detailMask': 'u8-per-grid-point'},
        'attribution': [
            'Roads, water, places: (c) OpenStreetMap contributors, ODbL',
            glo['attribution'],
            glo['liability_notice'],
        ],
        'stats': {'roadPieces': len(roads),
                  'roadKm': round(sum(lengths.values())/1000, 2),
                  'bridges': sum(1 for r in roads if r['bridge']),
                  'waterPolygons': len(water), 'rivers': len(rivers),
                  'junctions': len(junctions)},
    },
    'roads': [{'id': r['id'], 'type': r['type'], 'name': r['name'], 'ref': r['ref'],
               'surface': r['surface'], 'nodes': [p[2] for p in r['pts']],
               'bridge': r['bridge'], 'layer': r['layer'], 'width': r['width'],
               'pts': [[round(p[0], 1), round(p[1], 1), round(float(r['h'][i]), 2)]
                       for i, p in enumerate(r['pts'])]} for r in roads],
    'water': [{'id': w_['id'], 'name': w_['name'], 'level': w_['level'],
               'nodes': w_['nodes'], 'poly': [[round(x, 1), round(z, 1)] for x, z in w_['poly']],
               'tris': [round(v, 1) for tri in earclip(w_['poly']) for v in tri]}
              for w_ in water],
    'rivers': [{'id': rv['id'], 'name': rv['name'], 'width': rv['width'], 'nodes': [p[2] for p in rv['pts']],
                'pts': [[round(p[0], 1), round(p[1], 1), round(float(rv['h'][i]), 2)]
                        for i, p in enumerate(rv['pts'])]} for rv in rivers],
    'places': places,
}
with open(f'{ROOT}/site/data/world.json', 'w') as f:
    json.dump(world, f, separators=(',', ':'))
print(f"world.json {os.path.getsize(f'{ROOT}/site/data/world.json')} bytes")

# grade stats after bake (drivable = not path/footway/steps/track/trail)
tot = g12 = g30 = 0.0
for r in roads:
    if r['type'] in ('path', 'footway', 'steps', 'track', 'old_rail_trail'): continue
    for i in range(len(r['pts'])-1):
        d = math.hypot(r['pts'][i+1][0]-r['pts'][i][0], r['pts'][i+1][1]-r['pts'][i][1])
        if d < 0.5: continue
        g = abs(r['h'][i+1]-r['h'][i]) / d
        tot += d
        if g > 0.12: g12 += d
        if g > 0.30: g30 += d
print(f'drivable grade after bake: {100*g12/tot:.1f}% of length >12%, {100*g30/tot:.1f}% >30%')

# Use the same triangle generator as the game for final clearance.
subprocess.run(['node', f'{ROOT}/tools/surfaces.js', '--bake'], check=True)
# assemble site/
for name in ('index.html',):
    src = f'{ROOT}/{name}'
    if os.path.exists(src): shutil.copy(src, f'{ROOT}/site/{name}')
    else: print(f'WARNING: {name} missing, site not assembled')
for d in ('src', 'lib'):
    if os.path.isdir(f'{ROOT}/{d}'):
        shutil.rmtree(f'{ROOT}/site/{d}', ignore_errors=True)
        shutil.copytree(f'{ROOT}/{d}', f'{ROOT}/site/{d}')
# Version script and map requests together so a cached client cannot
# accidentally pair an older world schema with new geometry code.
site = Path(ROOT) / 'site'
assets = sorted([*site.glob('src/*.js'), *site.glob('data/*'), site/'lib/three.min.js'])
digest = hashlib.sha256()
for asset in assets:
    digest.update(asset.read_bytes())
version = digest.hexdigest()[:16]
index = site / 'index.html'
html = index.read_text().replace('.js"></script>', f'.js?v={version}"></script>')
index.write_text(html)
loader = site / 'src/heightfield.js'
loader.write_text(loader.read_text().replace("const assetVersion = '';", f"const assetVersion = '?v={version}';"))
print(f'Asset version {version}')
sat = f'{ROOT}/site/satellite.jpg'
if os.path.exists(sat):
    os.remove(sat); print('removed site/satellite.jpg (Esri imagery out, Phase 1)')
total = sum(os.path.getsize(os.path.join(dp, f))
            for dp, _, fs in os.walk(f'{ROOT}/site') for f in fs)
print(f'site/ total {total} bytes ({total/1048576:.2f} MB)')
