'use strict';
/* Player FPV + ground physics.
   Ground = heightAt() exact triangle interpolation (same triangles as the
   terrain mesh), raised to a bridge deck when standing on one, and deep
   water blocks entry. Physics helpers are pure (no THREE/DOM) so they can
   be unit-tested in node. Speeds: walk 4 m/s, sprint 9 m/s, eye 1.7m. */
(function (root) {
  var H3D = root.H3D = root.H3D || {};
  var U = H3D.util;

  var Physics = H3D.Physics = {
    pointInPoly: function (x, z, poly) {
      var inside = false;
      for (var i = 0, j = poly.length - 1; i < poly.length; j = i++) {
        var xi = poly[i][0], zi = poly[i][1];
        var xj = poly[j][0], zj = poly[j][1];
        if ((zi > z) !== (zj > z) &&
            x < (xj - xi) * (z - zi) / (zj - zi) + xi) inside = !inside;
      }
      return inside;
    },

    /* Spatial indexes: bridge segments in a 16m grid hash, water polygons
       with bboxes for cheap prefiltering. */
    createIndex: function (world, hf) {
      var cell = 16, bridgeGrid = {};
      (world.roads || []).forEach(function (road) {
        if (!road.bridge || !road.pts || road.pts.length < 2) return;
        var hw = U.clamp((road.width || 6) / 2, 0.8, 8);
        for (var i = 0; i < road.pts.length - 1; i++) {
          var a = road.pts[i], b = road.pts[i + 1];
          var seg = { ax: a[0], az: a[1], ah: a[2],
                      bx: b[0], bz: b[1], bh: b[2], hw: hw };
          var minCx = Math.floor((Math.min(a[0], b[0]) - hw) / cell);
          var maxCx = Math.floor((Math.max(a[0], b[0]) + hw) / cell);
          var minCz = Math.floor((Math.min(a[1], b[1]) - hw) / cell);
          var maxCz = Math.floor((Math.max(a[1], b[1]) + hw) / cell);
          for (var cx = minCx; cx <= maxCx; cx++) {
            for (var cz = minCz; cz <= maxCz; cz++) {
              var key = cx + ',' + cz;
              (bridgeGrid[key] = bridgeGrid[key] || []).push(seg);
            }
          }
        }
      });
      var waters = (world.water || []).map(function (w) {
        var poly = w.poly || [];
        var minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity;
        poly.forEach(function (p) {
          if (p[0] < minX) minX = p[0]; if (p[0] > maxX) maxX = p[0];
          if (p[1] < minZ) minZ = p[1]; if (p[1] > maxZ) maxZ = p[1];
        });
        return { level: w.level, poly: poly,
                 minX: minX, minZ: minZ, maxX: maxX, maxZ: maxZ };
      }).filter(function (w) { return w.poly.length >= 3; });
      return { cell: cell, bridgeGrid: bridgeGrid, waters: waters, hf: hf };
    },

    /* Highest bridge deck surface at (x,z) that the player could stand on,
       or null. feetH = absolute height of the player's feet; a deck far
       above the feet (walking underneath) does not count. */
    bridgeDeckAt: function (index, x, z, feetH) {
      var key = Math.floor(x / index.cell) + ',' + Math.floor(z / index.cell);
      var segs = index.bridgeGrid[key];
      if (!segs) return null;
      var best = null;
      for (var i = 0; i < segs.length; i++) {
        var s = segs[i];
        var dx = s.bx - s.ax, dz = s.bz - s.az;
        var len2 = dx * dx + dz * dz || 1;
        var t = U.clamp(((x - s.ax) * dx + (z - s.az) * dz) / len2, 0, 1);
        var px = s.ax + dx * t, pz = s.az + dz * t;
        if (Math.hypot(x - px, z - pz) > s.hw) continue;
        var deckH = U.lerp(s.ah, s.bh, t);
        // On/near the deck (approach, standing, small hop), not under it.
        if (feetH < deckH - 1.1) continue;
        if (best === null || deckH > best) best = deckH;
      }
      return best;
    },

    /* Absolute ground height at (x,z): terrain, or bridge deck if higher. */
    groundAt: function (index, x, z, feetH) {
      var terrain = index.hf.heightAt(x, z);
      var deck = this.bridgeDeckAt(index, x, z, feetH);
      if (deck !== null && deck > terrain + 0.25) return deck;
      return terrain;
    },

    /* Water body containing (x,z), or null (bbox prefilter + point-in-poly). */
    waterAt: function (index, x, z) {
      for (var i = 0; i < index.waters.length; i++) {
        var w = index.waters[i];
        if (x < w.minX || x > w.maxX || z < w.minZ || z > w.maxZ) continue;
        if (this.pointInPoly(x, z, w.poly)) return w;
      }
      return null;
    },

    /* Deep water that should block a walking player at feet height feetH:
       inside a water polygon, level well above the bed, feet near/below
       the surface. Shallow edges (wading) and flying are allowed. */
    deepWaterAt: function (index, x, z, feetH) {
      var w = this.waterAt(index, x, z);
      if (!w) return null;
      var bed = index.hf.heightAt(x, z);
      if (w.level > bed + 0.4 && feetH < w.level + 0.3) return w;
      return null;
    }
  };

  var EYE = 1.7;
  var P = H3D.Player = {
    pos: null, vel: null, yaw: 0, pitch: -0.08, tyaw: 0, tpitch: -0.08,
    vy: 0, fly: false, grounded: true, bob: 0, landDip: 0,
    jumpBuffer: 0, coyote: 0, sprintTouch: false, inWater: false,
    _camera: null, _hf: null, _index: null,

    init: function (camera, hf, world) {
      this._camera = camera; this._hf = hf;
      this._index = Physics.createIndex(world, hf);
      this.pos = new THREE.Vector3();
      this.vel = new THREE.Vector3();
    },
    feetH: function () { return this.pos.y + H3D.Y0 - EYE; },
    groundEyeY: function (x, z) {
      var g = Physics.groundAt(this._index, x, z, this.feetH());
      return g - H3D.Y0 + EYE;
    },
    teleport: function (x, z, heightAboveGround) {
      var hf = this._hf;
      x = U.clamp(x, hf.minX + 6, hf.maxX - 6);
      z = U.clamp(z, hf.minZ + 6, hf.maxZ - 6);
      var g = Physics.groundAt(this._index, x, z, Infinity);
      this.pos.set(x, g - H3D.Y0 + EYE + (heightAboveGround || 0), z);
      this.vy = 0; this.vel.set(0, 0, 0); this.grounded = !heightAboveGround;
    },
    setFly: function (f) {
      this.fly = f; this.vy = 0;
      var btn = typeof document !== 'undefined' &&
                document.getElementById('btnFly');
      if (btn) btn.classList.toggle('on', f);
      var down = typeof document !== 'undefined' &&
                 document.getElementById('btnDown');
      if (down) down.style.display = f ? 'block' : 'none';
    },
    jump: function () {
      if (this.fly) return;
      this.jumpBuffer = 0.15; // buffered press still fires on landing
      this._tryJump();
    },
    _tryJump: function () {
      if (this.jumpBuffer <= 0) return;
      if (this.inWater) { // swim up / hop out at the shore
        this.vy = 3.6; this.grounded = false; this.jumpBuffer = 0;
      } else if (this.grounded || this.coyote > 0) {
        this.vy = 8.2; this.grounded = false;
        this.coyote = 0; this.jumpBuffer = 0;
      }
    },

    /* input: {fwd, strafe, sprint, jumpHeld, downHeld} each -1..1 / bool */
    step: function (dt, input, reduceMotion) {
      var hf = this._hf, index = this._index;
      var lookBlend = 1 - Math.exp(-dt * 22);
      this.yaw += (this.tyaw - this.yaw) * lookBlend;
      this.pitch += (this.tpitch - this.pitch) * lookBlend;
      this.jumpBuffer = Math.max(0, this.jumpBuffer - dt);
      this.coyote = this.grounded ? 0.12 : Math.max(0, this.coyote - dt);
      this._tryJump();

      var sprint = input.sprint || this.sprintTouch;
      var speed = this.fly ? (sprint ? 52 : 24) : (sprint ? 9 : 4);
      if (this.inWater && !this.fly) speed = Math.min(speed, 2.2);
      var fwd = input.fwd, strafe = input.strafe;
      var len = Math.hypot(fwd, strafe);
      if (len > 1) { fwd /= len; strafe /= len; }
      var sin = Math.sin(this.yaw), cos = Math.cos(this.yaw);
      var tx = (-sin * fwd + cos * strafe) * speed;
      var tz = (-cos * fwd - sin * strafe) * speed;
      var blend = 1 - Math.exp(-dt * (this.grounded || this.fly ? 10 : 2.4));
      this.vel.x += (tx - this.vel.x) * blend;
      this.vel.z += (tz - this.vel.z) * blend;

      var oldX = this.pos.x, oldZ = this.pos.z;
      var feet = this.feetH();
      var wasDeep = !this.fly &&
        Physics.deepWaterAt(index, oldX, oldZ, feet);
      var self = this;
      function blocked(nx, nz) {
        if (self.fly) return false;
        // Deep water blocks entry (but never traps you inside it).
        if (!wasDeep && Physics.deepWaterAt(index, nx, nz, feet)) return true;
        // Steep step/cliff or bridge side: cannot walk straight up it.
        if (self.grounded) {
          var g = Physics.groundAt(index, nx, nz, feet);
          if (g - feet > 1.25) return true;
        }
        return false;
      }
      var nx = U.clamp(oldX + this.vel.x * dt, hf.minX + 5, hf.maxX - 5);
      var nz = U.clamp(oldZ + this.vel.z * dt, hf.minZ + 5, hf.maxZ - 5);
      if (!blocked(nx, nz)) { this.pos.x = nx; this.pos.z = nz; }
      else if (!blocked(nx, oldZ)) { this.pos.x = nx; this.vel.z = 0; } // slide
      else if (!blocked(oldX, nz)) { this.pos.z = nz; this.vel.x = 0; } // slide
      else { this.vel.x = 0; this.vel.z = 0; }

      var groundY = this.groundEyeY(this.pos.x, this.pos.z);
      var water = Physics.waterAt(index, this.pos.x, this.pos.z);
      this.inWater = !this.fly && !!water && this.feetH() < water.level + 0.2;
      var wasAir = !this.grounded, fallSpeed = this.vy;

      if (this.fly) {
        if (input.jumpHeld) this.pos.y += speed * 0.72 * dt;
        if (input.downHeld) this.pos.y -= speed * 0.72 * dt;
        if (this.pos.y < groundY) this.pos.y = groundY;
        this.grounded = false;
      } else if (this.inWater && water) {
        // Buoyancy: sink slowly, float with feet ~0.9m under the surface.
        var floatEyeY = water.level - H3D.Y0 + EYE - 0.9;
        this.vy -= 7 * dt;
        this.vy = Math.max(this.vy, -1.4);
        this.pos.y += this.vy * dt;
        if (this.vy <= 0 && floatEyeY > groundY && this.pos.y < floatEyeY) {
          this.pos.y = floatEyeY; this.vy = 0; this.grounded = false;
        } else if (this.pos.y <= groundY) {
          this.pos.y = groundY; this.vy = 0; this.grounded = true;
        } else this.grounded = false;
      } else {
        this.vy -= 22 * dt;
        this.pos.y += this.vy * dt;
        if (this.pos.y <= groundY) {
          this.pos.y = groundY;
          if (wasAir && fallSpeed < -5) {
            this.landDip = Math.min(0.3, -fallSpeed * 0.018);
          }
          this.vy = 0; this.grounded = true;
        } else this.grounded = false;
      }

      // Head bob + landing dip + sprint FOV kick.
      var hSpeed = Math.hypot(this.vel.x, this.vel.z);
      if (this.grounded && hSpeed > 0.6) this.bob += dt * hSpeed * 1.5;
      this.landDip *= Math.exp(-dt * 7);
      var bobY = (!reduceMotion && this.grounded)
        ? Math.sin(this.bob * 2) * 0.04 * Math.min(1, hSpeed / 4.5) : 0;
      var cam = this._camera;
      cam.position.set(this.pos.x, this.pos.y + bobY - this.landDip, this.pos.z);
      var baseFov = (typeof window !== 'undefined' &&
                     window.innerWidth < window.innerHeight) ? 72 : 58;
      var targetFov = sprint && hSpeed > 6.5 && !this.fly ? baseFov + 5 : baseFov;
      if (Math.abs(cam.fov - targetFov) > 0.1) {
        cam.fov += (targetFov - cam.fov) * Math.min(1, dt * 6);
        cam.updateProjectionMatrix();
      }
      cam.lookAt(
        this.pos.x - Math.sin(this.yaw) * Math.cos(this.pitch),
        cam.position.y + Math.sin(this.pitch),
        this.pos.z - Math.cos(this.yaw) * Math.cos(this.pitch));
    }
  };
})(typeof window !== 'undefined' ? window : globalThis);
