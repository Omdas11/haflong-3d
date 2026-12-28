"""Bake shared paved surfaces and reconcile the OSM and Microsoft footprint sources."""
import gzip
import json
from pathlib import Path

import numpy as np
import shapely as sh
from scipy.spatial import cKDTree

ROOT = Path(__file__).resolve().parents[1]
DATA = ROOT/'data'


def tiles(roads):
    # Merge before triangulating: no internal vertical faces, intersecting
    # ribbons or separate round caps through a turn. Keep bridge decks separate.
    buffers, samples, classes = [], [], []
    for r in roads:
        if r['bridge']:
            continue
        points = np.array(r['pts'])
        path = sh.LineString(points[:, :2])
        buffers.append(path.buffer(r['width']/2, quad_segs=4))
        kind = 2 if r['type'] in ('track','steps','path','footway','old_rail_trail') or r['surface'] in ('earth','gravel','unpaved','dirt','ground') else int(r['type'] not in ('trunk','primary','secondary','tertiary'))
        samples.extend(points)
        classes.extend([kind]*len(points))
    samples = np.array(samples)
    tree = cKDTree(samples[:, :2])
    classes = np.array(classes)
    merged = sh.union_all(buffers, grid_size=.01)
    parts = list(sh.get_parts(merged))
    index = sh.STRtree(parts)
    result = []
    x0,z0,x1,z1 = merged.bounds
    for x in range(int(x0//256)*256, int(x1)+1, 256):
        for z in range(int(z0//256)*256, int(z1)+1, 256):
            rect=sh.box(x,z,x+256,z+256)
            regions=[]
            for i in index.query(rect):
                for piece in sh.get_parts(sh.intersection(parts[i],rect,grid_size=.01)):
                    if piece.geom_type=='Polygon' and piece.area>.001:
                        regions.append(piece.segmentize(4.8))
            if not regions:
                continue
            triangles = sh.get_parts(sh.constrained_delaunay_triangles(regions))
            if not len(triangles):
                continue
            coords=sh.get_coordinates(triangles).reshape(-1,4,2)[:,:3]
            xy,ix=np.unique(coords.reshape(-1,2).round(3),axis=0,return_inverse=True)
            ix=ix.reshape(-1,3)
            # Use identical interpolation on both sides of tile boundaries.
            d,j=tree.query(xy,k=8)
            weights=np.exp(-d*d/17)
            h=np.sum(weights*samples[j,2],axis=1)/weights.sum(axis=1)+.06
            pts=np.column_stack((xy,h.round(3)))
            colors=classes[tree.query(coords.mean(axis=1))[1]]
            # Only extrude outside edges. Adjacent tiles share their border.
            edges=[]
            for poly in regions:
                for ring in [poly.exterior,*poly.interiors]:
                    v=np.array(ring.coords).round(3)
                    for a,b in zip(v,v[1:]):
                        if (a[0]==b[0] and a[0] in (x,x+256)) or (a[1]==b[1] and a[1] in (z,z+256)):
                            continue
                        edges.extend([a,b])
            rim=cKDTree(xy).query(edges)[1].tolist() if edges else []
            result.append(dict(v=pts.tolist(),faces=np.column_stack((ix,colors)).ravel().tolist(),rim=rim))
    print('Pavement:',len(result),'tiles,',sum(len(t['faces'])//4 for t in result),'triangles')
    return merged,result


def footprints(world,proj,overrides,merged):
    features=[]
    def ring(geom):
        return [proj(p['lat'],p['lon']) for p in geom]
    for e in json.loads((DATA/'osm-buildings.json').read_text())['elements']:
        if e['type']=='way':
            poly=sh.Polygon(ring(e['geometry']))
        else:
            outer=[ring(m['geometry']) for m in e['members'] if m['role']=='outer']
            assert len(outer)==1
            poly=sh.Polygon(outer[0],[ring(m['geometry']) for m in e['members'] if m['role']=='inner'])
        features.append((f"{e['type']}/{e['id']}",poly,e['tags']))
    osm=sh.STRtree([p.buffer(.8) for _,p,_ in features])
    water=[sh.Polygon(w['poly']) for w in world['water']]
    water.extend(sh.LineString([p[:2] for p in w['pts']]).buffer(w['width']/2) for w in world['rivers'])
    blocked=sh.STRtree(water+list(sh.get_parts(merged)))
    for key,rings in json.loads((DATA/'ms-buildings.json').read_text()).items():
        coords=[[proj(y,x) for x,y in r] for r in rings]
        p=sh.Polygon(coords[0],coords[1:])
        if not p.is_valid or p.area<9 or len(osm.query(p,predicate='intersects')):
            continue
        if len(blocked.query(p,predicate='intersects')):
            continue
        features.append(('ms/'+key,p,{}))
    result=[]
    pois=[]
    for e in json.loads((DATA/'osm-pois.json').read_text())['elements']:
        if e['type']=='node' and e.get('tags',{}).get('name'):
            pois.append((sh.Point(*proj(e['lat'],e['lon'])),e['tags']['name']))
    g=world['meta']['grid']
    bounds=sh.box(g['x0'],g['z0'],g['x0']+(g['nx']-1)*g['dx'],g['z0']+(g['nz']-1)*g['dx'])
    for key,p,t in features:
        o=overrides.get(key,{})
        if o.get('hidden') or not p.is_valid:
            continue
        names={name for pt,name in pois if p.contains(pt)}
        name=o.get('name',t.get('name',next(iter(names)) if len(names)==1 else ''))
        if not bounds.covers(p):
            p=p.intersection(bounds)
            if p.geom_type!='Polygon' or p.area<4:
                continue
        kind=t.get('building','yes')
        height=o.get('height',float(t.get('building:levels',2 if kind=='school' else 1))*3.3)
        rings=[np.array(r.coords[:-1]).round(2).tolist() for r in [p.exterior,*p.interiors]]
        center=p.representative_point()
        row=dict(id=key,rings=rings,x=round(center.x,2),z=round(center.y,2),
                 name=name,kind=kind,height=height)
        if name: row['nameSource']='building' if t.get('name') or o.get('name') else 'poi'
        if o.get('colour'): row['colour']=o['colour']
        result.append(row)
        if name:
            place=next((q for q in world['places'] if q['name']==name),None)
            if not place:
                place={'name':name,'big':False,'id':key}
                world['places'].append(place)
            place.update(x=row['x'],z=row['z'],building=key)
    print('Buildings:',len(result),'including',sum(b['id'].startswith('ms/') for b in result),'Microsoft')
    print('Names:',[b['name'] for b in result if b['name']])
    return result


def bake(world,proj,overrides):
    merged,paving=tiles(world['roads'])
    world['buildings']=footprints(world,proj,overrides,merged)
    # Avoid parsing the entire surface as part of the map UI's JSON.
    data=json.dumps(paving,separators=(',',':')).encode()
    (ROOT/'site/data/pavement.gz').write_bytes(gzip.compress(data,mtime=0))
