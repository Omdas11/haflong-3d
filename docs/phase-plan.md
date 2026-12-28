# Haflong 3D: turn the viewer into an open-world exploration game

You are working on `github.com/Omdas11/haflong-3d` (live: https://haflong-3d.pages.dev). Read `README.md` and `AGENTS.md` first. The owner, Om, lives in Haflong, does not write code and tests by playing. Explain results in plain language and say how to check them.

## Goal

A real open-world exploration map of Haflong in the browser that feels like a game, runs on weak hardware and scales up on strong hardware. Build in this order:

1. Terrain, roads and water that are correct. **No buildings, no trees.**
2. Game controls, performance HUD, gamified UI.
3. Low-poly buildings, non-interactive.
4. Mod packs.

Do one phase per session. At the end of each, report what changed, what you measured and what you could not verify, then stop for Om to test.

## Audit of the current build (commit 36ca7f2)

Re-check each item before fixing it.

**Map accuracy**
- Terrain is a 101x91 grid (about 50 x 55 m cells) from Copernicus GLO-90, a 90 m source. Hill roads cannot be represented.
- About 6% of sampled road surface is below the visible terrain (worst 7 m), so roads break up.
- The player's height uses bilinear interpolation, but the ground is drawn as triangles. They differ by more than 0.5 m over about 14% of the map (worst about 10 m).
- Measured against this DEM, about 40% of drivable road length is steeper than 12% and 10% is steeper than 30%. Much of this is likely DEM error.
- `build.py` drops the OSM `bridge` and `layer` tags (20 ways are bridges), so bridges drape into the ground.
- `build.py` uses road geometry only and discards node IDs, so junctions are just overlapping ribbons.
- Water is flat polygons at an estimated height, and the ground is not shaped to fit. The snapshot holds only OSM ways, so check whether any water mapped as relations is missing.

**Performance**
- About 766,000 triangles are submitted per frame, mostly trees. Each tree type is one instanced mesh spanning the whole map, so nothing off-screen is culled.
- "Auto" quality only changes pixel ratio between 1.0 and 1.5. On a screen with device pixel ratio 1 (likely the ThinkPad) it changes nothing. There is no hardware detection.
- The FPS meter can never read below 20, because it is computed from `dt` after `dt` is capped at 0.05 s.
- About 100 labels each have their own canvas texture and sprite.

**Game feel and bugs**
- No collision: the player walks through water.
- No gamepad or key rebinding. Held keys can stick when the window loses focus.
- The full map scales with `Math.max`, which crops part of the map so it cannot be seen or tapped.
- Without the satellite image the minimap is a blank green circle with no roads.
- Terrain mode looks washed out. Check sRGB-to-linear conversion of vertex and material colours.
- Walk speed is 7.2 m/s, which makes the town feel small.

**Code and licensing**
- The whole app is one 1,400-line `template.html`, and all map data is inlined into the HTML.
- `satellite.jpg` is stitched from Esri tiles and self-hosted. Esri's terms summary prohibits self-hosting its basemap content. Remove it from the deployed game. The new terrain does not need it.

## Hard rules

- No Google Maps tiles, names or scraped data. Keep OSM and elevation attribution visible.
- Static site, deployable to Cloudflare Pages. Keep Three.js r128 unless you can show a need to change, and serve it from the repo.
- 1 unit = 1 metre. No terrain exaggeration.
- Never invent roads, names or water. Put uncertain items in a list for Om to confirm.
- Deploy only with Om's go-ahead. Commit and push every deploy.
- Never claim a frame rate you did not measure on that device.

## Phase 1: real terrain, roads and water

**Structure.** Split the code into `src/` modules (terrain, roads, water, player, input, ui, quality). Ship map data as separate files loaded at runtime. Keep OSM way and node IDs.

**Data**
- Re-fetch OSM highways, waterways and water areas, including relations.
- Replace the DEM with Copernicus GLO-30 (30 m). It is a surface model that includes buildings and trees, so filter spikes. Compare it with the current data before adopting it, and check its licence and attribution text.
- Add `data/overrides.json` for Om's corrections (name, width, surface, hidden, bridge height), keyed by OSM ID, so a re-fetch does not erase them. Real mapping errors should also be fixed in OpenStreetMap.

**Build-time terrain bake**
1. Resample the DEM to a fine heightfield (about 4 m near roads).
2. Smooth each road's height profile along its length. Junctions sharing a node must have one height.
3. Cut and fill the terrain to the road profile, blending the shoulders over 6 to 12 m.
4. Carve lake beds and river channels. Water must not float or climb uphill.
5. Build bridges as decks above the ground or water.

**One height source.** Rendering and player physics must sample the same triangles.

**Chunks.** Split the world into about 256 m chunks with 3 levels of detail, skirts to hide seams, frustum and distance culling, and fog at the draw limit. Merge road geometry per chunk and material. Generate chunks without long frame stalls.

**Remove for now:** trees, grass, mist, motes, landing dust, satellite imagery.

**Done when**
- An automated check finds no road surface below terrain.
- Every junction Om picks to test is connected and drivable on foot.
- The player never sinks or floats, and deep water blocks movement.
- A test list of 10 places Om knows is ready for him to walk and confirm.

## Phase 2: game feel

**Controls**
- One input layer of actions (move, look, jump, sprint, fly, map, pause) fed by keyboard and mouse, gamepad and touch.
- Rebindable keys, sensitivity, invert Y. Clear all input on blur.
- Default speeds: walk 2 m/s, jog 5, sprint 9, plus fast travel to discovered places. Om will tune these.

**Performance HUD** (toggle with F3 or a button)
- FPS, average and worst frame time, frame-time graph, draw calls, triangles, render resolution, preset, loaded chunks.
- JS memory and GPU frame time only where the browser exposes them. Show "n/a" otherwise.
- Browsers cannot read CPU load, GPU load or temperature. Do not fake them.
- Measure real frame intervals, not the clamped `dt`. The HUD itself must update at most 4 times a second.

**Game UI**
- Start menu, pause menu, settings, loading screen with real progress.
- HUD: compass, vector minimap with roads and water, current road or place name.
- Exploration loop: places are discovered on arrival, roads fill in as walked, with a percentage complete and a few badges. Save locally with a version number and a reset option.
- Legible on a 390 px portrait phone and on a desktop.

## Quality presets and auto-detect

Starting values; tune by measurement.

| Preset | Render scale | View distance | Triangle budget | Extras |
|---|---|---|---|---|
| Low | 0.7 to 1.0 | 600 m | 150k | no AA, no shadows, flat water |
| Medium | 1.0 | 1200 m | 350k | AA, simple water |
| High | up to 1.5 | 2500 m | 800k | shadows near player, water shader |
| Ultra | native, up to 2 | whole map | 2M | longer shadows, sky and water effects |

- **Reference low-end device:** ThinkPad x270 (2 cores, 4 threads, Intel integrated graphics). Target: stable 30 FPS or better on Low, under 100 draw calls.
- **Reference phone:** Moto G40 Fusion, portrait.
- **First launch:** use GPU name, `hardwareConcurrency`, `deviceMemory` and screen size as hints only (they can be missing or misleading; the x270 reports 4 cores). Decide with a 3 to 5 second benchmark scene, show the chosen preset and allow override.
- Save the choice. A manual choice is never overwritten.
- In Auto, adjust render scale at runtime with hysteresis so it does not oscillate.
- Settings that need a new WebGL context (antialiasing) should say a reload is needed.

## Phase 3: low-poly buildings

- First report how many OSM building footprints exist in the area. Do not assume coverage.
- If coverage is poor, propose openly licensed footprint sources with their licences and let Om choose. Do not add one without approval.
- Extrude footprints with simple roofs, merged or instanced per chunk, with a far level of detail. No interiors, no interaction, simple collision only.
- Heights and colours are estimates; say so. Allow overrides by OSM ID.
- Stay inside the triangle budgets.

## Phase 4: mod packs

Do not build the loader until phases 1 to 3 are done. Design for it from phase 1: stable IDs and a versioned data schema.

- A pack is a `manifest.json` (id, name, version, schema version, author, licence) plus data and assets: names, building overrides, models, textures, places, badges.
- **Data only. Packs never run JavaScript.** Validate everything, escape all text, cap file sizes and triangle counts.
- Import from a local file, enable, disable and set load order. A broken pack must not stop the game.
- Ship one example pack and a short guide.

## Start now

Do phase 1 only. First reply with a short plan and anything you need Om to decide, then build. Update `AGENTS.md` and `README.md` to match the new targets.
