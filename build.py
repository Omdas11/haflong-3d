#!/usr/bin/env python3
"""Build Haflong 3D roads-only v1 from OSM highways + elevation grid."""
import json, math, os, collections, random, statistics

ROOT = os.path.expanduser('~/workspace/haflong-3d')
S, W, N, E = 25.140, 92.995, 25.190, 93.040
LAT0, LON0 = 25.1645049, 93.0175990
MX = 111320 * math.cos(math.radians(LAT0))  # metres per degree lon
MZ = 110574  # metres per degree lat approx

def proj(lat, lon):
    return [round((lon - LON0) * MX, 1), round(-(lat - LAT0) * MZ, 1)]

def clip_segment(a, b):
    # Liang-Barsky against bbox in lon/lat space; a,b = (lat,lon)
    x1, y1 = a[1], a[0]; x2, y2 = b[1], b[0]
    dx, dy = x2 - x1, y2 - y1
    t0, t1 = 0.0, 1.0
    for p, q in [(-dx, x1 - W), (dx, E - x1), (-dy, y1 - S), (dy, N - y1)]:
        if p == 0:
            if q < 0: return None
        else:
            r = q / p
            if p < 0:
                if r > t1: return None
                if r > t0: t0 = r
            else:
                if r < t0: return None
                if r < t1: t1 = r
    return ((y1 + t0 * dy, x1 + t0 * dx), (y1 + t1 * dy, x1 + t1 * dx))

els = json.load(open(f'{ROOT}/data/osm-highways.json'))['elements']
roads = []
stats = collections.Counter(); lengths = collections.Counter()
for e in els:
    tags = e.get('tags', {})
    typ = tags.get('highway', 'unclassified')
    name = tags.get('name', '')
    if 'Lumding - Silchar MG Line' in name:
        typ = 'old_rail_trail'
    geom = [(g['lat'], g['lon']) for g in e.get('geometry', [])]
    # clip into sub-polylines
    lines, cur = [], []
    for i in range(len(geom) - 1):
        c = clip_segment(geom[i], geom[i + 1])
        if c is None:
            if len(cur) > 1: lines.append(cur)
            cur = []
            continue
        a, b = c
        if not cur:
            cur = [a, b]
        elif abs(cur[-1][0] - a[0]) < 1e-9 and abs(cur[-1][1] - a[1]) < 1e-9:
            cur.append(b)
        else:
            if len(cur) > 1: lines.append(cur)
            cur = [a, b]
    if len(cur) > 1: lines.append(cur)
    for line in lines:
        pts = [proj(lat, lon) for lat, lon in line]
        # drop duplicate consecutive points
        pts = [p for i, p in enumerate(pts) if i == 0 or p != pts[i - 1]]
        if len(pts) < 2: continue
        length = sum(math.hypot(pts[i+1][0]-pts[i][0], pts[i+1][1]-pts[i][1]) for i in range(len(pts)-1))
        if length < 3: continue
        entry={'t': typ, 'p': pts}
        if tags.get('name'): entry['name']=tags['name']
        if tags.get('ref'): entry['ref']=tags['ref']
        roads.append(entry)
        stats[typ] += 1; lengths[typ] += length

elev = json.load(open(f'{ROOT}/data/elevation.json'))

# ---- elevation helpers (python side) ----
def elev_at_xy(x, z):
    lon = LON0 + x / MX; lat = LAT0 - z / MZ
    rows, cols = elev['rows'], elev['cols']
    fx = max(0.0, min(cols - 1.001, (lon - W) / (E - W) * (cols - 1)))
    fy = max(0.0, min(rows - 1.001, (lat - S) / (N - S) * (rows - 1)))
    x0, y0 = int(fx), int(fy); tx, ty = fx - x0, fy - y0
    a = elev['elev'][y0*cols+x0]; b = elev['elev'][y0*cols+x0+1]
    c = elev['elev'][(y0+1)*cols+x0]; d = elev['elev'][(y0+1)*cols+x0+1]
    return a*(1-tx)*(1-ty) + b*tx*(1-ty) + c*(1-tx)*ty + d*tx*ty

def clip_lines(geom):
    lines, cur = [], []
    for i in range(len(geom) - 1):
        c = clip_segment(geom[i], geom[i + 1])
        if c is None:
            if len(cur) > 1: lines.append(cur)
            cur = []; continue
        a, b = c
        if not cur: cur = [a, b]
        elif abs(cur[-1][0]-a[0]) < 1e-9 and abs(cur[-1][1]-a[1]) < 1e-9: cur.append(b)
        else:
            if len(cur) > 1: lines.append(cur)
            cur = [a, b]
    if len(cur) > 1: lines.append(cur)
    return lines

# ---- water, rivers, pitches, wood from OSM ----
water, rivers, pitches, woods = [], [], [], []
for e in json.load(open(f'{ROOT}/data/osm-water-green.json'))['elements']:
    t = e.get('tags', {}); g = [(p['lat'], p['lon']) for p in e.get('geometry', [])]
    if len(g) < 2: continue
    if t.get('waterway') in ('river', 'stream'):
        for line in clip_lines(g):
            pts = [proj(lat, lon) for lat, lon in line]
            pts = [p for i, p in enumerate(pts) if i == 0 or p != pts[i-1]]
            if len(pts) > 1:
                rivers.append({'t': t['waterway'], 'name': t.get('name', ''), 'p': pts})
    elif t.get('natural') == 'water' and len(g) > 2:
        pts = [proj(lat, lon) for lat, lon in g]
        es = sorted(elev_at_xy(p[0], p[1]) for p in pts)
        surf = es[len(es)//4] + 0.4  # lower-quartile shoreline elevation
        water.append({'name': t.get('name', ''), 'p': pts, 'y': round(surf, 1)})
    elif t.get('leisure') == 'pitch' and len(g) > 2:
        pitches.append({'name': t.get('name', ''), 'p': [proj(lat, lon) for lat, lon in g]})
    elif t.get('natural') == 'wood' and len(g) > 2:
        woods.append([proj(lat, lon) for lat, lon in g])
print('water polygons', len(water), 'river pieces', len(rivers), 'pitches', len(pitches), 'woods', len(woods))
for w_ in water: print(' water:', w_['name'] or '(unnamed)', len(w_['p']), 'pts, surface', w_['y'], 'm')

# ---- procedural trees (OSM has 0 mapped trees here) ----
def point_in_poly(x, z, poly):
    inside = False; n = len(poly); j = n - 1
    for i in range(n):
        xi, zi = poly[i]; xj, zj = poly[j]
        if ((zi > z) != (zj > z)) and (x < (xj - xi) * (z - zi) / (zj - zi) + xi):
            inside = not inside
        j = i
    return inside

# road segment spatial grid for clearance checks
CELL = 60.0; grid = collections.defaultdict(list)
ROAD_HALF = {'trunk': 7, 'secondary': 6, 'tertiary': 5.5, 'unclassified': 5,
             'residential': 4.5, 'living_street': 4, 'service': 3.5}
for r in roads:
    if r['t'] in ('path', 'footway', 'steps', 'track', 'old_rail_trail'): continue
    half = ROAD_HALF.get(r['t'], 4.5)
    for i in range(len(r['p']) - 1):
        a, b = r['p'][i], r['p'][i+1]
        for cx in range(int(min(a[0], b[0])//CELL), int(max(a[0], b[0])//CELL) + 1):
            for cz in range(int(min(a[1], b[1])//CELL), int(max(a[1], b[1])//CELL) + 1):
                grid[(cx, cz)].append((a, b, half))

def near_road(x, z):
    cx, cz = int(x//CELL), int(z//CELL)
    for gx in (cx-1, cx, cx+1):
        for gz in (cz-1, cz, cz+1):
            for a, b, half in grid.get((gx, gz), []):
                dx, dz = b[0]-a[0], b[1]-a[1]
                L2 = dx*dx + dz*dz
                tt = 0 if L2 == 0 else max(0, min(1, ((x-a[0])*dx + (z-a[1])*dz) / L2))
                if math.hypot(x-(a[0]+tt*dx), z-(a[1]+tt*dz)) < half + 2.5:
                    return True
    return False

rng = random.Random(20261228)
x_min, x_max = (W-LON0)*MX, (E-LON0)*MX
z_min, z_max = -(N-LAT0)*MZ, -(S-LAT0)*MZ
trees = []; tries = 0
while len(trees) < 7500 and tries < 220000:
    tries += 1
    x = rng.uniform(x_min, x_max); z = rng.uniform(z_min, z_max)
    if any(point_in_poly(x, z, w_['p']) for w_ in water): continue
    if any(point_in_poly(x, z, p['p']) for p in pitches): continue
    if near_road(x, z): continue
    d_centre = math.hypot(x, z)
    if d_centre < 350: p_accept = 0.07
    elif d_centre < 900: p_accept = 0.16
    elif d_centre < 1600: p_accept = 0.36
    else: p_accept = 0.55
    if any(point_in_poly(x, z, wpoly) for wpoly in woods): p_accept = 0.92
    # grove noise: clearings and clusters instead of uniform sprinkle
    noise = 0.5 + 0.5 * math.sin(x*0.0035 + 2.1) * math.sin(z*0.0029 - 0.7) \
          + 0.25 * math.sin((x+z)*0.0013)
    p_accept *= max(0.08, min(1.25, noise))
    # slope check from elevation grid
    e0 = elev_at_xy(x, z)
    slope = math.hypot(elev_at_xy(x+30, z)-e0, elev_at_xy(x, z+30)-e0) / 30
    if slope > 1.1: p_accept *= 0.25
    if e0 < 380: p_accept *= 0.55
    if rng.random() > p_accept: continue
    scale = round(rng.uniform(0.75, 1.45), 2)
    typ = 0 if rng.random() < 0.62 else 1  # 0 pine, 1 broadleaf
    trees.append([round(x, 1), round(z, 1), scale, typ, round(rng.uniform(0, 6.28), 2)])
print('trees', len(trees), 'from', tries, 'candidates; pine', sum(1 for t in trees if t[3] == 0))
labels = [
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

# ---- place / road name labels from OSM (Google names cannot be copied) ----
landmark_names = {n for n, _, _ in labels}
places, seen = [], set()
for e in json.load(open(f'{ROOT}/data/osm-pois.json'))['elements']:
    t = e.get('tags', {}); name = t.get('name', '').strip()
    if not name or name in landmark_names or name in seen: continue
    lat = e.get('lat', e.get('center', {}).get('lat'))
    lon = e.get('lon', e.get('center', {}).get('lon'))
    if lat is None: continue
    kind = t.get('amenity') or t.get('tourism') or t.get('leisure') or t.get('natural') or t.get('place') or t.get('railway') or ''
    keep = kind in ('suburb','village','hamlet','school','college','hospital','marketplace',
                    'place_of_worship','viewpoint','park','garden','museum','police','fire_station',
                    'townhall','station','fuel','bank','post_office','stadium','sports_centre')
    if not keep: continue
    places.append({'name': name, 'kind': kind, 'p': proj(lat, lon)})
    seen.add(name)
# named / ref roads: label at midpoint of longest piece per name
best = {}
for r in roads:
    label = r.get('ref') or r.get('name')
    if not label or 'MG Line' in label: continue
    length = sum(math.hypot(r['p'][i+1][0]-r['p'][i][0], r['p'][i+1][1]-r['p'][i][1]) for i in range(len(r['p'])-1))
    if label not in best or length > best[label][0]:
        best[label] = (length, r['p'][len(r['p'])//2])
for label, (length, mid) in best.items():
    if label not in seen:
        places.append({'name': label, 'kind': 'road', 'p': mid}); seen.add(label)
print('place labels', len(places), 'named roads', list(best.keys()))

data = {
    'bbox': [S, W, N, E], 'center': [LAT0, LON0],
    'mx': MX, 'mz': MZ,
    'terrain': elev,
    'roads': roads,
    'water': water, 'rivers': rivers, 'pitches': pitches, 'trees': trees, 'places': places,
    'labels': [{'name': n, 'p': proj(lat, lon)} for n, lat, lon in labels],
    'stats': {k: {'ways': stats[k], 'km': round(lengths[k] / 1000, 2)} for k in stats},
}
total_km = sum(lengths.values()) / 1000
print('clipped road pieces', len(roads), 'total km', round(total_km, 2))
for k in sorted(stats): print(k, stats[k], round(lengths[k]/1000, 2), 'km')

html = open(f'{ROOT}/template.html').read()
html = html.replace('/*__DATA__*/null', json.dumps(data, separators=(',', ':')))
html = html.replace('__TOTAL_KM__', f'{total_km:.1f}')
html = html.replace('__ROAD_PIECES__', str(len(roads)))
html = html.replace('__WATER_COUNT__', str(len(water)))
html = html.replace('__TREE_COUNT__', f'{len(trees):,}')
os.makedirs(f'{ROOT}/site', exist_ok=True)
open(f'{ROOT}/site/index.html', 'w').write(html)
print('wrote site/index.html', os.path.getsize(f'{ROOT}/site/index.html'), 'bytes')
