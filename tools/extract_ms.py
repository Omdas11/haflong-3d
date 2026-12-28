"""Extract Haflong's share of Microsoft's India tile (gzip GeoJSON lines)."""
import gzip, json, sys, hashlib
from pathlib import Path

rows = {}
for tile in sys.argv[1:]:
    with gzip.open(tile) as source:
        for line in source:
            feature = json.loads(line)
            geom = feature['geometry']
            if geom['type'] != 'Polygon':
                continue
            ring = geom['coordinates'][0]
            if not all(92.995 <= x <= 93.040 and 25.140 <= y <= 25.190 for x,y in ring):
                continue
            key = hashlib.sha256(json.dumps(geom,sort_keys=True).encode()).hexdigest()[:16]
            rows[key] = [[[round(x,7),round(y,7)] for x,y in r] for r in geom['coordinates']]
print(len(rows),'Microsoft footprints inside bbox')
Path('data/ms-buildings.json').write_text(json.dumps(rows,separators=(',',':')))
