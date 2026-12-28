'use strict';
/* Player FPV + ground physics.
   Ground = heightAt() exact triangle interpolation (same triangles as the
   terrain mesh), raised to a bridge deck when standing on one, and deep
   water blocks entry. Physics helpers are pure (no THREE/DOM) so they can
   be unit-tested in node. Speeds: walk 6 m/s, sprint 11 m/s, eye 1.7m. */
(function (root) {
  var H3D = root.H3D = root.H3D || {};
  var U = H3D.util;

  // Index the exact top faces emitted by the road and water builders.
  function surfaceGrid() {
    const cells = new Map();
    function key(x,z) { return Math.floor(x/16)*65536 + Math.floor(z/16); }
    function add(a,b,c,bridge) {
      const u=b[0]-a[0], v=b[2]-a[2], s=c[0]-a[0], t=c[2]-a[2];
      const det=u*t-v*s;
      if (Math.abs(det)<1e-10) return;
      const face={x:a[0], z:a[2], h:a[1]+H3D.Y0, dh:b[1]-a[1], eh:c[1]-a[1],
                  u:u/det, v:v/det, s:s/det, t:t/det, bridge};
      const x0=Math.floor(Math.min(a[0],b[0],c[0])/16)*16;
      const z0=Math.floor(Math.min(a[2],b[2],c[2])/16)*16;
      for(let x=x0;x<=Math.max(a[0],b[0],c[0]);x+=16)
        for(let z=z0;z<=Math.max(a[2],b[2],c[2]);z+=16) {
          const k=key(x,z);
          if(!cells.has(k)) cells.set(k,[]);
          cells.get(k).push(face);
        }
    }
    function at(x,z,feet=Infinity) {
      let height=-Infinity;
      const faces=cells.get(key(x,z));
      if(faces) for(const f of faces) {
        const dx=x-f.x, dz=z-f.z;
        const a=dx*f.t-dz*f.s, b=dz*f.u-dx*f.v;
        if(a < -1e-7 || b < -1e-7 || a+b>1.0000001) continue;
        const h=f.h+a*f.dh+b*f.eh;
        if(!f.bridge || h<=feet+1.25) height=Math.max(height,h);
      }
      return height;
    }
    return {add,at};
  }

  var Physics = H3D.Physics = {
    createIndex: function (world,hf) {
      const roads=surfaceGrid(), water=surfaceGrid();
      H3D.Water.visitSurface(world,water.add);
      return {hf,buildingAt:H3D.Buildings.createIndex(world.buildings||[]),addRoad:roads.add,roadAt:roads.at,waterAt:water.at};
    },
    groundAt: function (index,x,z,feet) {
      return Math.max(index.hf.heightAt(x,z),index.roadAt(x,z,feet));
    },
    waterAt: function (index,x,z) {
      const level=index.waterAt(x,z);
      return Number.isFinite(level) ? {level} : null;
    },
    deepWaterAt: function (index,x,z,feet) {
      return index.waterAt(x,z)>this.groundAt(index,x,z,feet)+0.4;
    },
    safeSpawn: function (index,x,z) {
      const h=index.hf;
      x=U.clamp(x,h.minX,h.maxX);
      z=U.clamp(z,h.minZ,h.maxZ);
      if(!index.buildingAt(x,z) && index.waterAt(x,z)<=this.groundAt(index,x,z,Infinity)) return {x,z};
      // Search outwards at roughly 2 m spacing, allowing bridge decks.
      for(let r=2;r<=400;r+=2) {
        for(let a=0;a<2*Math.PI;a+=2/r) {
          const px=x+r*Math.cos(a), pz=z+r*Math.sin(a);
          if(px<h.minX || px>h.maxX || pz<h.minZ || pz>h.maxZ) continue;
          if(!index.buildingAt(px,pz) && index.waterAt(px,pz)<=this.groundAt(index,px,pz,Infinity))
            return {x:px,z:pz};
        }
      }
      return null;
    }
  };

  var EYE = 1.7;
  var P = H3D.Player = {
    walkSpeed: 6, driving: false,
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
      x = U.clamp(x, hf.minX, hf.maxX);
      z = U.clamp(z, hf.minZ, hf.maxZ);
      if (!heightAboveGround) {
        var safe = Physics.safeSpawn(this._index,x,z);
        if (!safe) return;
        x=safe.x; z=safe.z;
      }
      var g = Physics.groundAt(this._index, x, z, Infinity);
      this.pos.set(x, g - H3D.Y0 + EYE + (heightAboveGround || 0), z);
      this.vy = 0; this.vel.set(0, 0, 0); this.grounded = !heightAboveGround;
    },
    setFly: function (f) {
      if (f && this.driving) return;
      if (f && H3D.Travel && H3D.Travel.mode!=='fpv') H3D.Travel.set('fpv');
      if (this.fly && !f && (this._index.buildingAt(this.pos.x,this.pos.z) || Physics.deepWaterAt(this._index,this.pos.x,this.pos.z,Infinity)))
        this.teleport(this.pos.x,this.pos.z,0);
      this.fly = f; this.vy = 0;
      var btn = typeof document !== 'undefined' &&
                document.getElementById('btnFly');
      if (btn) btn.classList.toggle('on', f);
      var down = typeof document !== 'undefined' &&
                 document.getElementById('btnDown');
      if (down) down.style.display = f ? 'block' : 'none';
    },
    jump: function () {
      if (this.fly || this.driving) return;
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
      if (this.driving) {
        const velocity=Math.hypot(this.vel.x,this.vel.z);
        const turn=U.clamp(input.strafe,-1,1)*Math.min(1,velocity/2);
        this.tyaw-=turn*dt*(input.fwd<0?-1:1)*1.55;
      }
      var lookBlend = 1 - Math.exp(-dt * 22);
      this.yaw += (this.tyaw - this.yaw) * lookBlend;
      this.pitch += (this.tpitch - this.pitch) * lookBlend;
      this.jumpBuffer = Math.max(0, this.jumpBuffer - dt);
      this.coyote = this.grounded ? 0.12 : Math.max(0, this.coyote - dt);
      this._tryJump();

      var sprint = input.sprint || this.sprintTouch;
      var speed = this.fly ? (sprint ? 52 : 24) : this.driving ? (sprint ? 25 : 16) : (sprint ? 11 : this.walkSpeed);
      if (this.inWater && !this.fly) speed = Math.min(speed, 2.2);
      var fwd = input.fwd, strafe = input.strafe;
      if (this.driving) {
        strafe=0;
        if (fwd<0) speed=6;
      }
      var len = Math.hypot(fwd, strafe);
      if (len > 1) { fwd /= len; strafe /= len; }
      var sin = Math.sin(this.yaw), cos = Math.cos(this.yaw);
      var tx = (-sin * fwd + cos * strafe) * speed;
      var tz = (-cos * fwd - sin * strafe) * speed;
      var blend = 1 - Math.exp(-dt * (this.grounded || this.fly ? 10 : 2.4));
      if (this.driving) {
        const braking=this.vel.x*tx+this.vel.z*tz<=0;
        blend=1-Math.exp(-dt*(braking?5:1.75));
      }
      this.vel.x += (tx - this.vel.x) * blend;
      this.vel.z += (tz - this.vel.z) * blend;

      var oldX = this.pos.x, oldZ = this.pos.z;
      var feet = this.feetH();
      var wasDeep = !this.fly &&
        Physics.deepWaterAt(index, oldX, oldZ, feet);
      var self = this;
      function blocked(nx, nz) {
        if (self.fly) return false;
        if (index.buildingAt(nx,nz) && !index.buildingAt(oldX,oldZ)) return true;
        // Deep water blocks entry (but never traps you inside it).
        if (!wasDeep && Physics.deepWaterAt(index, nx, nz, feet)) return true;
        // Steep step/cliff or bridge side: cannot walk straight up it.
        if (self.grounded) {
          var g = Physics.groundAt(index, nx, nz, feet);
          if (g - feet > 1.25) return true;
        }
        return false;
      }
      var nx = U.clamp(oldX + this.vel.x * dt, hf.minX, hf.maxX);
      var nz = U.clamp(oldZ + this.vel.z * dt, hf.minZ, hf.maxZ);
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
      } else if (this.grounded && this.vy <= 0 && this.pos.y-groundY <= 1.25) {
        this.pos.y = groundY;
        this.vy = 0;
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
