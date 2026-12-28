# Haflong 3D

A lifesize 3D open-world exploration map of **Haflong, Dima Hasao, Assam** that runs in the
browser. Real road layout, real hills, real lakes - built from open map data, 1 unit = 1 metre.

**Live:** https://haflong-3d.pages.dev

Phase plan: `docs/phase-plan.md` (owner-approved 2026-12-28). Phase 1 (terrain, roads and
water correct; no buildings, no trees) is the current build. Phase 2 is game feel/HUD,
Phase 3 low-poly buildings, Phase 4 mod packs.

## Play this Phase 1 build

Choose **Open Map**, zoom with pinch, scroll or +/−, drag to pan and tap a spot.
Check the gold ring and press **Spawn here** to start walking. The minimap reopens
the picker. **Fit** restores the whole map. A water selection suggests nearby dry
ground or a bridge before you confirm. See [Om’s ten walking tests](docs/walk-test.md).
The live URL above may still serve a previous build until Om approves deployment.

### Walking and driving

Choose **Walk the Town**, then use the top-left buttons or number keys.

| Key | Mode | Controls |
| --- | --- | --- |
| 1 | FPV | Walk at 6 m/s. Hold Shift or toggle Run for 11 m/s. |
| 2 | Hiker | Same controls, with an animated third-person walker. |
| 3 | Drive | W/S accelerate or reverse, A/D steer while moving. Shift or Boost raises the limit from 16 to 25 m/s. |

Use the joystick on touch screens. Drag to look around. Switching to Drive
places a fictional 4×4 at your current spot. Switching back removes it.
Driving uses simplified ground contact and steering. Water checks use the
vehicle centre. The models, procedural land texture and moving clouds are
artistic additions. Clouds do not represent current weather. Reduce Motion
stops cloud drift. No satellite layer or Bhuvan download is required.

## What is in it now (Phase 1)

- 331 road/path pieces (108.09 km) from OpenStreetMap, including 20 bridges built as decks
  above the ground (rails, piers). Road height profiles are smoothed along their length at
  build time; junctions sharing an OSM node get one shared height (339 junction nodes).
- Terrain: Copernicus GLO-30 DEM baked to a 4 m heightfield (1136x1384), DSM spikes
  filtered, roads cut/filled into the terrain with 9 m shoulder blends. An automated check
  (`tools/check_world.py`) clips the actual pavement, casing and deck triangles against
  the terrain. The rebuilt map passed 3,168,271 overlap vertex checks with zero
  below terrain. Paint, rails, piers and vertical retaining faces are excluded.
- 10 lakes/ponds + 7 river/stream pieces; lake beds and river channels carved, deep water
  blocks the player on foot.
- Chunked terrain (256 m chunks, 3 LODs, skirts, frustum/distance culling, fog), roads
  merged per 256 m chunk. Player physics samples the same heightfield triangles that are
  rendered, so feet match the visible ground.
- Title screen, orbit explore, Minecraft-style Walk FPV (joystick, jump, fly, sprint),
  hamburger menu with go-to places, Terrain/Streets/Night map types (night street lamps),
  vector minimap + zoomable spawn map (whole map fits, no crop), landmark labels,
  nearest-place toast, quality Auto/High/Smooth/Eco (30 fps), generated wind sound off
  by default.
- Removed in Phase 1 (will return in later phases or not at all): trees, grass, mist,
  satellite imagery. There are no buildings yet - that is Phase 3.

Bounding box: lat 25.140-25.190, lon 92.995-93.040 (town + New Haflong station).
Centre: 25.1645049, 93.0175990.

## Run / build

Python 3 with NumPy and Node.js 18+ are needed to bake and test. The checked-in
snapshots are sufficient. Skip the first two commands unless refreshing data.

```bash
python3 tools/fetch_osm.py    # Overpass -> data/osm-highways.json, osm-water.json, osm-pois.json
python3 tools/fetch_dem.py    # Copernicus GLO-30 tiles -> data/glo30.json (needs rasterio)
python3 build.py              # bake -> site/data/world.json + height.bin.gz, assemble site/
python3 tools/check_world.py  # automated road-vs-terrain check, exit 1 on failure
python3 -m http.server -d site 8000
```

Owner corrections that must survive a data re-fetch go in `data/overrides.json`, keyed by
OSM ID (`way/<id>` etc.): name, width, surface, hidden, bridgeHeight. Real mapping errors
should also be fixed in OpenStreetMap itself.

Deploy: Cloudflare Pages project `haflong-3d`, direct upload of `site/`, only with the
owner's go-ahead; commit and push every deploy in the same session.

## Architecture

- `index.html` + `src/*.js` - plain-script modules (heightfield, terrain, roads, water,
  player, input, ui, quality, main), no bundler. Three.js r128 served from `lib/`
  (MIT licence header in the file).
- `build.py` - the bake: DEM -> heightfield, road profiles, cut/fill, water carve, bridge
  decks; writes runtime data files and assembles `site/`.
- `site/data/world.json` - roads/water/rivers/places with OSM IDs and baked heights.
  `site/data/height.bin.gz` - Int16 decimetre heightfield, row-delta encoded,
  followed by one byte per grid point marking full-detail cells. The checker verifies
  the same two triangles in all three detail levels for 99,495 protected cells.
- Schema version 1 lives in meta.schemaVersion. Road and river nodes align with pts,
  with null for synthetic points. Lake nodes align with poly. OSM way IDs can repeat
  on pieces clipped at the map edge. Surface overrides are retained in the output.
- The Overpass refresh found 324 highway ways and zero water relations. A future
  relation or unclosed water area stops the bake for review to avoid filling an
  unknown ring. River levels follow OSM direction and are estimated. Deep water
  means more than 40 cm above the walkable surface.
- Checks cover 339 shared nodes and 986 incident segments, including coincident
  points. Grounding and movement are tested both ways on nonzero segments.
- Total site size ~2.43 MiB.

## Data sources and honesty notes

- Roads, water, places: (c) OpenStreetMap contributors, ODbL. Road shapes/positions are
  real; OSM has almost no road names here and zero width tags, so road widths are estimated
  by road type. Local road names need local knowledge or OSM edits.
- Elevation: produced using Copernicus WorldDEM-30 (c) DLR e.V. 2010-2014 and (c) Airbus
  Defence and Space GmbH 2014-2018 provided under COPERNICUS by the European Union and ESA;
  all rights reserved. The organisations in charge of the Copernicus programme by law or by
  delegation do not incur any liability for any use of the Copernicus WorldDEM-30.
  GLO-30 is a surface model (includes tree canopy/buildings); spikes are filtered at bake
  time but hill roads are still approximate. Compared with the previous Open-Meteo grid:
  median difference +0.22 m, mean absolute difference 13.0 m across 9,191 samples (correlation 0.985).
- No Google Maps tiles, names or scraped data. No satellite imagery (the previous Esri
  self-hosted stitch was removed in Phase 1).
- Lake water levels are estimated from shoreline DEM heights; the owner can correct them
  by reporting discrepancies. The present override schema does not set lake levels.
  About 25.1% of baked drivable length exceeds 12% grade and 2.6% exceeds 30%.
  [Copernicus licence and attribution](https://dataspace.copernicus.eu/explore-data/data-collections/copernicus-contributing-missions/collections-description/COP-DEM)
  and [OSM terms](https://www.openstreetmap.org/copyright).

Game-feel/UI/performance patterns follow the open-source
[awesome-gamedev-agent-skills](https://github.com/gamedev-skills/awesome-gamedev-agent-skills)
(owner approved 2026-12-28). See AGENTS.md.

## For AI assistants helping on this repo

Read `AGENTS.md` and `docs/phase-plan.md` first. Do one phase per session, report measured
numbers and what you could not verify, and stop for the owner to test. He lives in Haflong,
does not write code, and tests by playing on a Moto G40 Fusion (portrait) and a ThinkPad
X270. Never claim a frame rate you did not measure on that device.

## Bhuvan elevation cross-check

The [NRSC Bhuvan Open EO Data Archive](https://bhuvan.nrsc.gov.in/data/download/index.php)
[requires sign-in](https://bhuvan.nrsc.gov.in/data/download/faq.php) for CartoDEM.
Select Cartosat-1 DEM for 25.140–25.190 N, 92.995–93.040 E, including both
sides of 93 E. Keep the GeoTIFFs and accompanying terms outside the repository.

With GDAL and NumPy installed, run
`python3 tools/compare_bhuvan.py /path/to/tiles/*.tif`.
This reports coverage and CartoDEM minus Copernicus differences in metres at
the original GLO-30 sample positions before filtering or cutting roads. Check
the products' vertical references before interpreting offsets. A difference
alone cannot establish which elevation is correct. Review the licence before
distributing derived data. The current game still uses Copernicus elevations.
