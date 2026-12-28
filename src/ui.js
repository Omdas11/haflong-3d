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
      document.getElementById('attrib').textContent = '© OpenStreetMap contributors · Microsoft · Copernicus WorldDEM-30';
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
      function addBtn(label, x, z, dist, pitch, building) {
        var b = document.createElement('button');
        b.className = 'placeBtn';
        b.textContent = label;
        b.addEventListener('click', function () {
          document.getElementById('menu').classList.remove('open');
          if (building && H3D.App.mode==='fpv' && !H3D.Player.fly) {
            // Face the destination from a dry approach outside its walls.
            const player=H3D.Player, index=player._index;
            for (let r=25;r<=85;r+=15) for(let i=0;i<12;i++) {
              const angle=i*Math.PI/6, dx=Math.sin(angle), dz=Math.cos(angle);
              const a=x+dx*r, c=z+dz*r;
              if(a<hf.minX+10 || a>hf.maxX-10 || c<hf.minZ+10 || c>hf.maxZ-10 ||
                 index.buildingAt(a,c) || index.waterAt(a,c)>hf.heightAt(a,c)) continue;
              H3D.App.goTo(a,c);
              player.yaw=player.tyaw=angle;
              player.pitch=player.tpitch=Math.atan2(hf.heightAt(x,z)-hf.heightAt(a,c)+2,r);
              return;
            }
          }
          H3D.App.goTo(x, z, dist, pitch);
        });
        grid.appendChild(b);
      }
      addBtn('Town overview', cx, cz, 1750, 0.72);
      addBtn('Top-down map', cx, cz, 2400, 1.50);
      var big = (this._world.places || []).filter(function (p) { return p.big; });
      big.forEach(function (p) {
        addBtn(p.name, p.x, p.z, p.building?130:650, 0.68, p.building);
      });
      this._world.places.filter(p=>p.building&&!p.big).forEach(p=>addBtn(p.name,p.x,p.z,110,.61,p.building));
      this._bigPlaces = big;
    },

    // Project world anchors, then lay text out in device-independent pixels.
    // Browser text stays crisp even when the WebGL buffer runs at low resolution.
    _buildLabels: function () {
      const byId=new Map(this._world.buildings.map(b=>[b.id,b]));
      const layer=document.getElementById('worldLabels');
      this._labels=this._world.places.map(p=>{
        const b=byId.get(p.building);
        const el=document.createElement('div');
        el.className='worldName'+(b?' building':'');
        el.textContent=p.name;
        layer.appendChild(el);
        const y=b ? b.roof+3 : this._hf.heightAt(p.x,p.z)-H3D.Y0+(p.big?22:11);
        return {el,anchor:new THREE.Vector3(p.x,y,p.z),big:p.big,building:b};
      });
      for(const entry of this._labels) entry.width=entry.el.offsetWidth;
      for(const entry of this._labels) entry.el.hidden=true;
    },
    updateLabels: function (camera,mode) {
      const w=innerWidth,h=innerHeight,fpv=mode==='fpv', boxes=[];
      camera.updateMatrixWorld();
      const candidates=[];
      const point=new THREE.Vector3();
      for(const item of this._labels) {
        item.visible=false;
        if(!this.labelsOn || !H3D.App.started) continue;
        const d=item.anchor.distanceTo(camera.position);
        if(d>(fpv?(item.big?1450:item.building?850:340):(item.big?4500:1700))) continue;
        point.copy(item.anchor).project(camera);
        if(Math.abs(point.z)>1) continue;
        const x=Math.round((point.x+1)*w/2-item.width/2), y=Math.round((1-point.y)*h/2-31);
        if(x<5 || x+item.width>w-5 || y<(fpv?55:86) || y>h-60) continue;
        if(fpv && ((x<200 && y<110) || (x+item.width>w-112 && y<155) || (y>h-255 && (x<170 || x+item.width>w-95)))) continue;
        if(!fpv && y>h-155 && (x+item.width>w-125 || x<180)) continue;
        if(fpv) {
          // Suppress distant signs visible through a nearby facade.
          let blocked=false;
          for(let step=2;step<Math.min(d,100);step+=2) {
            point.lerpVectors(camera.position,item.anchor,step/d);
            const hit=H3D.Player._index.buildingAt(point.x,point.z);
            if(hit && hit!==item.building && point.y<hit.roof) {blocked=true;break;}
          }
          if(blocked) continue;
        }
        candidates.push({item,x,y,priority:d*(item.big?.42:item.building?.68:1)});
      }
      candidates.sort((a,b)=>a.priority-b.priority);
      for(const {item,x,y} of candidates) {
        if(boxes.length>=(w<600?6:15)) break;
        if(boxes.some(r=>Math.abs(y-r.y)<33 && x<r.right+6 && x+item.width>r.x-6)) continue;
        boxes.push({x,y,right:x+item.width});
        item.visible=true;
        item.el.style.transform='translate('+x+'px,'+y+'px)';
      }
      for(const item of this._labels) item.el.hidden=!item.visible;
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
      this._baseMap=document.createElement('canvas');
      this._baseMap.width=W; this._baseMap.height=H;
      this._baseMap.getContext('2d').drawImage(c,0,0);
      this._mapRoads={path:[],minor:[],main:[]};
      for(const road of world.roads) {
        const path=new Path2D();
        for(const p of road.pts) path.lineTo(p[0],p[1]);
        this._mapRoads[H3D.Roads.classOf(road.type)].push({path,width:road.width});
      }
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
      H3D.Input.clearAll();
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
        g.drawImage(this._baseMap, ox, oy, worldW * scale, worldH * scale);
      }
      // Draw features once at screen resolution. All casings precede all
      // fills so an incoming street cannot cap or outline a crossing.
      g.save();
      g.translate(ox-hf.minX*scale,oy-hf.minZ*scale);
      g.scale(scale,scale);
      const pixel=dpr/scale;
      g.lineJoin=g.lineCap='round';
      g.fillStyle='#347f98';
      for(const lake of this._world.water) {
        g.beginPath();
        for(const p of lake.poly) g.lineTo(...p);
        g.fill();
      }
      g.strokeStyle='#4598b0';
      for(const river of this._world.rivers) {
        g.lineWidth=Math.max(1.25*pixel,river.width);
        g.beginPath();
        for(const p of river.pts) g.lineTo(p[0],p[1]);
        g.stroke();
      }
      if(this.zoom>=2) for(const b of this._world.buildings) {
        g.beginPath();
        for(const ring of b.rings) {
          g.moveTo(...ring[0]);
          for(const p of ring) g.lineTo(...p);
          g.closePath();
        }
        g.fillStyle=b.name?'#f6d699':'#ded5bc'; g.fill('evenodd');
        g.lineWidth=pixel*.7; g.strokeStyle='#4a5143';g.stroke();
      }
      for(const casing of [true,false]) for(const cls of ['path','minor','main']) {
        if(cls==='path' && this.zoom<2) continue;
        g.strokeStyle=casing?'#524b38':cls==='main'?'#f1b453':cls==='path'?'#dfceab':'#fff8e8';
        for(const r of this._mapRoads[cls]) {
          const width=Math.max(r.width,(cls==='main'?2:cls==='minor'?1.3:.85)*pixel);
          g.lineWidth=width+(casing?1.2*pixel:0);
          g.stroke(r.path);
        }
      }
      g.restore();
      // Landmark labels with collision skip.
      g.font = '700 ' + (12 * dpr) + 'px system-ui';
      g.textAlign = 'left'; g.textBaseline = 'middle';
      var drawn = [];
      const labels=this._world.places.filter(p=>p.big || (p.building && this.zoom>=3));
      labels.forEach(function (p) {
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
