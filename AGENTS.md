# AGENTS.md - Haflong 3D

Instructions for any AI assistant (or human) working on this repo.

## Project goal

A lifesize, recognisable 3D replica of Haflong town (Dima Hasao, Assam) in the browser,
built layer by layer from open data + local knowledge. Owner: Om Das (Omdas11), who lives
there and can verify what looks right/wrong. Live at https://haflong-3d.pages.dev
(Cloudflare Pages, direct upload of `site/`).

## Game-development skills

For any game-development task, load the `router` skill first and follow the skill it points to.
Skills source: github.com/gamedev-skills/awesome-gamedev-agent-skills (owner approved its use
2026-12-28). Skills applied so far: threejs-scene-setup (pixel-ratio budget, adaptive
resolution), threejs-materials-lighting (ACES tone mapping, sRGB textures), game-feel
(landing dust/trauma shake, button pop, reduce-motion), game-ui-ux (safe areas, menu focus,
Esc stack), camera-systems (orbit damping, look smoothing), input-systems (joystick radial
deadzone + curve, jump buffer), performance-optimization (FPS meter, throttled HUD/labels),
web-game-playtest (verify title -> orbit -> menu -> map -> FPV journey live).

## Architecture (keep it this simple)

- `template.html` - the entire app: HTML/CSS/JS, Three.js r128 from cdnjs, no bundler,
  no framework. It contains the placeholder `/*__DATA__*/null`.
- `build.py` - reads `data/*.json`, clips/projects geometry to local metres
  (x east, z south, origin at 25.1645049, 93.0175990; 1 unit = 1 m), generates procedural
  trees, injects everything into `template.html` -> `site/index.html`.
- `fetch_satellite.py` - downloads Esri World Imagery z16 tiles for the bbox, stitches and
  crops to `site/satellite.jpg` (gitignored, ~1.5 MB). Terrain UVs map the bbox to 0-1.
- `data/` - Overpass/Open-Meteo snapshots: `osm-highways.json`, `osm-pois.json`,
  `osm-water-green.json`, `elevation.json`. Re-fetch with Overpass queries for
  bbox (25.140, 92.995, 25.190, 93.040) if data needs refreshing.

## Hard rules

- **No Google Maps tiles, names, or scraped data.** Terms forbid it. OSM (ODbL) for
  roads/water/places, Esri imagery with attribution, Open-Meteo elevation.
- Keep attribution visible in the HUD (OSM, Open-Meteo, Esri/Maxar/Earthstar).
- Must run well on a mid-range Android phone (owner tests on a Moto G40 Fusion, portrait).
  Use instancing for repeated objects (trees, later buildings), cap pixel ratio at 2,
  avoid per-object meshes in the thousands.
- Lifesize scale is the point: real metres, real elevation, eye height 1.7 m in FPV.
  Do not exaggerate terrain height by default.
- Be honest about exactness: OSM shapes/positions are real; road widths, tree positions
  and (later) building heights/colours are estimates unless sourced. Say so in README/commits.
- UI: compact, single-row bottom bar, works in portrait. Orbit + Walk FPV modes both stay.

## Verify before claiming done

1. `python3 build.py` - check printed counts (roads, water, trees, labels).
2. Extract the inline script and `node --check` it.
3. Deploy `site/` to Cloudflare Pages `haflong-3d` only with the owner's go-ahead,
   then visually check the live page (terrain, roads, water, labels, FPV) - a blank
   canvas with working buttons is a failure.
4. Every deploy gets committed and pushed in the same session.

## Next layers (in order)

1. Buildings: OSM building footprints extruded (check coverage first - audit before promising),
   landmark buildings hand-modelled from photos.
2. Local road names from the owner; market shop signboards.
3. Collision, drivable vehicle, traffic, day/night.
