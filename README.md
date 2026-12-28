# Haflong 3D

A lifesize 3D open-world exploration map of **Haflong, Dima Hasao, Assam** that runs in the
browser. Real road layout, real hills, real lakes - built from open map data, 1 unit = 1 metre.

**Live:** https://haflong-3d.pages.dev

Phase plan: `docs/phase-plan.md` (owner-approved 2026-12-28). Phase 1 (terrain, roads and
water correct; no buildings, no trees) is the current build. Phase 2 is game feel/HUD,
Phase 3 low-poly buildings, Phase 4 mod packs.

## What is in it now (Phase 1)

- 331 road/path pieces (108.09 km) from OpenStreetMap, including 20 bridges built as decks
  above the ground (rails, piers). Road height profiles are smoothed along their length at
  build time; junctions sharing an OSM node get one shared height (339 junction nodes).
- Terrain: Copernicus GLO-30 DEM baked to a 4 m heightfield (1136x1384), DSM spikes
  filtered, roads cut/filled into the terrain with 9 m shoulder blends. An automated check
  (`tools/check_world.py`) samples 75,615 road points: 0 below terrain.
- 10 lakes/ponds + 7 river/stream pieces; lake beds and river channels carved, deep water
  blocks the player on foot.
- Chunked terrain (256 m chunks, 3 LODs, skirts, frustum/distance culling, fog), roads
  merged per 512 m chunk. Player physics samples the same heightfield triangles that are
  rendered, so feet match the visible ground.
- Title screen, orbit explore, Minecraft-style Walk FPV (joystick, jump, fly, sprint),
  hamburger menu with go-to places, Terrain/Streets/Night map types (night street lamps),
  vector minimap + full tap-to-teleport map (whole map fits, no crop), landmark labels,
  nearest-place toast, quality Auto/High/Smooth/Eco (30 fps), generated wind sound off
  by default.
- Removed in Phase 1 (will return in later phases or not at all): trees, grass, mist,
  satellite imagery. There are no buildings yet - that is Phase 3.

Bounding box: lat 25.140-25.190, lon 92.995-93.040 (town + New Haflong station).
Centre: 25.1645049, 93.0175990.

## Run / build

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
  `site/data/height.bin.gz` - Int16 decimetre heightfield, row-delta encoded.
- Total site size ~2.2 MB.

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
  median difference +0.22 m, mean abs difference 13.0 m on steep slopes (correlation 0.985).
- No Google Maps tiles, names or scraped data. No satellite imagery (the previous Esri
  self-hosted stitch was removed in Phase 1).
- Lake water levels are estimated from shoreline DEM heights; the owner can correct them
  via overrides once he has walked them.

Game-feel/UI/performance patterns follow the open-source
[awesome-gamedev-agent-skills](https://github.com/gamedev-skills/awesome-gamedev-agent-skills)
(owner approved 2026-12-28). See AGENTS.md.

## For AI assistants helping on this repo

Read `AGENTS.md` and `docs/phase-plan.md` first. Do one phase per session, report measured
numbers and what you could not verify, and stop for the owner to test. He lives in Haflong,
does not write code, and tests by playing on a Moto G40 Fusion (portrait) and a ThinkPad
X270. Never claim a frame rate you did not measure on that device.
