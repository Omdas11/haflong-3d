'use strict';
/* UI: hamburger menu (go-to places, map types, layers, quality, sound),
   landmark labels, vector minimap + full map (pre-rendered offscreen:
   height shading + water + roads), nearest-place toast, attribution.
   No satellite imagery anywhere. */
(function (root) {
  var H3D = root.H3D = root.H3D || {};
  var U = H3D.util;

  var UI = H3D.UI = {
    labelsOn: true, reduceMotion: false,
    _world: null, _hf: null, _scene: null,
    _labelGroup: null, _labels: [], _pins: null,
    _mapCanvas: null, _mapFit: null, _toastName: '',
    _toastX: 1e9, _toastZ: 1e9, _audio: null, _soundOn: false,

    init: function (scene, world, hf) {
      this._scene = scene; this._world = world; this._hf = hf;
      this._buildAttribution();
      this._buildPlaceButtons();
      this._buildLabels();
      this._prerenderMap();
      this._wireMenu();
      this._wireBigMap();
    },

    /* ---------- attribution (strings come from world.json) ---------- */
    _buildAttribution: function () {
      var lines = (this._world.meta && this._world.meta.attribution) || [];
      var text = lines.join('. ') + '.';
      document.getElementById('attrib').textContent = '© OpenStreetMap contributors · Copernicus WorldDEM-30';
      document.getElementById('titleFoot').textContent =
        'Real roads, hills and water. 1 unit = 1 metre. ' + text;
      document.getElementById('menuCredits').textContent = text +
        ' Road widths estimated by type where OSM has none.' +
        ' Source: github.com/Omdas11/haflong-3d';
    },

    /* ---------- go-to places: fixed views + big places ---------- */
    _buildPlaceButtons: function () {
      var grid = document.getElementById('placeGrid');
      grid.innerHTML = '';
      var hf = this._hf;
      var cx = (hf.minX + hf.maxX) / 2, cz = (hf.minZ + hf.maxZ) / 2;
      var self = this;
      function addBtn(label, x, z, dist, pitch) {
        var b = document.createElement('button');
        b.className = 'placeBtn';
        b.textContent = label;
        b.addEventListener('click', function () {
          document.getElementById('menu').classList.remove('open');
          H3D.App.goTo(x, z, dist, pitch);
        });
        grid.appendChild(b);
      }
      addBtn('Town overview', cx, cz, 1750, 0.72);
      addBtn('Top-down map', cx, cz, 2400, 1.50);
      var big = (this._world.places || []).filter(function (p) { return p.big; });
      big.slice(0, 12).forEach(function (p) {
        addBtn(p.name, p.x, p.z, 650, 0.68);
      });
      this._bigPlaces = big;
    },

    /* ---------- landmark labels ---------- */
    _makeLabelSprite: function (place) {
      var big = !!place.big;
      var c = document.createElement('canvas');
      c.width = big ? 512 : 384; c.height = big ? 96 : 64;
      var g = c.getContext('2d');
      g.fillStyle = big ? 'rgba(9,42,32,0.88)' : 'rgba(16,44,58,0.80)';
      if (g.roundRect) {
        g.beginPath();
        g.roundRect(4, 8, c.width - 8, c.height - 16, (c.height - 16) / 2);
        g.fill();
      } else g.fillRect(4, 8, c.width - 8, c.height - 16);
      g.fillStyle = '#f6efdd';
      g.font = '700 ' + (big ? 34 : 27) + 'px system-ui,sans-serif';
      g.textAlign = 'center'; g.textBaseline = 'middle';
      g.fillText(place.name, c.width / 2, c.height / 2 + 1, c.width - 24);
      var tex = new THREE.CanvasTexture(c);
      tex.encoding = THREE.sRGBEncoding;
      tex.anisotropy = 4;
      var sp = new THREE.Sprite(new THREE.SpriteMaterial({
        map: tex, depthTest: true, transparent: true
      }));
      var ground = this._hf.heightAt(place.x, place.z);
      sp.position.set(place.x, ground - H3D.Y0 + (big ? 46 : 24), place.z);
      sp.renderOrder = 10;
      sp.userData = { big: big, baseW: big ? 175 : 88, x: place.x, z: place.z };
      return sp;
    },
    _buildLabels: function () {
      this._labelGroup = new THREE.Group();
      this._scene.add(this._labelGroup);
      var places = this._world.places || [];
      var big = places.filter(function (p) { return p.big; });
      var small = places.filter(function (p) { return !p.big; }).slice(0, 80);
      this._labels = [];
      var self = this;
      big.concat(small).forEach(function (p) {
        var sp = self._makeLabelSprite(p);
        self._labelGroup.add(sp);
        self._labels.push(sp);
      });
      // Pins under big landmarks: one instanced mesh, orbit only.
      if (big.length) {
        var dummy = new THREE.Object3D();
        this._pins = new THREE.InstancedMesh(
          new THREE.CylinderGeometry(1.1, 1.1, 46, 6),
          new THREE.MeshBasicMaterial({ color: 0xe9a13b }), big.length);
        big.forEach(function (p, i) {
          var ground = self._hf.heightAt(p.x, p.z);
          dummy.position.set(p.x, ground - H3D.Y0 + 23, p.z);
          dummy.rotation.set(0, 0, 0); dummy.scale.set(1, 1, 1);
          dummy.updateMatrix();
          self._pins.setMatrixAt(i, dummy.matrix);
        });
        this._pins.instanceMatrix.needsUpdate = true;
        this._pins.frustumCulled = false;
        this._scene.add(this._pins);
      }
    },
    /* Distance fade/scale. FPV: big labels only, within 1200m.
       Small labels: nearest ones only, to bound draw calls. */
    updateLabels: function (camera, mode, orbitDist) {
      var show = this.labelsOn;
      this._labelGroup.visible = show;
      if (this._pins) {
        this._pins.visible = show && mode !== 'fpv' && orbitDist < 3200;
      }
      if (!show) return;
      var smallShown = 0;
      // Sort small labels by distance cheaply every call is wasteful;
      // caller throttles this to every few frames.
      var entries = this._labels.map(function (sp) {
        return { sp: sp, d: camera.position.distanceTo(sp.position) };
      });
      entries.sort(function (a, b) { return a.d - b.d; });
      for (var i = 0; i < entries.length; i++) {
        var sp = entries[i].sp, d = entries[i].d, big = sp.userData.big;
        var visible;
        if (mode === 'fpv') visible = big && d < 1200;
        else if (big) visible = d < 4200;
        else visible = d < 1700 && orbitDist < 1900 && smallShown < 24;
        if (!big && visible) smallShown++;
        sp.visible = visible;
        if (!visible) continue;
        var w = mode === 'fpv'
          ? U.clamp(d * 0.055, 7, 46)
          : U.clamp(d * (big ? 0.10 : 0.065), big ? 22 : 12, sp.userData.baseW);
        sp.scale.set(w, w * (big ? 33 / 175 : 15 / 88), 1);
        var fadeFar = mode === 'fpv' ? 1200 : (big ? 3600 : 1700);
        sp.material.opacity = U.clamp(1.5 - d / fadeFar, 0, 1);
      }
    },

    /* ---------- vector map pre-render (minimap + full map share it) ---- */
    _prerenderMap: function () {
      var hf = this._hf, world = this._world;
      var W = 1024;
      var worldW = hf.maxX - hf.minX, worldH = hf.maxZ - hf.minZ;
      var H = Math.max(256, Math.round(W * worldH / worldW));
      var c = document.createElement('canvas');
      c.width = W; c.height = H;
      var g = c.getContext('2d');
      var sx = W / worldW, sz = H / worldH;
      this._mapScale = { sx: sx, sz: sz, W: W, H: H };
      // Height shading, sampled coarse.
      var cells = 160, cw = W / cells, chh = H / Math.max(1, Math.round(cells * worldH / worldW));
      for (var gy = 0; gy * chh < H; gy++) {
        for (var gx = 0; gx < cells; gx++) {
          var x = hf.minX + (gx + 0.5) / cells * worldW;
          var z = hf.minZ + (gy * chh + chh / 2) / H * worldH;
          var h = hf.heightAt(x, z);
          var t = U.clamp((h - hf.minH) / Math.max(1, hf.maxH - hf.minH), 0, 1);
          var r = Math.round(38 + t * 110), gg = Math.round(84 + t * 80),
              b = Math.round(48 + t * 40);
          g.fillStyle = 'rgb(' + r + ',' + gg + ',' + b + ')';
          g.fillRect(gx * cw, gy * chh, cw + 1, chh + 1);
        }
      }
      function px(x) { return (x - hf.minX) * sx; }
      function pz(z) { return (z - hf.minZ) * sz; }
      // Water polygons + rivers.
      g.fillStyle = '#2d7fa8';
      (world.water || []).forEach(function (w) {
        var poly = w.poly || [];
        if (poly.length < 3) return;
        g.beginPath();
        poly.forEach(function (p, i) {
          if (i) g.lineTo(px(p[0]), pz(p[1])); else g.moveTo(px(p[0]), pz(p[1]));
        });
        g.closePath(); g.fill();
      });
      g.strokeStyle = '#3f96bd'; g.lineCap = 'round'; g.lineJoin = 'round';
      (world.rivers || []).forEach(function (river) {
        var pts = river.pts || [];
        if (pts.length < 2) return;
        g.lineWidth = Math.max(1.4, (river.width || 4) * sx);
        g.beginPath();
        pts.forEach(function (p, i) {
          if (i) g.lineTo(px(p[0]), pz(p[1])); else g.moveTo(px(p[0]), pz(p[1]));
        });
        g.stroke();
      });
      // Roads: minor first, then main on top. Paths skipped on the map.
      var roads = world.roads || [];
      function drawRoads(cls, style, minW, scaleW) {
        g.strokeStyle = style;
        roads.forEach(function (road) {
          if (H3D.Roads.classOf(road.type) !== cls) return;
          var pts = road.pts || [];
          if (pts.length < 2) return;
          g.lineWidth = Math.max(minW, (road.width || 5) * sx * scaleW);
          g.beginPath();
          pts.forEach(function (p, i) {
            if (i) g.lineTo(px(p[0]), pz(p[1])); else g.moveTo(px(p[0]), pz(p[1]));
          });
          g.stroke();
        });
      }
      drawRoads('minor', 'rgba(246,239,221,0.75)', 1.1, 0.8);
      drawRoads('main', 'rgba(233,161,59,0.95)', 2.0, 0.9);
      this._mapCanvas = c;
    },
    _worldToMapPx: function (x, z) {
      return [(x - this._hf.minX) * this._mapScale.sx,
              (z - this._hf.minZ) * this._mapScale.sz];
    },

    drawMinimap: function (focusX, focusZ, headingYaw, span) {
      var canvas = document.getElementById('minimap');
      var g = canvas.getContext('2d');
      var w = canvas.width, h = canvas.height;
      g.fillStyle = '#1d4034'; g.fillRect(0, 0, w, h);
      if (this._mapCanvas) {
        var ms = this._mapScale;
        var srcW = span * ms.sx, srcH = span * ms.sz;
        var c = this._worldToMapPx(focusX, focusZ);
        g.drawImage(this._mapCanvas,
          c[0] - srcW / 2, c[1] - srcH / 2, srcW, srcH, 0, 0, w, h);
      }
      // Heading arrow (north-up map; yaw 0 = looking north/-z).
      g.save();
      g.translate(w / 2, h / 2);
      g.rotate(-headingYaw);
      g.fillStyle = '#e9a13b'; g.strokeStyle = '#0b2e24'; g.lineWidth = 2;
      g.beginPath();
      g.moveTo(0, -12); g.lineTo(8, 9); g.lineTo(0, 4); g.lineTo(-8, 9);
      g.closePath(); g.fill(); g.stroke();
      g.restore();
      g.fillStyle = '#fff'; g.font = '700 15px system-ui';
      g.textAlign = 'center';
      g.fillText('N', w / 2, 17);
    },

    /* ---------- full map overlay: fit whole map, letterboxed ---------- */
    openMap: function () {
      if (document.pointerLockElement) document.exitPointerLock();
      this.zoom=1; this.offset=[0,0]; this.pick=null;
      this._pointers.clear();
      document.getElementById('spawn').disabled=true;
      document.getElementById('mapHint').textContent='Pinch or scroll to zoom · Drag to pan · Tap a spot';
      document.getElementById('mapOverlay').classList.add('open');
      this.drawBigMap();
    },
    closeMap: function () {
      document.getElementById('mapOverlay').classList.remove('open');
    },
    mapOpen: function () {
      return document.getElementById('mapOverlay').classList.contains('open');
    },
    drawBigMap: function () {
      var canvas = document.getElementById('bigMap');
      var rect = canvas.getBoundingClientRect();
      var dpr = window.devicePixelRatio || 1;
      canvas.width = Math.max(50, rect.width * dpr);
      canvas.height = Math.max(50, rect.height * dpr);
      var g = canvas.getContext('2d');
      var w = canvas.width, h = canvas.height;
      var hf = this._hf;
      var worldW = hf.maxX - hf.minX, worldH = hf.maxZ - hf.minZ;
      // Min scale = whole map fits (letterbox), never Math.max crop.
      var scale = Math.min(w / worldW, h / worldH)*this.zoom;
      function bound(v,gap) { return gap>=0 ? gap/2 : U.clamp(v,gap,0); }
      var ox=bound(this.offset[0],w-worldW*scale), oy=bound(this.offset[1],h-worldH*scale);
      this.offset=[ox,oy];
      document.getElementById('zoomIn').disabled=this.zoom>=32;
      document.getElementById('zoomOut').disabled=this.zoom<=1;
      this._mapFit = { scale: scale, ox: ox, oy: oy, dpr: dpr };
      g.fillStyle = '#0e3527'; g.fillRect(0, 0, w, h);
      if (this._mapCanvas) {
        g.drawImage(this._mapCanvas, ox, oy, worldW * scale, worldH * scale);
      }
      if(this.zoom>1) {
        // Keep narrow paths and bridge decks crisp when picking a spawn.
        g.save();
        g.translate(ox-hf.minX*scale,oy-hf.minZ*scale);
        g.scale(scale,scale);
        g.lineCap=g.lineJoin='round';
        for(const road of this._world.roads) {
          g.strokeStyle=road.bridge ? '#fff' : H3D.Roads.classOf(road.type)==='main' ? '#efac47' : '#f6efdd';
          g.lineWidth=Math.max(road.width,1.2*dpr/scale);
          g.beginPath();
          for(const p of road.pts) g.lineTo(p[0],p[1]);
          g.stroke();
        }
        g.restore();
      }
      // Landmark labels with collision skip.
      g.font = '700 ' + (12 * dpr) + 'px system-ui';
      g.textAlign = 'left'; g.textBaseline = 'middle';
      var drawn = [];
      (this._bigPlaces || []).forEach(function (p) {
        var mx = ox + (p.x - hf.minX) * scale;
        var my = oy + (p.z - hf.minZ) * scale;
        if(mx<0 || mx>w || my<0 || my>h) return;
        g.fillStyle = '#e9a13b';
        g.beginPath(); g.arc(mx, my, 4 * dpr, 0, 7); g.fill();
        var tw = g.measureText(p.name).width;
        var tx = mx + 8 * dpr;
        if (tx + tw > w - 6) tx = mx - tw - 8 * dpr;
        var ty = U.clamp(my, 12 * dpr, h - 12 * dpr);
        var clash = drawn.some(function (d) {
          return Math.abs(d[0] - tx) < Math.max(d[2], tw) * 0.85 &&
                 Math.abs(d[1] - ty) < 16 * dpr;
        });
        if (clash) return;
        drawn.push([tx, ty, tw]);
        g.fillStyle = 'rgba(9,42,32,0.78)';
        g.fillRect(tx - 4 * dpr, ty - 9 * dpr, tw + 8 * dpr, 18 * dpr);
        g.fillStyle = '#fff';
        g.fillText(p.name, tx, ty);
      });
      // Player / orbit target marker.
      var f = H3D.App.focusPoint();
      var mx2 = ox + (f.x - hf.minX) * scale;
      var my2 = oy + (f.z - hf.minZ) * scale;
      g.fillStyle = '#ff5252'; g.strokeStyle = '#fff'; g.lineWidth = 2 * dpr;
      g.beginPath(); g.arc(mx2, my2, 7 * dpr, 0, 7); g.fill(); g.stroke();
      g.fillStyle = '#fff'; g.font = '700 ' + (14 * dpr) + 'px system-ui';
      g.textAlign = 'center';
      g.fillText('N', w-16*dpr, 18*dpr);
      if(this.pick) {
        const x=ox+(this.pick.x-hf.minX)*scale, y=oy+(this.pick.z-hf.minZ)*scale;
        g.beginPath(); g.arc(x,y,10*dpr,0,Math.PI*2);
        g.strokeStyle='#082d22'; g.lineWidth=6*dpr; g.stroke();
        g.strokeStyle='#ffce57'; g.lineWidth=3*dpr; g.stroke();
        g.beginPath(); g.arc(x,y,3*dpr,0,Math.PI*2); g.fill();
      }
    },
    _wireBigMap: function () {
      var self = this;
      document.getElementById('minimapWrap').addEventListener('click', function () {
        self.openMap();
      });
      document.getElementById('mapClose').addEventListener('click', function () {
        self.closeMap();
      });
      var canvas = document.getElementById('bigMap');
      const pointers = this._pointers = new Map();
      const hint = document.getElementById('mapHint');
      const spawn = document.getElementById('spawn');
      function point(e) {
        const r=canvas.getBoundingClientRect();
        return [(e.clientX-r.left)*self._mapFit.dpr,(e.clientY-r.top)*self._mapFit.dpr];
      }
      function transform(factor,from,to=from) {
        const f=self._mapFit;
        const zoom=U.clamp(self.zoom*factor,1,32);
        const ratio=zoom/self.zoom;
        self.zoom=zoom;
        self.offset=[to[0]-(from[0]-f.ox)*ratio,to[1]-(from[1]-f.oy)*ratio];
        self.drawBigMap();
      }
      function centre() { return [canvas.width/2,canvas.height/2]; }
      document.getElementById('zoomIn').onclick=()=>transform(2,centre());
      document.getElementById('zoomOut').onclick=()=>transform(.5,centre());
      document.getElementById('fitMap').onclick=()=>transform(1/self.zoom,centre());
      canvas.addEventListener('wheel',function(e) {
        e.preventDefault();
        transform(Math.exp(-e.deltaY*.002),point(e));
      },{passive:false});
      let tap=null;
      canvas.onpointerdown=function(e) {
        if(e.button!==0) return;
        canvas.setPointerCapture(e.pointerId);
        pointers.set(e.pointerId,point(e));
        tap=pointers.size===1 ? point(e) : null;
      };
      function gesture() {
        const [a,b]=pointers.values();
        return b ? [[(a[0]+b[0])/2,(a[1]+b[1])/2],Math.hypot(a[0]-b[0],a[1]-b[1])] : [a,1];
      }
      canvas.onpointermove=function(e) {
        if(!pointers.has(e.pointerId)) return;
        const p=point(e);
        if(tap && Math.hypot(p[0]-tap[0],p[1]-tap[1])<5*self._mapFit.dpr) return;
        tap=null;
        const [from,d]=gesture();
        pointers.set(e.pointerId,p);
        const [to,next]=gesture();
        transform(next/Math.max(1,d),from,to);
      };
      canvas.onlostpointercapture=canvas.onpointercancel=function(e) {
        pointers.delete(e.pointerId); tap=null;
      };
      canvas.onpointerup=function(e) {
        if(!pointers.delete(e.pointerId) || !tap) return;
        tap=null;
        const [cx,cy]=point(e), f=self._mapFit, h=self._hf;
        const x=h.minX+(cx-f.ox)/f.scale, z=h.minZ+(cy-f.oy)/f.scale;
        if(x<h.minX || x>h.maxX || z<h.minZ || z>h.maxZ) return;
        const p=self.pick=H3D.Physics.safeSpawn(H3D.Player._index,x,z);
        spawn.disabled=!p;
        const distance=p && Math.round(Math.hypot(p.x-x,p.z-z));
        hint.textContent=!p ? 'Choose a spot closer to land' :
          distance ? 'Safe landing marked '+distance+' m away' :
          'Spot marked · Tap again to change it';
        self.drawBigMap();
      };
      spawn.onclick=function() {
        if(!self.pick) return;
        self.closeMap();
        H3D.App.setMode('fpv',false);
        H3D.Player.setFly(false);
        H3D.Player.teleport(self.pick.x,self.pick.z,0);
        H3D.Player.pitch=H3D.Player.tpitch=-.12;
        H3D.Terrain.evaluate(self.pick.x,self.pick.z,self.pick.x,self.pick.z);
        H3D.Terrain.processQueue(6);
        H3D.Roads.update(H3D.Player.pos);
      };
    },

    /* ---------- nearest-place toast + coords ---------- */
    updateToast: function (x, z, mode) {
      if (Math.abs(x - this._toastX) + Math.abs(z - this._toastZ) < 6) return;
      this._toastX = x; this._toastZ = z;
      var places = this._world.places || [];
      var best = null, bd = Infinity;
      for (var i = 0; i < places.length; i++) {
        var dx = places[i].x - x, dz = places[i].z - z;
        var d2 = dx * dx + dz * dz;
        if (d2 < bd) { bd = d2; best = places[i]; }
      }
      var elev = Math.round(this._hf.heightAt(x, z));
      var name = best && bd < 900 * 900 ? best.name : 'Haflong';
      if (name !== this._toastName) {
        this._toastName = name;
        document.getElementById('placeToast').innerHTML =
          U.esc(name) + ' <small>' + elev + ' m</small>';
      }
      if (mode !== 'fpv') {
        var meta = this._world.meta || {};
        var lat0 = meta.originLat, lon0 = meta.originLon;
        var el = document.getElementById('coords');
        if (lat0 != null && lon0 != null) {
          var lat = lat0 - z / 111320;
          var lon = lon0 + x / (111320 * Math.cos(lat0 * Math.PI / 180));
          el.textContent = lat.toFixed(5) + ', ' + lon.toFixed(5) +
                           ' | ' + elev + ' m';
        } else {
          el.textContent = elev + ' m';
        }
      }
    },

    /* ---------- menu wiring ---------- */
    _wireMenu: function () {
      var self = this;
      var menu = document.getElementById('menu');
      document.getElementById('menuBtn').addEventListener('click', function () {
        menu.classList.add('open');
        var f = menu.querySelector('button');
        if (f) f.focus({ preventScroll: true });
      });
      document.getElementById('menuClose').addEventListener('click', function () {
        menu.classList.remove('open');
      });
      document.querySelectorAll('#mapTypes button').forEach(function (b) {
        b.addEventListener('click', function () {
          H3D.App.setMapType(b.dataset.map);
        });
      });
      document.querySelectorAll('#qualitySeg [data-q]').forEach(function (b) {
        b.addEventListener('click', function () {
          document.querySelectorAll('#qualitySeg [data-q]').forEach(function (x) {
            x.classList.toggle('on', x === b);
          });
          H3D.Quality.setMode(b.dataset.q);
        });
      });
      document.getElementById('btnLabels').addEventListener('click', function () {
        self.labelsOn = !self.labelsOn;
        this.classList.toggle('on', self.labelsOn);
        H3D.Quality.forceRender = true;
      });
      document.getElementById('btnMotion').addEventListener('click', function () {
        self.reduceMotion = !self.reduceMotion;
        this.textContent = 'Reduce motion: ' + (self.reduceMotion ? 'On' : 'Off');
        this.classList.toggle('on', self.reduceMotion);
        H3D.Quality.forceRender = true;
      });
      document.getElementById('btnSound').addEventListener('click', function () {
        self._toggleSound(this);
      });
      document.getElementById('btnFull').addEventListener('click', function () {
        if (document.fullscreenElement) UI.exitFullscreen();
        else UI.goFullscreen();
      });
    },
    setMapTypeButtons: function (type) {
      document.querySelectorAll('#mapTypes button').forEach(function (b) {
        b.classList.toggle('on', b.dataset.map === type);
      });
    },
    updateFpsMeter: function () {
      var el = document.getElementById('fpsMeter');
      if (el && document.getElementById('menu').classList.contains('open')) {
        el.textContent = '- ' + Math.round(H3D.Quality.fps) + ' fps';
      }
    },

    /* ---------- generated wind sound, off by default ---------- */
    _toggleSound: function (btn) {
      this._soundOn = !this._soundOn;
      btn.textContent = 'Sound: ' + (this._soundOn ? 'On' : 'Off');
      btn.classList.toggle('on', this._soundOn);
      if (this._soundOn && !this._audio) {
        var AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) return;
        var ctx = new AC();
        var len = ctx.sampleRate * 2;
        var buf = ctx.createBuffer(1, len, ctx.sampleRate);
        var ch = buf.getChannelData(0), last = 0;
        for (var i = 0; i < len; i++) {
          var w = Math.random() * 2 - 1;
          last = (last + 0.02 * w) / 1.02;
          ch[i] = last * 3.2;
        }
        var src = ctx.createBufferSource();
        src.buffer = buf; src.loop = true;
        var filt = ctx.createBiquadFilter();
        filt.type = 'lowpass'; filt.frequency.value = 420;
        var gain = ctx.createGain(); gain.gain.value = 0;
        src.connect(filt); filt.connect(gain); gain.connect(ctx.destination);
        src.start();
        this._audio = { ctx: ctx, gain: gain };
      }
      if (this._audio) {
        this._audio.ctx.resume();
        this._audio.gain.gain.linearRampToValueAtTime(
          this._soundOn ? 0.13 : 0, this._audio.ctx.currentTime + 0.8);
      }
    },

    goFullscreen: function () {
      var el = document.documentElement;
      var req = el.requestFullscreen || el.webkitRequestFullscreen;
      if (req) {
        try {
          var p = req.call(el, { navigationUI: 'hide' });
          if (p && p.catch) p.catch(function () {});
        } catch (e) { /* fullscreen is best-effort */ }
      }
      if (screen.orientation && screen.orientation.lock) {
        var lp = screen.orientation.lock('landscape');
        if (lp && lp.catch) lp.catch(function () {});
      }
    },
    exitFullscreen: function () {
      if (document.fullscreenElement && document.exitFullscreen) {
        var p = document.exitFullscreen();
        if (p && p.catch) p.catch(function () {});
      }
      if (screen.orientation && screen.orientation.unlock) {
        try { screen.orientation.unlock(); } catch (e) { /* ignore */ }
      }
    }
  };
})(typeof window !== 'undefined' ? window : globalThis);
