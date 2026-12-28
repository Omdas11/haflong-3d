'use strict';
/* Roads merged per 256m chunk into ONE mesh per chunk (vertex colours carry
   casing / asphalt / dashes / bridge concrete / rails / piers), so a chunk
   costs a single draw call. Segments are assigned to chunks by midpoint;
   ribbons are built from the baked pts + width at y = h + 0.06.
   Night lamps: instanced heads + poles + glow points along main roads. */
(function (root) {
  var H3D = root.H3D = root.H3D || {};
  var U = H3D.util;
  var CHUNK = 256, CULL_DIST = 3400;

  var MAIN = { trunk: 1, primary: 1, secondary: 1, tertiary: 1,
               trunk_link: 1, primary_link: 1, secondary_link: 1, tertiary_link: 1 };
  var MINOR = { residential: 1, unclassified: 1, living_street: 1, service: 1,
                road: 1 };
  // everything else (track/path/footway/steps/rail trail/...) is "path"

  var C = {};
  function initColours() {
    C = {
      main: U.col(0x3b4046), mainCase: U.col(0x22262b),
      minor: U.col(0x57534b), minorCase: U.col(0x35322c),
      path: U.col(0xa68f63), steps: U.col(0x8d8578), rail: U.col(0x6e5a44),
      dash: U.col(0xf2ead2), edge: U.col(0xd9d3be),
      deck: U.col(0x6b6e72), fascia: U.col(0x4f5257),
      railBar: U.col(0xc9ced4), pier: U.col(0x7c7f83)
    };
  }

  /* Tiny merged-geometry builder with vertex colours. */
  function Builder() { this.pos = []; this.nrm = []; this.col = []; this.idx = []; }
  Builder.prototype.vert = function (x, y, z, nx, ny, nz, c, shade) {
    var s = shade == null ? 1 : shade;
    this.pos.push(x, y, z); this.nrm.push(nx, ny, nz);
    this.col.push(c.r * s, c.g * s, c.b * s);
    return this.pos.length / 3 - 1;
  };
  Builder.prototype.quad = function (a, b, c, d, col, shade) {
    // a-b-c-d around the quad; normal from cross product.
    var ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
    var vx = d[0] - a[0], vy = d[1] - a[1], vz = d[2] - a[2];
    var nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    var len = Math.hypot(nx, ny, nz) || 1; nx /= len; ny /= len; nz /= len;
    if (ny < -0.01 && Math.abs(ny) > Math.abs(nx) && Math.abs(ny) > Math.abs(nz)) {
      // Flat quad wound downward: flip so lighting is from above.
      var t = b; b = d; d = t; nx = -nx; ny = -ny; nz = -nz;
    }
    var i0 = this.vert(a[0], a[1], a[2], nx, ny, nz, col, shade);
    var i1 = this.vert(b[0], b[1], b[2], nx, ny, nz, col, shade);
    var i2 = this.vert(c[0], c[1], c[2], nx, ny, nz, col, shade);
    var i3 = this.vert(d[0], d[1], d[2], nx, ny, nz, col, shade);
    this.idx.push(i0, i1, i2, i0, i2, i3);
  };
  Builder.prototype.tri = function (a, b, c, col, shade) {
    var i0 = this.vert(a[0], a[1], a[2], 0, 1, 0, col, shade);
    var i1 = this.vert(b[0], b[1], b[2], 0, 1, 0, col, shade);
    var i2 = this.vert(c[0], c[1], c[2], 0, 1, 0, col, shade);
    this.idx.push(i0, i1, i2);
  };
  /* Box centred at (cx,cy,cz), size sx (right) x sy (up) x sz (forward),
     forward = unit (fx,fz) in the ground plane. */
  Builder.prototype.box = function (cx, cy, cz, sx, sy, sz, fx, fz, col, shade) {
    var rx = fz, rz = -fx; // right vector
    var hx = sx / 2, hy = sy / 2, hz = sz / 2;
    var corner = function (sr, su, sf) {
      return [cx + rx * hx * sr + fx * hz * sf,
              cy + hy * su,
              cz + rz * hx * sr + fz * hz * sf];
    };
    var c000 = corner(-1, -1, -1), c100 = corner(1, -1, -1),
        c110 = corner(1, 1, -1), c010 = corner(-1, 1, -1),
        c001 = corner(-1, -1, 1), c101 = corner(1, -1, 1),
        c111 = corner(1, 1, 1), c011 = corner(-1, 1, 1);
    this.quad(c010, c110, c111, c011, col, shade); // top
    this.quad(c100, c000, c001, c101, col, shade); // bottom
    this.quad(c000, c100, c110, c010, col, shade); // back
    this.quad(c101, c001, c011, c111, col, shade); // front
    this.quad(c001, c000, c010, c011, col, shade); // left
    this.quad(c100, c101, c111, c110, col, shade); // right
  };
  Builder.prototype.build = function (material) {
    if (!this.idx.length) return null;
    var geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(this.nrm, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
    geo.setIndex(this.idx);
    geo.computeBoundingSphere();
    var mesh = new THREE.Mesh(geo, material);
    mesh.matrixAutoUpdate = false;
    return mesh;
  };
  H3D.GeoBuilder = Builder;

  var R = H3D.Roads = {
    meshes: [], lampGroup: null, mapType: 'terrain',
    MAIN: MAIN, MINOR: MINOR,
    classOf: function (type) {
      if (MAIN[type]) return 'main';
      if (MINOR[type]) return 'minor';
      return 'path';
    },

    init: async function (scene, world, hf, index) {
      initColours();
      this._mat = new THREE.MeshLambertMaterial({
        vertexColors: true, side: THREE.DoubleSide,
        polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1
      });
      var builders = {}; // "cx,cz" -> {b:Builder, cx, cz}
      function builderAt(x, z) {
        var cx = Math.floor(x / CHUNK), cz = Math.floor(z / CHUNK);
        var key = cx + ',' + cz;
        if (!builders[key]) {
          builders[key] = { b: new Builder(),
            centerX: (cx + 0.5) * CHUNK, centerZ: (cz + 0.5) * CHUNK };
        }
        return builders[key].b;
      }

      var lampPts = [];
      var roads = world.roads || [];
      var start = performance.now();
      async function yieldFrame() {
        await new Promise(requestAnimationFrame);
        start = performance.now();
      }
      for (var n = 0; n < roads.length; n++) {
        if (performance.now() - start > 6) await yieldFrame();
        this.visitSurface(roads[n], index.addRoad);
        this._buildRoad(roads[n], hf, builderAt, lampPts);
      }
      this.meshes = [];
      for (var key in builders) {
        if (performance.now() - start > 6) await yieldFrame();
        var entry = builders[key];
        var mesh = entry.b.build(this._mat);
        if (mesh) {
          mesh.userData.centerX = entry.centerX;
          mesh.userData.centerZ = entry.centerZ;
          scene.add(mesh);
          this.meshes.push(mesh);
        }
      }
      this._buildLamps(scene, lampPts);
      return this.meshes.length;
    },

    _width: function (road, cls) {
      var w = road.width;
      if (!w || !(w > 0)) w = cls === 'main' ? 7 : (cls === 'minor' ? 4.5 : 1.8);
      return U.clamp(w, 0.8, 16);
    },

    /* Per-point frames: averaged direction, normal, miter scale, cum. dist. */
    _frames: function (pts) {
      var n = pts.length, frames = [], dist = 0;
      for (var i = 0; i < n; i++) {
        var a = pts[Math.max(0, i - 1)], b = pts[Math.min(n - 1, i + 1)];
        var dx = b[0] - a[0], dz = b[1] - a[1];
        var len = Math.hypot(dx, dz) || 1; dx /= len; dz /= len;
        if (i > 0) dist += Math.hypot(pts[i][0] - pts[i - 1][0],
                                      pts[i][1] - pts[i - 1][1]);
        var miter = 1;
        if (i > 0 && i < n - 1) {
          var d1x = pts[i][0] - pts[i - 1][0], d1z = pts[i][1] - pts[i - 1][1];
          var d2x = pts[i + 1][0] - pts[i][0], d2z = pts[i + 1][1] - pts[i][1];
          var l1 = Math.hypot(d1x, d1z) || 1, l2 = Math.hypot(d2x, d2z) || 1;
          var cosA = U.clamp((d1x * d2x + d1z * d2z) / (l1 * l2), -1, 1);
          var cosHalf = Math.sqrt(Math.max(0.05, (1 + cosA) / 2));
          miter = U.clamp(1 / cosHalf, 1, 2.4);
          frames.turn = cosA;
        }
        frames.push({ x: pts[i][0], z: pts[i][1], h: pts[i][2],
                      dx: dx, dz: dz, nx: -dz, nz: dx,
                      miter: miter, dist: dist });
      }
      return frames;
    },

    /* Emit a flat ribbon. opts: width, yOff, offset (sideways), colour,
       shadeVary (bool). Quads go to the chunk builder of their midpoint. */
    _ribbon: function (frames, opts, builderAt) {
      var hw = opts.width / 2, off = opts.offset || 0;
      var left = [], right = [];
      for (var i = 0; i < frames.length; i++) {
        var f = frames[i];
        var cx = f.x + f.nx * off, cz = f.z + f.nz * off;
        var m = hw * (off === 0 ? f.miter : 1);
        left.push([cx + f.nx * m, f.h - H3D.Y0 + opts.yOff, cz + f.nz * m]);
        right.push([cx - f.nx * m, f.h - H3D.Y0 + opts.yOff, cz - f.nz * m]);
      }
      for (var s = 0; s < frames.length - 1; s++) {
        var midX = (frames[s].x + frames[s + 1].x) / 2;
        var midZ = (frames[s].z + frames[s + 1].z) / 2;
        var shade = opts.shadeVary
          ? 0.95 + U.noise2(midX * 3.1, midZ * 3.1) * 0.1 : 1;
        builderAt(midX, midZ).quad(
          left[s], right[s], right[s + 1], left[s + 1], opts.colour, shade);
      }
      return { left: left, right: right };
    },

    _disc: function (f, radius, yOff, colour, builderAt) {
      var b = builderAt(f.x, f.z);
      var cy = f.h - H3D.Y0 + yOff, seg = 10;
      for (var i = 0; i < seg; i++) {
        var a0 = i / seg * Math.PI * 2, a1 = (i + 1) / seg * Math.PI * 2;
        b.tri([f.x, cy, f.z],
              [f.x + Math.cos(a0) * radius, cy, f.z + Math.sin(a0) * radius],
              [f.x + Math.cos(a1) * radius, cy, f.z + Math.sin(a1) * radius],
              colour, 1);
      }
    },

    // Use the renderer's exact mitered edges, corner discs and quad diagonal.
    visitSurface: function (road, visit) {
      var sink = {
        tri: function (a,b,c) { visit(a,b,c,road.bridge); },
        quad: function (a,b,c,d) { sink.tri(a,b,c); sink.tri(a,c,d); }
      };
      this._buildRoad(road, null, function () { return sink; }, null);
    },

    _buildRoad: function (road, hf, builderAt, lampPts) {
      var pts = road.pts || [];
      if (pts.length < 2) return;
      var cls = this.classOf(road.type);
      var width = this._width(road, cls);
      var frames = this._frames(pts);
      var bridge = !!road.bridge;

      var outside;
      if (cls === 'main' || cls === 'minor') {
        outside = this._ribbon(frames, { width: width + (cls === 'main' ? 1.7 : 1.2),
          yOff: 0.03, colour: cls === 'main' ? C.mainCase : C.minorCase }, builderAt);
      }
      var surface = bridge ? C.deck
        : /^(dirt|ground|unpaved|gravel|earth)$/.test(road.surface) ? C.path
        : cls === 'main' ? C.main
        : cls === 'minor' ? C.minor
        : road.type === 'steps' ? C.steps
        : (road.type === 'rail' || road.type === 'old_rail_trail') ? C.rail
        : C.path;
      var pavement = this._ribbon(frames, { width: width, yOff: 0.06,
        colour: surface, shadeVary: cls !== 'path' }, builderAt);

      // Cover wedge gaps where two ways end at a shared node.
      [0, frames.length - 1].forEach(function (i) {
        if (road.nodes && road.nodes[i] != null)
          this._disc(frames[i], width / 2, 0.06, surface, builderAt);
      }, this);
      // Overlap discs at sharp joints so corners have no wedge gaps.
      for (var i = 1; i < frames.length - 1; i++) {
        var d1x = pts[i][0] - pts[i - 1][0], d1z = pts[i][1] - pts[i - 1][1];
        var d2x = pts[i + 1][0] - pts[i][0], d2z = pts[i + 1][1] - pts[i][1];
        var l1 = Math.hypot(d1x, d1z) || 1, l2 = Math.hypot(d2x, d2z) || 1;
        var cosA = (d1x * d2x + d1z * d2z) / (l1 * l2);
        if (cosA < 0.90) { // turn sharper than ~26 degrees
          this._disc(frames[i], width / 2, 0.045, surface, builderAt);
        }
      }

      // Close the cut edge down to the hillside without widening the road.
      if (hf && !bridge) {
        var rim = outside || pavement;
        for (const edge of [rim.left,rim.right]) {
          for (let j=1;j<edge.length;j++) {
            const a=edge[j-1], b=edge[j];
            const bottom=p=>[p[0],Math.min(p[1],hf.heightAt(p[0],p[2])-H3D.Y0)-1,p[2]];
            builderAt((a[0]+b[0])/2,(a[2]+b[2])/2).quad(a,b,bottom(b),bottom(a),C.minorCase,.85);
          }
        }
      }
      if (!hf) return; // paint and railings are not walking surfaces
      if (cls === 'main' && !bridge) {
        // Edge lines + centre dashes (geometry, merged - no texture needed).
        var eo = width / 2 - 0.3;
        this._ribbon(frames, { width: 0.14, yOff: 0.085, offset: eo,
          colour: C.edge }, builderAt);
        this._ribbon(frames, { width: 0.14, yOff: 0.085, offset: -eo,
          colour: C.edge }, builderAt);
        this._dashes(frames, builderAt);
      }
      if (bridge) this._buildBridge(road, frames, width, hf, builderAt);
      if (cls === 'main') this._collectLamps(frames, width, lampPts);
    },

    _dashes: function (frames, builderAt) {
      var dashLen = 3, period = 7.5, hw = 0.09;
      for (var s = 0; s < frames.length - 1; s++) {
        var f0 = frames[s], f1 = frames[s + 1];
        var segLen = f1.dist - f0.dist;
        if (segLen <= 0) continue;
        // Walk dash boundaries that fall inside this segment.
        var start = Math.ceil(f0.dist / period) * period;
        for (var d = start; d < f1.dist; d += period) {
          var t0 = (d - f0.dist) / segLen;
          var t1 = Math.min(1, (d + dashLen - f0.dist) / segLen);
          if (t1 <= t0) continue;
          var ax = U.lerp(f0.x, f1.x, t0), az = U.lerp(f0.z, f1.z, t0);
          var bx = U.lerp(f0.x, f1.x, t1), bz = U.lerp(f0.z, f1.z, t1);
          var ay = U.lerp(f0.h, f1.h, t0) - H3D.Y0 + 0.09;
          var by = U.lerp(f0.h, f1.h, t1) - H3D.Y0 + 0.09;
          var nx = f0.nx * hw, nz = f0.nz * hw;
          builderAt((ax + bx) / 2, (az + bz) / 2).quad(
            [ax + nx, ay, az + nz], [ax - nx, ay, az - nz],
            [bx - nx, by, bz - nz], [bx + nx, by, bz + nz], C.dash, 1);
        }
      }
    },

    _buildBridge: function (road, frames, width, hf, builderAt) {
      var hw = width / 2;
      // Side fascia: vertical strip from deck edge down 0.85m.
      for (var side = -1; side <= 1; side += 2) {
        for (var s = 0; s < frames.length - 1; s++) {
          var f0 = frames[s], f1 = frames[s + 1];
          var top = function (f) {
            return [f.x + f.nx * hw * side, f.h - H3D.Y0 + 0.06,
                    f.z + f.nz * hw * side];
          };
          var t0 = top(f0), t1 = top(f1);
          var b0 = [t0[0], t0[1] - 0.85, t0[2]];
          var b1 = [t1[0], t1[1] - 0.85, t1[2]];
          builderAt((f0.x + f1.x) / 2, (f0.z + f1.z) / 2)
            .quad(t0, t1, b1, b0, C.fascia, 1);
        }
        // Top rail ribbon + mid rail.
        this._ribbon(frames, { width: 0.16, yOff: 1.05,
          offset: side * (hw - 0.12), colour: C.railBar }, builderAt);
        this._ribbon(frames, { width: 0.1, yOff: 0.58,
          offset: side * (hw - 0.12), colour: C.railBar }, builderAt);
      }
      // Rail posts every ~8m, piers every ~25m down to the terrain.
      var nextPost = 0, nextPier = 12;
      for (var i = 0; i < frames.length; i++) {
        var f = frames[i];
        if (f.dist >= nextPost) {
          nextPost = f.dist + 8;
          for (var sd = -1; sd <= 1; sd += 2) {
            builderAt(f.x, f.z).box(
              f.x + f.nx * (hw - 0.12) * sd, f.h - H3D.Y0 + 0.55,
              f.z + f.nz * (hw - 0.12) * sd,
              0.12, 1.1, 0.12, f.dx, f.dz, C.railBar, 1);
          }
        }
        if (f.dist >= nextPier) {
          nextPier = f.dist + 25;
          var ground = hf.heightAt(f.x, f.z);
          var deckBottom = f.h - 0.8;
          if (deckBottom - ground > 1.5) {
            var topY = deckBottom - H3D.Y0, botY = ground - 1 - H3D.Y0;
            builderAt(f.x, f.z).box(
              f.x, (topY + botY) / 2, f.z,
              Math.min(width * 0.55, 3.2), topY - botY, 1.3,
              f.dx, f.dz, C.pier, 1);
          }
        }
      }
    },

    _collectLamps: function (frames, width, lampPts) {
      var next = 20, side = 1;
      for (var i = 0; i < frames.length; i++) {
        var f = frames[i];
        if (f.dist >= next && lampPts.length < 700) {
          next = f.dist + 46; side = -side;
          lampPts.push({
            x: f.x + f.nx * (width / 2 + 0.9) * side,
            z: f.z + f.nz * (width / 2 + 0.9) * side,
            h: f.h
          });
        }
      }
    },

    _buildLamps: function (scene, pts) {
      this.lampGroup = new THREE.Group();
      this.lampGroup.visible = false;
      scene.add(this.lampGroup);
      if (!pts.length) return;
      var dummy = new THREE.Object3D();
      var head = new THREE.InstancedMesh(
        new THREE.SphereGeometry(0.42, 8, 6),
        new THREE.MeshBasicMaterial({ color: 0xffc46b }), pts.length);
      var pole = new THREE.InstancedMesh(
        new THREE.CylinderGeometry(0.07, 0.09, 5.2, 5),
        new THREE.MeshLambertMaterial({ color: U.col(0x2c3136) }), pts.length);
      var glowPos = new Float32Array(pts.length * 3);
      pts.forEach(function (p, i) {
        var y = p.h - H3D.Y0;
        dummy.position.set(p.x, y + 5.3, p.z);
        dummy.rotation.set(0, 0, 0); dummy.scale.set(1, 1, 1);
        dummy.updateMatrix(); head.setMatrixAt(i, dummy.matrix);
        dummy.position.set(p.x, y + 2.6, p.z);
        dummy.updateMatrix(); pole.setMatrixAt(i, dummy.matrix);
        glowPos[i * 3] = p.x; glowPos[i * 3 + 1] = y + 5.3; glowPos[i * 3 + 2] = p.z;
      });
      head.instanceMatrix.needsUpdate = true;
      pole.instanceMatrix.needsUpdate = true;
      head.frustumCulled = false; pole.frustumCulled = false;
      // Soft glow sprite texture (procedural).
      var c = document.createElement('canvas'); c.width = c.height = 64;
      var g = c.getContext('2d');
      var grad = g.createRadialGradient(32, 32, 2, 32, 32, 32);
      grad.addColorStop(0, 'rgba(255,214,150,0.95)');
      grad.addColorStop(0.4, 'rgba(255,190,110,0.35)');
      grad.addColorStop(1, 'rgba(255,190,110,0)');
      g.fillStyle = grad; g.fillRect(0, 0, 64, 64);
      var tex = new THREE.CanvasTexture(c);
      tex.encoding = THREE.sRGBEncoding;
      var gg = new THREE.BufferGeometry();
      gg.setAttribute('position', new THREE.BufferAttribute(glowPos, 3));
      var glow = new THREE.Points(gg, new THREE.PointsMaterial({
        color: 0xffc98a, size: 13, map: tex, transparent: true,
        depthWrite: false, blending: THREE.AdditiveBlending,
        sizeAttenuation: true
      }));
      glow.frustumCulled = false;
      this.lampGroup.add(pole); this.lampGroup.add(head); this.lampGroup.add(glow);
    },

    update: function (camPos) {
      for (var i = 0; i < this.meshes.length; i++) {
        var m = this.meshes[i];
        var d = Math.hypot(m.userData.centerX - camPos.x,
                           m.userData.centerZ - camPos.z);
        m.visible = d - CHUNK * 0.75 <= CULL_DIST;
      }
    },

    setMapType: function (type) {
      this.mapType = type;
      // Streets: pale terrain makes the same roads read stronger; a touch
      // darker tint helps. Night: cool dim tint, lamps on.
      this._mat.color.copy(U.col(
        type === 'night' ? 0xa8bce0 : type === 'streets' ? 0xe8e8e8 : 0xffffff));
      this._mat.needsUpdate = true;
      if (this.lampGroup) this.lampGroup.visible = type === 'night';
    }
  };
})(typeof window !== 'undefined' ? window : globalThis);
