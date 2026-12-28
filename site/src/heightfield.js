'use strict';
/* Haflong 3D Phase 1 - heightfield + shared utils.
   Plain script, global H3D namespace, Three.js r128 global THREE.
   Coordinates: x east (m), z south (m), h absolute elevation (m).
   World Y in three.js = h - H3D.Y0 (Y0 set from grid.heightBase at load).
   Triangulation convention (bake + physics + rendering all agree):
   cell corners a=(i,j) b=(i+1,j) c=(i,j+1) d=(i+1,j+1);
   triangles a-b-d and a-d-c (diagonal a-d). */
(function (root) {
  var H3D = root.H3D = root.H3D || {};
  H3D.Y0 = 0; // subtracted from absolute elevation to get three.js Y

  var U = H3D.util = {
    clamp: function (v, a, b) { return v < a ? a : (v > b ? b : v); },
    lerp: function (a, b, t) { return a + (b - a) * t; },
    smoothstep: function (a, b, v) {
      var t = U.clamp((v - a) / (b - a), 0, 1);
      return t * t * (3 - 2 * t);
    },
    // Deterministic low-frequency variation in [0,1] for colour breakup.
    noise2: function (x, z) {
      var n = Math.sin(x * 0.013 + z * 0.007) * 0.5
            + Math.sin(x * 0.0031 - z * 0.0047 + 1.7) * 0.35
            + Math.sin((x + z) * 0.021 + 4.1) * 0.15;
      return U.clamp(0.5 + n * 0.5, 0, 1);
    },
    /* r128 + renderer.outputEncoding=sRGBEncoding: material/vertex colours
       are treated as linear and converted to sRGB on output, so hex colours
       picked in sRGB must be converted to linear first or they wash out. */
    col: function (hex) {
      var c = new THREE.Color(hex);
      if (c.convertSRGBToLinear) c.convertSRGBToLinear();
      return c;
    },
    esc: function (s) {
      return String(s == null ? '' : s)
        .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
    }
  };

  /* Heightfield over the baked grid.
     grid: {x0,z0,dx,nx,nz,heightBase,heightScale}
     data: Int16Array, row-major nz rows (z south) x nx cols (x east),
           h = heightBase + value * heightScale. */
  H3D.createHeightfield = function (grid, data) {
    var nx = grid.nx, nz = grid.nz, dx = grid.dx;
    var x0 = grid.x0, z0 = grid.z0;
    var base = grid.heightBase, scale = (grid.heightScale == null ? 0.1 : grid.heightScale);
    if (!data || data.length < nx * nz) {
      throw new Error('heightfield data too small: got ' +
        (data ? data.length : 0) + ', need ' + (nx * nz));
    }
    var minH = Infinity, maxH = -Infinity;
    for (var k = 0; k < nx * nz; k++) {
      var hv = base + data[k] * scale;
      if (hv < minH) minH = hv;
      if (hv > maxH) maxH = hv;
    }
    function hGrid(i, j) {
      i = U.clamp(i, 0, nx - 1); j = U.clamp(j, 0, nz - 1);
      return base + data[j * nx + i] * scale;
    }
    /* Exact triangle interpolation on the a-d diagonal.
       u = east fraction, v = south fraction within the cell.
       v <= u : triangle a-b-d.  v > u : triangle a-d-c. */
    function heightAt(x, z) {
      var fx = (x - x0) / dx, fz = (z - z0) / dx;
      var i = Math.floor(fx), j = Math.floor(fz);
      i = U.clamp(i, 0, nx - 2); j = U.clamp(j, 0, nz - 2);
      var u = U.clamp(fx - i, 0, 1), v = U.clamp(fz - j, 0, 1);
      var a = hGrid(i, j), b = hGrid(i + 1, j),
          c = hGrid(i, j + 1), d = hGrid(i + 1, j + 1);
      if (v <= u) return a + (b - a) * u + (d - b) * v;
      return a + (c - a) * v + (d - c) * u;
    }
    /* Gradient (dh/dx, dh/dz) by central differences over `span` metres. */
    function gradient(x, z, span) {
      var s = Math.max(span || dx, dx);
      return {
        x: (heightAt(x + s, z) - heightAt(x - s, z)) / (2 * s),
        z: (heightAt(x, z + s) - heightAt(x, z - s)) / (2 * s)
      };
    }
    return {
      grid: grid, data: data, nx: nx, nz: nz, dx: dx, x0: x0, z0: z0,
      base: base, scale: scale, minH: minH, maxH: maxH,
      minX: x0, maxX: x0 + (nx - 1) * dx,
      minZ: z0, maxZ: z0 + (nz - 1) * dx,
      hGrid: hGrid, heightAt: heightAt, gradient: gradient,
      worldY: function (h) { return h - H3D.Y0; }
    };
  };

  function fetchWithProgress(url, onFrac) {
    const assetVersion = '?v=d05f06c8bcb5bc74';
    return fetch(url + assetVersion).then(function (res) {
      if (!res.ok) throw new Error('Could not load ' + url + ' (HTTP ' + res.status + ')');
      var total = parseInt(res.headers.get('Content-Length') || '0', 10);
      if (!res.body || !res.body.getReader || !total) {
        return res.arrayBuffer();
      }
      var reader = res.body.getReader(), chunks = [], got = 0;
      function pump() {
        return reader.read().then(function (r) {
          if (r.done) {
            var out = new Uint8Array(got), off = 0;
            chunks.forEach(function (ch) { out.set(ch, off); off += ch.length; });
            return out.buffer;
          }
          chunks.push(r.value); got += r.value.length;
          if (onFrac) onFrac(Math.min(1, got / total));
          return pump();
        });
      }
      return pump();
    });
  }

  function gunzip(buffer) {
    if (typeof DecompressionStream === 'undefined') {
      return Promise.reject(new Error(
        'This browser cannot decompress the terrain data ' +
        '(no DecompressionStream). Please try a newer Chrome, Edge, Firefox or Safari.'));
    }
    var stream = new Blob([buffer]).stream()
      .pipeThrough(new DecompressionStream('gzip'));
    return new Response(stream).arrayBuffer();
  }

  /* Load data/world.json + the gzipped Int16 heightfield it points at.
     onProgress(pct, msg) with pct 0..60 (rest of the bar is scene build). */
  H3D.fetchWorld = function (onProgress) {
    var world = null;
    onProgress(4, 'Loading map data...');
    return fetchWithProgress('data/world.json', function (f) {
      onProgress(4 + f * 16, 'Loading map data...');
    }).then(function (buf) {
      world = JSON.parse(new TextDecoder('utf-8').decode(buf));
      if (!world || !world.meta || !world.meta.grid) {
        throw new Error('data/world.json is missing meta.grid');
      }
      var g = world.meta.grid;
      var file = g.heightFile || 'data/height.bin.gz';
      onProgress(22, 'Loading terrain heights...');
      const paving=fetchWithProgress('data/pavement.gz').then(gunzip).then(bytes=>{
        world.pavement=JSON.parse(new TextDecoder().decode(bytes));
      });
      return Promise.all([paving,fetchWithProgress(file, function (f) {
        onProgress(22 + f * 26, 'Loading terrain heights...');
      })]).then(results=>results[1]);
    }).then(function (gzBuf) {
      onProgress(50, 'Unpacking terrain...');
      return gunzip(gzBuf);
    }).then(function (raw) {
      var g = world.meta.grid;
      var need = g.nx * g.nz * 2;
      if (raw.byteLength < need + (g.detailMask ? g.nx*g.nz : 0)) {
        throw new Error('Terrain data truncated: ' + raw.byteLength +
          ' bytes, expected ' + need);
      }
      // Int16 little-endian (all realistic platforms; DataView would be slow).
      var data = new Int16Array(raw.slice(0, need));
      if (g.encoding === 'row-delta-i16') {
        // col 0 absolute, rest delta from previous cell in the row
        for (var j = 0; j < g.nz; j++) {
          var row = j * g.nx, acc = 0;
          for (var i = 0; i < g.nx; i++) { acc += data[row + i]; data[row + i] = acc; }
        }
      }
      H3D.Y0 = g.heightBase;
      var hf = H3D.createHeightfield(g, data);
      if (g.detailMask) hf.detail = new Uint8Array(raw, need, g.nx*g.nz);
      onProgress(58, 'Terrain ready (' + g.nx + 'x' + g.nz + ' grid)');
      return { world: world, hf: hf };
    });
  };
})(typeof window !== 'undefined' ? window : globalThis);
