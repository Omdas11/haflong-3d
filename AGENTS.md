# AGENTS.md - Haflong 3D

Instructions for any AI assistant (or human) working on this repo.

## Project goal

A lifesize, recognisable 3D open-world exploration map of Haflong town (Dima Hasao, Assam)
in the browser, built phase by phase from open data + local knowledge. Owner: Om Das
(Omdas11), who lives there, does not write code, and tests by playing (Moto G40 Fusion
portrait, ThinkPad X270). Live at https://haflong-3d.pages.dev (Cloudflare Pages, direct
upload of `site/`). Full spec: `docs/phase-plan.md` (owner-approved 2026-12-28).

Owner requested controls and buildings ahead of local walking sign-off. Preserve OSM priority and Microsoft CDLA.txt.
Original phases: 1 terrain/roads/water correct,
2 game controls + performance HUD + gamified UI, 3 low-poly buildings, 4 mod packs
(data-only, never JavaScript). Do ONE phase per session; at the end report what changed,
what you measured and what you could not verify, then stop for Om to test.

## Game-development skills

For any game-development task, load the `router` skill first and follow the skill it points
to. Skills source: github.com/gamedev-skills/awesome-gamedev-agent-skills (owner approved
its use 2026-12-28; read as text, do not run its scripts).

## Architecture

- `index.html` + `src/*.js` - plain-script modules, global `H3D` namespace, no bundler.
  Three.js r128 from `lib/three.min.js` (served from repo, MIT). Keep r128 unless you can
  show a need to change.
- `build.py` - build-time bake (NumPy, SciPy, Shapely 2.1.2 and Node.js 18+): Copernicus GLO-30 -> 4 m heightfield, road profile
  smoothing + shared junction heights, terrain cut/fill (9 m shoulders + corridor cap),
  lake-bed/river carve + water cap, bridge decks. Writes `site/data/world.json` +
  `site/data/height.bin.gz` (Int16 decimetres, row-delta, followed by a uint8 detail mask) and assembles `site/`.
- `tools/fetch_osm.py` (Overpass, highways/water incl. relations/POIs, IDs preserved),
  `tools/fetch_dem.py` (GLO-30 tiles -> `data/glo30.json`, needs rasterio),
  `tools/check_world.py` (automated check: no road surface below terrain).
- `data/overrides.json` - owner corrections keyed by OSM ID (name/width/surface/hidden/
  bridgeHeight), applied at bake so re-fetches do not erase them.
- Rendering and player physics sample the SAME heightfield triangles (cell a-b-d / a-d-c
  diagonal). Do not introduce a second height source.
- Terrain chunks 256 m / 3 LODs / skirts / time-sliced build queue; roads merged per
  256 m chunk. Keep draw calls < ~150 and no long frame stalls.

## Hard rules

- **No Google Maps tiles, names, or scraped data.** No self-hosted satellite basemap.
  OSM (ODbL) for roads/water/places; Copernicus WorldDEM-30 for elevation.
- Attribution visible in HUD/title/menu: OSM contributors ODbL; "produced using Copernicus
  WorldDEM-30 (c) DLR e.V. 2010-2014 and (c) Airbus Defence and Space GmbH 2014-2018
  provided under COPERNICUS by the European Union and ESA; all rights reserved" plus the
  Copernicus liability notice (exact strings live in world.json meta.attribution).
- 1 unit = 1 metre, no terrain exaggeration. Never invent roads, names or water; put
  uncertain items in a list for Om to confirm.
- Must run well on a Moto G40 Fusion (portrait) and ThinkPad X270 (Low target: stable
  30 FPS, <100 draw calls - Phase 2 presets). Never claim an FPS you did not measure on
  that device. FPS meter uses real frame intervals, not clamped dt.
- Be honest about exactness: OSM shapes are real; road widths, lake levels and
  building heights/colours are estimates unless sourced. Say so in README/commits.
- Deploy only with Om's go-ahead. Commit and push every deploy in the same session.
  Other AIs also commit here: fetch/pull --rebase before pushing, preserve their work.
- Browser QA on a cloud browser only, never the owner's Chrome (he said so 2026-12-28).

## Verify before claiming done

1. `python3 build.py` - check printed counts and sizes.
2. `python3 tools/check_world.py` must exit 0. This runs tools/surfaces.js,
   walk.js and lod.js. Check the final grid after the correction pass, including
   bridge decks, all shared nodes, water, and the three terrain detail levels.
   Keep meta.schemaVersion, way IDs and point-aligned node IDs stable.
3. `node --check` every `src/*.js`.
4. Test Open Map from title and minimap. Pinch or wheel, pan, Fit, select,
   confirm Spawn here, and try a lake. Use docs/walk-test.md for local sign-off.
   Stop for Om before Phase 2. No device FPS claims from browser emulation.
5. Deploy `site/` only with go-ahead, then visually check live: title -> orbit -> menu ->
   map -> FPV, portrait and landscape. A blank canvas with working buttons is a failure.
