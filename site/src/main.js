'use strict';
/* Haflong 3D Phase 1 - app boot, scene, orbit camera, map types, main loop.
   Terrain / roads / water correct; no trees, grass, mist, motes, dust,
   satellite or buildings in this phase. */
(function (root) {
  var H3D = root.H3D = root.H3D || {};
  var U = H3D.util;

  function progress(pct, msg) {
    var fill = document.getElementById('loadFill');
    var label = document.getElementById('loadMsg');
    if (fill) fill.style.width = U.clamp(pct, 0, 100) + '%';
    if (label && msg) label.textContent = msg;
  }
  function loadError(err) {
    progress(100, 'Could not load Haflong 3D.');
    var el = document.getElementById('loadErr');
    if (el) {
      el.style.display = 'block';
      el.textContent = (err && err.message ? err.message : String(err)) +
        ' Check your connection and reload the page.';
    }
    if (typeof console !== 'undefined') console.error(err);
  }

  var App = H3D.App = {
    started: false, mode: 'orbit', mapType: 'terrain',
    orbit: {
      target: null, yaw: 0.6, pitch: 0.62, dist: 1900,
      goalYaw: 0.6, goalPitch: 0.62, goalDist: 1900, goal: null
    },
    _renderer: null, _scene: null, _camera: null,
    _world: null, _hf: null, _sky: null, _hemi: null, _sun: null,
    _last: 0, _lastRender: 0, _frame: 0,
    _lastCamPos: null, _lastCamQuat: null,

    boot: function () {
      if (typeof THREE === 'undefined') {
        loadError(new Error('Three.js failed to load (lib/three.min.js).'));
        return;
      }
      var self = this;
      H3D.fetchWorld(progress).then(function (loaded) {
        self._world = loaded.world;
        self._hf = loaded.hf;
        progress(62, 'Building the valley...');
        // Let the progress bar paint before the heavy build.
        return new Promise(function (res) { setTimeout(res, 30); });
      }).then(function () {
        self._setupScene();
        progress(70, 'Laying roads and water...');
        return new Promise(function (res) { setTimeout(res, 30); });
      }).then(async function () {
        H3D.Player.init(self._camera, self._hf, self._world);
        await H3D.Roads.init(self._scene, self._world, self._hf, H3D.Player._index);
        H3D.Water.init(self._scene, self._world, self._hf);
        self._placeSpawn();
        H3D.Travel.init(self._scene);
        progress(78, 'Raising the hills...');
        var focus = self.focusPoint();
        return H3D.Terrain.buildInitial(focus.x, focus.z, function (f) {
          progress(78 + f * 16, 'Raising the hills...');
        });
      }).then(function () {
        progress(96, 'Painting signboards...');
        H3D.UI.init(self._scene, self._world, self._hf);
        H3D.Input.init(self._renderer.domElement);
        self._wireTitleAndModes();
        self.setMapType('terrain');
        self._applyOrbitCam();
        progress(100, 'Ready');
        self._last = performance.now();
        requestAnimationFrame(function (now) { self._tick(now); });
        setTimeout(function () {
          var loading = document.getElementById('loading');
          loading.style.opacity = '0';
          setTimeout(function () { loading.style.display = 'none'; }, 650);
          if (!self.started) {
            document.getElementById('title').style.display = 'flex';
          }
        }, 200);
      }).catch(loadError);
    },

    _setupScene: function () {
      var renderer = new THREE.WebGLRenderer({ antialias: true });
      renderer.outputEncoding = THREE.sRGBEncoding;
      renderer.toneMapping = THREE.ACESFilmicToneMapping;
      renderer.toneMappingExposure = .8;
      renderer.setSize(window.innerWidth, window.innerHeight);
      document.getElementById('app').appendChild(renderer.domElement);
      this._renderer = renderer;
      H3D.Quality.init(renderer);

      var scene = new THREE.Scene();
      scene.background = new THREE.Color(0xa9cbe4);
      // Fog at the draw limit (~2600m): chunks beyond are culled.
      scene.fog = new THREE.Fog(0xbcd3e2, 1150, 2800);
      this._scene = scene;

      var camera = new THREE.PerspectiveCamera(
        window.innerWidth < window.innerHeight ? 66 : 58,
        window.innerWidth / window.innerHeight, 0.5, 12000);
      this._camera = camera;
      this._lastCamPos = new THREE.Vector3(1e9, 0, 0);
      this._lastCamQuat = new THREE.Quaternion();

      this._hemi = new THREE.HemisphereLight(0xe4f2ff, 0x35543c, 0.95);
      scene.add(this._hemi);
      this._sun = new THREE.DirectionalLight(0xffe9c4, 0.85);
      this._sun.position.set(-1600, 2300, 1000);
      scene.add(this._sun);

      this._buildSky(scene);
      H3D.Terrain.init(scene, this._hf);

      var self = this;
      window.addEventListener('resize', function () {
        camera.aspect = window.innerWidth / window.innerHeight;
        if (self.mode !== 'fpv') {
          camera.fov = window.innerWidth < window.innerHeight ? 66 : 58;
        }
        camera.updateProjectionMatrix();
        renderer.setSize(window.innerWidth, window.innerHeight);
        H3D.Quality.forceRender = true;
        if (H3D.UI.mapOpen && H3D.UI.mapOpen()) H3D.UI.drawBigMap();
      });
    },

    /* Procedural sky dome. Custom shader outputs sRGB directly (r128 does
       not apply output encoding to ShaderMaterial), so uniforms are raw. */
    _buildSky: function (scene) {
      var sunDir = this._sun.position.clone().normalize();
      this._sky = {
        uNoise: { value: H3D.noiseMap() },
        uTime: { value: 0 },
        uSunDir: { value: sunDir },
        uTop: { value: new THREE.Color(0x3176b5) },
        uMid: { value: new THREE.Color(0x72b1e1) },
        uHorizon: { value: new THREE.Color(0xd9e6e2) },
        uSunCol: { value: new THREE.Color(0xffe7b8) },
        uNight: { value: 0 }
      };
      var mat = new THREE.ShaderMaterial({
        uniforms: this._sky,
        side: THREE.BackSide, depthWrite: false, fog: false,
        vertexShader:
          'varying vec3 vDir;' +
          'void main(){ vDir = normalize(position);' +
          ' gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
        fragmentShader:
          'uniform sampler2D uNoise; uniform float uTime, uNight;' +
          'uniform vec3 uSunDir, uTop, uMid, uHorizon, uSunCol;' +
          'varying vec3 vDir;' +
          'float hash(vec2 p){ return fract(sin(dot(p, vec2(127.1,311.7))) * 43758.5453123); }' +
          'void main(){' +
          ' vec3 d = normalize(vDir);' +
          ' float h = clamp(d.y, 0.0, 1.0);' +
          ' vec3 col = mix(uHorizon, uMid, smoothstep(0.0, 0.28, h));' +
          ' col = mix(col, uTop, smoothstep(0.22, 0.88, h));' +
          ' float sunAmt = max(dot(d, normalize(uSunDir)), 0.0);' +
          ' float halo = pow(sunAmt, 12.0) * 0.35 + pow(sunAmt, 240.0) * 1.35;' +
          ' col += uSunCol * halo * (1.0 - uNight * 0.75);' +
          `
          if (d.y > .006) {
            vec2 uv=d.xz/(d.y+.115)*.092 + vec2(.0019,.0006)*uTime;
            float base=texture2D(uNoise,uv).r;
            float curl=texture2D(uNoise,uv*3.43-vec2(.0011*uTime,0.)).r;
            float wisps=texture2D(uNoise,uv*10.5).r;
            float mass=.68*base+.23*curl+.09*wisps;
            float coverage=smoothstep(.47,.62,mass)*smoothstep(.006,.08,d.y);
            float sunlight=texture2D(uNoise,uv+uSunDir.xz*.016).r;
            float light=clamp(.5+1.5*(mass-sunlight)+.24*h,0.,1.);
            vec3 cloud=mix(vec3(.63,.72,.82),vec3(1.,.99,.95),light);
            cloud=mix(cloud,vec3(.11,.16,.25)*(.65+.6*light),uNight);
            col=mix(col,cloud,coverage*.96);
          }` +
          ' if (uNight > 0.01 && d.y > 0.02) {' +
          '   vec2 sg = floor(d.xz / (d.y + 0.25) * 140.0);' +
          '   float sr = hash(sg);' +
          '   if (sr > 0.992) {' +
          '     float tw = 0.55 + 0.45 * sin(uTime * 2.4 + sr * 900.0);' +
          '     col += vec3(0.85,0.92,1.0) * tw * smoothstep(0.02, 0.25, d.y) * uNight;' +
          '   }' +
          ' }' +
          ' gl_FragColor = vec4(col, 1.0);' +
          '}'
      });
      var dome = new THREE.Mesh(new THREE.SphereGeometry(8000, 28, 16), mat);
      this._dome=dome;
      dome.frustumCulled = false;
      scene.add(dome);
    },

    _placeSpawn: function () {
      var hf = this._hf;
      var places = this._world.places || [];
      var big = places.filter(function (p) { return p.big; });
      var spawn = null;
      for (var i = 0; i < big.length; i++) {
        if (/market/i.test(big[i].name)) { spawn = big[i]; break; }
      }
      if (!spawn) spawn = big[0] || places[0] || {
        x: (hf.minX + hf.maxX) / 2, z: (hf.minZ + hf.maxZ) / 2
      };
      H3D.Player.teleport(spawn.x, spawn.z, 0);
      H3D.Player.yaw = H3D.Player.tyaw = Math.PI - 0.25;
      H3D.Player.pitch = H3D.Player.tpitch = -0.08;
      // Title/orbit focus: centroid of big places, else map centre.
      var fx = spawn.x, fz = spawn.z;
      if (big.length) {
        fx = 0; fz = 0;
        big.forEach(function (p) { fx += p.x; fz += p.z; });
        fx /= big.length; fz /= big.length;
      }
      this.orbit.target = new THREE.Vector3(
        fx, hf.heightAt(fx, fz) - H3D.Y0, fz);
    },

    focusPoint: function () {
      if (this.mode === 'fpv' && H3D.Player.pos) {
        return { x: H3D.Player.pos.x, z: H3D.Player.pos.z };
      }
      var t = this.orbit.target;
      return t ? { x: t.x, z: t.z }
               : { x: (this._hf.minX + this._hf.maxX) / 2,
                   z: (this._hf.minZ + this._hf.maxZ) / 2 };
    },

    /* ---------- modes / navigation ---------- */
    _wireTitleAndModes: function () {
      var self = this;
      document.getElementById('btnWalk').addEventListener('click', function () {
        self.startGame('fpv');
      });
      document.getElementById('btnOrbit').addEventListener('click', function () {
        self.startGame('orbit');
      });
      document.getElementById('btnTitleMap').addEventListener('click', function () {
        self.startGame('orbit');
        H3D.UI.openMap();
      });
      document.getElementById('modeOrbit').addEventListener('click', function () {
        self.setMode('orbit', true);
      });
      document.getElementById('modeFpv').addEventListener('click', function () {
        self.setMode('fpv', true);
      });
    },
    startGame: function (mode) {
      this.started = true;
      document.getElementById('title').style.display = 'none';
      document.getElementById('hud').style.display = 'block';
      this.setMode(mode, true);
    },
    setMode: function (mode, fullscreen) {
      var hf = this._hf, o = this.orbit;
      if (mode !== 'fpv') H3D.Travel.set('fpv');
      this.mode = mode;
      document.body.classList.toggle('fpv', mode === 'fpv');
      document.getElementById('modeOrbit').classList.toggle('on', mode === 'orbit');
      document.getElementById('modeFpv').classList.toggle('on', mode === 'fpv');
      var fpv = mode === 'fpv';
      document.getElementById('cross').style.display = fpv ? 'block' : 'none';
      document.getElementById('joy').style.display = fpv ? 'block' : 'none';
      document.getElementById('fpvBtns').style.display = fpv ? 'flex' : 'none';
      document.getElementById('menu').classList.remove('open');
      if (fpv) {
        // Drop in at the orbit target when zoomed close to the ground.
        if (this.started && o.dist < 500 && o.target) {
          H3D.Player.teleport(o.target.x, o.target.z, 0);
          H3D.Player.yaw = H3D.Player.tyaw = o.yaw;
          H3D.Player.pitch = H3D.Player.tpitch = -0.06;
        }
        H3D.Player.vy = 0;
        if (H3D.Player.vel) H3D.Player.vel.set(0, 0, 0);
        if (fullscreen) H3D.UI.goFullscreen();
      } else {
        var p = H3D.Player.pos;
        o.target.set(p.x, hf.heightAt(p.x, p.z) - H3D.Y0, p.z);
        o.dist = o.goalDist = 900;
        o.pitch = o.goalPitch = 0.8;
        o.goalYaw = o.yaw;
        o.goal = null;
        if (document.pointerLockElement) document.exitPointerLock();
        if (fullscreen) H3D.UI.exitFullscreen();
        this._camera.fov = window.innerWidth < window.innerHeight ? 66 : 58;
        this._camera.updateProjectionMatrix();
        this._applyOrbitCam();
      }
      H3D.Quality.forceRender = true;
    },
    /* Go-to: orbit flies there; in FPV the player is teleported there. */
    goTo: function (x, z, dist, pitch) {
      var hf = this._hf;
      x = U.clamp(x, hf.minX + 10, hf.maxX - 10);
      z = U.clamp(z, hf.minZ + 10, hf.maxZ - 10);
      if (this.mode === 'fpv') {
        H3D.Player.teleport(x, z, H3D.Player.fly ? 40 : 0);
        H3D.Quality.forceRender = true;
        return;
      }
      var o = this.orbit;
      o.goal = {
        x: x, z: z, y: hf.heightAt(x, z) - H3D.Y0,
        d: dist || 900, p: pitch == null ? 0.72 : pitch, yaw: o.yaw,
        t: 0, sx: o.target.x, sz: o.target.z, sy: o.target.y,
        sd: o.dist, sp: o.pitch, syaw: o.yaw
      };
      o.goalDist = o.goal.d; o.goalPitch = o.goal.p; o.goalYaw = o.yaw;
    },
    panOrbit: function (dx, dy) {
      var o = this.orbit;
      var s = o.dist * 0.0016;
      var fx = -Math.sin(o.yaw), fz = -Math.cos(o.yaw);
      var rx = Math.cos(o.yaw), rz = -Math.sin(o.yaw);
      o.target.x += (-dx * rx + dy * fx) * s;
      o.target.z += (-dx * rz + dy * fz) * s;
      this._clampOrbitTarget();
    },
    _clampOrbitTarget: function () {
      var hf = this._hf, o = this.orbit;
      o.target.x = U.clamp(o.target.x, hf.minX, hf.maxX);
      o.target.z = U.clamp(o.target.z, hf.minZ, hf.maxZ);
      o.target.y = hf.heightAt(o.target.x, o.target.z) - H3D.Y0;
    },
    onEscape: function () {
      if (H3D.UI.mapOpen()) H3D.UI.closeMap();
      else document.getElementById('menu').classList.toggle('open');
    },
    toggleMap: function () {
      if (H3D.UI.mapOpen()) H3D.UI.closeMap();
      else H3D.UI.openMap();
    },

    /* ---------- map types: Terrain / Streets / Night ---------- */
    setMapType: function (type) {
      this.mapType = type;
      H3D.Terrain.setMapType(type);
      H3D.Roads.setMapType(type);
      H3D.Water.setMapType(type);
      H3D.UI.setMapTypeButtons(type);
      var scene = this._scene, sky = this._sky;
      if (type === 'night') {
        scene.background.set(0x0a1626);
        scene.fog.color.set(0x12233a);
        scene.fog.near = 450; scene.fog.far = 2000;
        this._hemi.intensity = 0.5;
        this._sun.intensity = 0.16;
        this._sun.color.set(0x9db8e8);
        sky.uTop.value.set(0x07101f);
        sky.uMid.value.set(0x112038);
        sky.uHorizon.value.set(0x1d2f49);
        sky.uNight.value = 1;
      } else {
        var streets = type === 'streets';
        scene.background.set(streets ? 0xb8d2e8 : 0xa9cbe4);
        scene.fog.color.set(streets ? 0xc9d9e4 : 0xbcd3e2);
        scene.fog.near = streets ? 1500 : 1150;
        scene.fog.far = streets ? 3200 : 2800;
        this._hemi.intensity = 0.95;
        this._sun.intensity = 0.85;
        this._sun.color.set(0xffe9c4);
        sky.uTop.value.set(0x3176b5);
        sky.uMid.value.set(0x72b1e1);
        sky.uHorizon.value.set(0xd9e6e2);
        sky.uNight.value = 0;
      }
      H3D.Quality.forceRender = true;
    },

    _applyOrbitCam: function () {
      var o = this.orbit;
      o.pitch = U.clamp(o.pitch, 0.10, 1.52);
      o.dist = U.clamp(o.dist, 60, 4200);
      var cam = this._camera, t = o.target;
      cam.position.set(
        t.x + o.dist * Math.cos(o.pitch) * Math.sin(o.yaw),
        t.y + o.dist * Math.sin(o.pitch),
        t.z + o.dist * Math.cos(o.pitch) * Math.cos(o.yaw));
      cam.lookAt(t);
    },

    /* ---------- main loop ---------- */
    _tick: function (now) {
      var self = this;
      requestAnimationFrame(function (n) { self._tick(n); });
      if (document.hidden) { this._last = now; return; }
      var rawDt = (now - this._last) / 1000;
      this._last = now;
      var dt = Math.min(0.05, Math.max(0, rawDt)); // physics clamp only
      this._frame++;

      var shouldRender = H3D.Quality.frame(now, this._lastRender);
      var o = this.orbit;

      if (H3D.UI.mapOpen()) return;
      if (!this.started) {
        // Slow cinematic orbit behind the title screen.
        if (!H3D.UI.reduceMotion) o.yaw += dt * 0.03;
        o.pitch = 0.60; o.dist = 1950;
        o.goalYaw = o.yaw; o.goalPitch = o.pitch; o.goalDist = o.dist;
        this._applyOrbitCam();
      } else if (this.mode === 'fpv') {
        const input=H3D.Input.moveState();
        // Smaller travel steps keep the vehicle from skipping narrow banks.
        const steps=H3D.Player.driving ? Math.max(1,Math.ceil(dt*60)) : 1;
        for(let i=0;i<steps;i++) H3D.Player.step(dt/steps,input,H3D.UI.reduceMotion);
        H3D.Travel.update(dt);
      } else {
        if (o.goal) {
          o.goal.t += dt / 1.4;
          var t = Math.min(1, o.goal.t);
          var e = 1 - Math.pow(1 - t, 3);
          o.target.x = U.lerp(o.goal.sx, o.goal.x, e);
          o.target.z = U.lerp(o.goal.sz, o.goal.z, e);
          o.target.y = U.lerp(o.goal.sy, o.goal.y, e);
          o.dist = U.lerp(o.goal.sd, o.goal.d, e);
          o.pitch = U.lerp(o.goal.sp, o.goal.p, e);
          o.yaw = U.lerp(o.goal.syaw, o.goal.yaw, e);
          if (t >= 1) {
            o.goal = null;
            o.goalYaw = o.yaw; o.goalPitch = o.pitch; o.goalDist = o.dist;
          }
        } else {
          // Damping toward input goals.
          var b = 1 - Math.exp(-dt * 9);
          o.yaw += (o.goalYaw - o.yaw) * b;
          o.pitch += (o.goalPitch - o.pitch) * b;
          o.dist += (o.goalDist - o.dist) * b;
          var pan = H3D.Input.orbitPanKeys();
          if (pan.fwd || pan.strafe) {
            var sp = o.dist * 0.55 * dt;
            var fx = -Math.sin(o.yaw), fz = -Math.cos(o.yaw);
            var rx = Math.cos(o.yaw), rz = -Math.sin(o.yaw);
            o.target.x += (fx * pan.fwd + rx * pan.strafe) * sp;
            o.target.z += (fz * pan.fwd + rz * pan.strafe) * sp;
            this._clampOrbitTarget();
          }
        }
        this._applyOrbitCam();
      }

      // World streaming + animation (time-sliced chunk builds).
      var focus = this.focusPoint();
      H3D.Terrain.update(focus.x, focus.z, this._camera.position, now);
      if (this._frame % 10 === 0) H3D.Roads.update(this._camera.position);
      var sec = now * 0.001;
      this._dome.position.copy(this._camera.position);
      if (!H3D.UI.reduceMotion) this._sky.uTime.value = sec;
      H3D.Water.update(sec);

      if (this.started) {
        H3D.UI.updateToast(focus.x, focus.z, this.mode);
        if (this._frame % 6 === 0) {
          var span = this.mode === 'fpv' ? 750
            : U.clamp(o.dist * 1.5, 800, 4200);
          var heading = this.mode === 'fpv' ? H3D.Player.yaw : o.yaw;
          H3D.UI.drawMinimap(focus.x, focus.z, heading, span);
        }
        if (this._frame % 3 === 0) {
          H3D.UI.updateLabels(this._camera, this.mode, o.dist);
        }
        if (this._frame % 30 === 0) H3D.UI.updateFpsMeter();
      } else if (this._frame % 3 === 0) {
        H3D.UI.updateLabels(this._camera, 'orbit', o.dist);
      }

      // Eco idle throttle: nothing moved, nothing queued -> skip the draw.
      var camMoved =
        this._camera.position.distanceToSquared(this._lastCamPos) > 1e-4 ||
        Math.abs(this._camera.quaternion.dot(this._lastCamQuat)) < 0.999999;
      var busy = H3D.Terrain.queue.length > 0 || !!o.goal || !this.started;
      if (!shouldRender) return;
      if (H3D.Quality.mode === 'eco' && this.started &&
          !H3D.Quality.forceRender && !camMoved && !busy &&
          now - this._lastRender < 500) return;

      this._renderer.render(this._scene, this._camera);
      this._lastCamPos.copy(this._camera.position);
      this._lastCamQuat.copy(this._camera.quaternion);
      this._lastRender = now;
      H3D.Quality.forceRender = false;
    }
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function () { App.boot(); });
  } else {
    App.boot();
  }
})(typeof window !== 'undefined' ? window : globalThis);
