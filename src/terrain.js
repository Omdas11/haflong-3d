'use strict';
/* Chunked terrain: 256m chunks, 3 LODs (grid step 1 / 4 / 16), skirts,
   frustum culling per mesh (three.js default), distance culling + fog at
   the draw limit, time-sliced (re)build queue (max ~6ms per frame).
   Vertex colours by height + slope; a second, flatter colour set is stored
   per chunk for Streets mode and swapped in without a rebuild.
   Triangle partition matches heightAt(): diagonal a-d. Winding is reversed
   (a-d-b, a-c-d) so faces point up in x-east / y-up / z-south coords. */
(function (root) {
  var H3D = root.H3D = root.H3D || {};
  var U = H3D.util;

  var CHUNK = 256;                 // metres
  var DRAW_DIST = 3000;            // cull chunks farther than this from camera
  var LOD_NEAR = 700, LOD_MID = 1800;

  // Palettes in sRGB hex, converted to linear once (see util.col).
  function pal(hexes) { return hexes.map(function (h) { return U.col(h); }); }
  var PAL = {
    terrain: pal([0x2f5d33, 0x47783d, 0x51813f, 0x658a47, 0x988655]), // low->high
    streets: pal([0xb9c9a4, 0xc2cfa9, 0xc9d3ae, 0xd2d6b4, 0xd9d9bc]),
    rock: U.col(0x7d7264), rockStreets: U.col(0xb0aa9c),
    cliff: U.col(0x5f564b)
  };

  var T = H3D.Terrain = {
    chunks: [], queue: [], mapType: 'terrain',
    _scene: null, _hf: null, _mat: null,
    _lastFocusX: 1e9, _lastFocusZ: 1e9, _lastEval: 0,
    builtCount: 0,

    init: function (scene, hf) {
      this._scene = scene; this._hf = hf;
      this._mat = new THREE.MeshLambertMaterial({
        vertexColors: true, side: THREE.DoubleSide
      });
      H3D.textureGround(this._mat);
      var cellsPerChunk = Math.max(1, Math.round(CHUNK / hf.dx)); // 64 at dx=4
      this._cells = cellsPerChunk;
      var ncx = Math.ceil((hf.nx - 1) / cellsPerChunk);
      var ncz = Math.ceil((hf.nz - 1) / cellsPerChunk);
      this.chunks = [];
      for (var cz = 0; cz < ncz; cz++) {
        for (var cx = 0; cx < ncx; cx++) {
          var i0 = cx * cellsPerChunk, j0 = cz * cellsPerChunk;
          var i1 = Math.min(i0 + cellsPerChunk, hf.nx - 1);
          var j1 = Math.min(j0 + cellsPerChunk, hf.nz - 1);
          this.chunks.push({
            cx: cx, cz: cz, i0: i0, j0: j0, i1: i1, j1: j1,
            centerX: hf.x0 + (i0 + i1) / 2 * hf.dx,
            centerZ: hf.z0 + (j0 + j1) / 2 * hf.dx,
            step: 0, wantStep: 0, mesh: null, queued: false
          });
        }
      }
      return this.chunks.length;
    },

    desiredStep: function (dist, currentStep) {
      var s = (H3D.Quality ? H3D.Quality.lodScale : 1);
      var near = LOD_NEAR * s, mid = LOD_MID * s;
      // Hysteresis: keep current LOD until clearly past a boundary.
      if (currentStep === 1 && dist <= near * 1.18) return 1;
      if (currentStep === 4 && dist <= mid * 1.15 && dist > near * 0.85) return 4;
      if (dist <= near) return 1;
      if (dist <= mid) return 4;
      return 16;
    },

    /* Evaluate LODs around focus, enqueue rebuilds nearest-first,
       cull by camera distance. Cheap; call when focus moved or 2x/sec. */
    evaluate: function (focusX, focusZ, camX, camZ) {
      var jobs = [];
      for (var n = 0; n < this.chunks.length; n++) {
        var ch = this.chunks[n];
        var df = Math.hypot(ch.centerX - focusX, ch.centerZ - focusZ);
        var dc = Math.hypot(ch.centerX - camX, ch.centerZ - camZ);
        ch.distFocus = df;
        var want = (dc - CHUNK * 0.75 > DRAW_DIST && df > DRAW_DIST)
          ? 0 : this.desiredStep(df, ch.step);
        ch.wantStep = want;
        if (ch.mesh) ch.mesh.visible = want !== 0 && dc - CHUNK * 0.75 <= DRAW_DIST + 400;
        if (want !== 0 && want !== ch.step && !ch.queued) {
          ch.queued = true;
          jobs.push(ch);
        }
      }
      jobs.sort(function (a, b) { return a.distFocus - b.distFocus; });
      // New jobs go ahead of stale queued work; dropped jobs must clear
      // their queued flag or they could never be re-queued later.
      var kept = this.queue.filter(function (c) {
        return c.wantStep !== 0 && c.wantStep !== c.step;
      });
      this.queue.forEach(function (c) { c.queued = false; });
      this.queue = jobs.concat(kept).sort((a,b)=>a.distFocus-b.distFocus);
      this.queue.forEach(function (c) { c.queued = true; });
      this._lastFocusX = focusX; this._lastFocusZ = focusZ;
    },

    /* Process the build queue within a millisecond budget. Returns jobs left. */
    processQueue: function (budgetMs) {
      var start = (typeof performance !== 'undefined' ? performance.now() : Date.now());
      while (this.queue.length) {
        var ch = this.queue.shift();
        ch.queued = false;
        if (ch.wantStep === 0 || ch.wantStep === ch.step) continue;
        this._buildChunk(ch, ch.wantStep);
        var now = (typeof performance !== 'undefined' ? performance.now() : Date.now());
        if (now - start >= budgetMs) break;
      }
      return this.queue.length;
    },

    /* Build every chunk within radius of focus before showing the title,
       yielding to the browser between slices so progress can paint. */
    buildInitial: function (focusX, focusZ, onProgress) {
      var self = this;
      this.evaluate(focusX, focusZ, focusX, focusZ);
      var total = this.queue.filter(function (c) {
        return c.distFocus <= LOD_MID;
      }).length || 1;
      var done0 = this.builtCount;
      function slice() {
        return new Promise(function (resolve) {
          self.processQueue(7);
          var nearLeft = self.queue.some(function (c) {
            return c.distFocus <= LOD_MID && c.wantStep !== c.step;
          });
          var done = Math.min(total, self.builtCount - done0);
          if (onProgress) onProgress(done / total);
          if (nearLeft) {
            setTimeout(function () { resolve(slice()); }, 0);
          } else resolve();
        });
      }
      return slice();
    },

    update: function (focusX, focusZ, camPos, now) {
      var moved = Math.hypot(focusX - this._lastFocusX, focusZ - this._lastFocusZ);
      if (moved > 64 || now - this._lastEval > 600) {
        this._lastEval = now;
        this.evaluate(focusX, focusZ, camPos.x, camPos.z);
      }
      if (this.queue.length) this.processQueue(6);
    },

    setMapType: function (type) {
      this.mapType = type;
      var streets = type === 'streets';
      for (var n = 0; n < this.chunks.length; n++) {
        var ch = this.chunks[n];
        if (!ch.mesh) continue;
        var attr = streets ? ch.mesh.geometry.userData.colorStreets
                           : ch.mesh.geometry.userData.colorTerrain;
        if (attr) ch.mesh.geometry.setAttribute('color', attr);
      }
      // Night is the terrain palette under dim blue light + tint.
      this._mat.color.copy(U.col(type === 'night' ? 0x8fa3c8 : 0xffffff));
      this._mat.needsUpdate = true;
    },

    _colourAt: function (x, z, h, slope, out, outStreets) {
      var hf = this._hf;
      var t = U.clamp((h - hf.minH) / Math.max(1, hf.maxH - hf.minH), 0, 1);
      // Honest hill colours: valley green -> dry high ground, rock on steep.
      var vary = 0.74 + U.noise2(x, z) * 0.36 + U.noise2(x*6,z*6) * 0.16;
      this._ramp(PAL.terrain, t, out);
      var rockAmt = U.smoothstep(0.55, 1.15, slope);
      out.lerp(PAL.rock, rockAmt * 0.85);
      out.lerp(PAL.cliff, U.smoothstep(1.2, 2.0, slope) * 0.6);
      out.multiplyScalar(vary);
      this._ramp(PAL.streets, t, outStreets);
      outStreets.lerp(PAL.rockStreets, rockAmt * 0.7);
      outStreets.multiplyScalar(0.97 + U.noise2(x, z) * 0.06);
    },
    _ramp: function (cols, t, out) {
      var f = t * (cols.length - 1);
      var i = Math.min(cols.length - 2, Math.floor(f));
      out.copy(cols[i]).lerp(cols[i + 1], f - i);
      return out;
    },

    // Retain 4 m cells touching a road or water at every distance. Split
    // coarse tiles at finer neighbours' edge vertices to avoid T-junctions.
    _layout: function (ch, step) {
      const hf=this._hf, stride=ch.i1-ch.i0+1, height=ch.j1-ch.j0+1;
      const ids=new Int32Array(stride*height).fill(-1);
      const points=[], tiles=[], idx=[], perimeter=[];
      function vertex(x,z) {
        const k=z*stride+x;
        if(ids[k]<0) { ids[k]=points.length; points.push([x+ch.i0,z+ch.j0]); }
        return ids[k];
      }
      function tile(x,z,n) {
        if(x>=stride-1 || z>=height-1) return;
        let split=x+n>=stride || z+n>=height;
        if(n>1 && !split && hf.detail) {
          for(let j=0;j<n && !split;j++) {
            const k=(ch.j0+z+j)*hf.nx+ch.i0+x;
            for(let i=0;i<n;i++) if(hf.detail[k+i]) { split=true; break; }
          }
        }
        if(split && n>1) {
          const m=n/2;
          tile(x,z,m); tile(x+m,z,m); tile(x,z+m,m); tile(x+m,z+m,m);
          return;
        }
        const a=vertex(x,z), b=vertex(x+n,z), c=vertex(x,z+n), d=vertex(x+n,z+n);
        if(n===1) idx.push(a,d,b,a,c,d);
        else tiles.push([x,z,n]);
      }
      for(let z=0;z<height-1;z+=step)
        for(let x=0;x<stride-1;x+=step) tile(x,z,step);
      for(let x=0;x<stride-1;x++) perimeter.push(vertex(x,0));
      for(let z=0;z<height-1;z++) perimeter.push(vertex(stride-1,z));
      for(let x=stride-1;x>0;x--) perimeter.push(vertex(x,height-1));
      for(let z=height-1;z>0;z--) perimeter.push(vertex(0,z));
      for(const [x,z,n] of tiles) {
        const ring=[];
        function append(k) { if(ids[k]>=0) ring.push(ids[k]); }
        const a=z*stride+x, d=a+n*(stride+1);
        for(let j=0;j<n;j++) append(a+j*stride);
        for(let i=0;i<n;i++) append(a+n*stride+i);
        for(let j=0;j<n;j++) append(d-j*stride);
        for(let i=0;i<n;i++) append(a+n-i);
        if(ring.length===4) idx.push(ring[0],ring[1],ring[2],ring[0],ring[2],ring[3]);
        else {
          const centre=vertex(x+n/2,z+n/2);
          ring.forEach((v,i)=>idx.push(centre,v,ring[(i+1)%ring.length]));
        }
      }
      return {points,idx,perimeter};
    },

    _buildChunk: function (ch, step) {
      var hf = this._hf, dx = hf.dx;
      const {points,idx,perimeter}=this._layout(ch,step);
      const skirtDepth=6+step*2;
      const vertCount=points.length+perimeter.length*2;
      var pos = new Float32Array(vertCount * 3);
      var nrm = new Float32Array(vertCount * 3);
      var colT = new Float32Array(vertCount * 3);
      var colS = new Float32Array(vertCount * 3);
      var cT = new THREE.Color(), cS = new THREE.Color();
      var span = step * dx;
      var v = 0;
      for (const [i,j] of points) {
        var x = hf.x0 + i * dx, z = hf.z0 + j * dx;
        var h = hf.hGrid(i, j);
        // Analytic normal from the heightfield (consistent across LODs).
        var gx = (hf.hGrid(i + step, j) - hf.hGrid(i - step, j)) /
                 ((Math.min(i + step, hf.nx - 1) - Math.max(i - step, 0)) * dx || span);
        var gz = (hf.hGrid(i, j + step) - hf.hGrid(i, j - step)) /
                 ((Math.min(j + step, hf.nz - 1) - Math.max(j - step, 0)) * dx || span);
        var inv = 1 / Math.hypot(gx, 1, gz);
        pos[v * 3] = x; pos[v * 3 + 1] = h - H3D.Y0; pos[v * 3 + 2] = z;
        nrm[v * 3] = -gx * inv; nrm[v * 3 + 1] = inv; nrm[v * 3 + 2] = -gz * inv;
        this._colourAt(x, z, h, Math.hypot(gx, gz), cT, cS);
        colT[v * 3] = cT.r; colT[v * 3 + 1] = cT.g; colT[v * 3 + 2] = cT.b;
        colS[v * 3] = cS.r; colS[v * 3 + 1] = cS.g; colS[v * 3 + 2] = cS.b;
        v++;
      }
      var skirtStart = v;
      for (var p = 0; p < perimeter.length; p++) {
        var src = perimeter[p];
        for (var s2 = 0; s2 < 2; s2++) {
          pos[v * 3] = pos[src * 3];
          pos[v * 3 + 1] = pos[src * 3 + 1] - (s2 ? skirtDepth : 0);
          pos[v * 3 + 2] = pos[src * 3 + 2];
          nrm[v * 3] = nrm[src * 3]; nrm[v * 3 + 1] = 0.2; nrm[v * 3 + 2] = nrm[src * 3 + 2];
          var dark = s2 ? 0.55 : 0.8;
          colT[v * 3] = colT[src * 3] * dark;
          colT[v * 3 + 1] = colT[src * 3 + 1] * dark;
          colT[v * 3 + 2] = colT[src * 3 + 2] * dark;
          colS[v * 3] = colS[src * 3] * dark;
          colS[v * 3 + 1] = colS[src * 3 + 1] * dark;
          colS[v * 3 + 2] = colS[src * 3 + 2] * dark;
          v++;
        }
      }
      for (var p2 = 0; p2 < perimeter.length; p2++) {
        var q = (p2 + 1) % perimeter.length;
        var t0 = skirtStart + p2 * 2, b0 = t0 + 1;
        var t1 = skirtStart + q * 2, b1 = t1 + 1;
        idx.push(t0, b0, t1, t1, b0, b1);
      }
      var geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(pos.subarray(0, v * 3), 3));
      geo.setAttribute('normal', new THREE.BufferAttribute(nrm.subarray(0, v * 3), 3));
      var attrT = new THREE.BufferAttribute(colT.subarray(0, v * 3), 3);
      var attrS = new THREE.BufferAttribute(colS.subarray(0, v * 3), 3);
      geo.userData.colorTerrain = attrT;
      geo.userData.colorStreets = attrS;
      geo.setAttribute('color', this.mapType === 'streets' ? attrS : attrT);
      geo.setIndex(idx);
      geo.computeBoundingSphere();

      if (ch.mesh) {
        ch.mesh.geometry.dispose();
        ch.mesh.geometry = geo;
      } else {
        ch.mesh = new THREE.Mesh(geo, this._mat);
        ch.mesh.matrixAutoUpdate = false;
        this._scene.add(ch.mesh);
      }
      ch.mesh.visible = ch.wantStep !== 0;
      ch.step = step;
      this.builtCount++;
    },

    stats: function () {
      var built = 0, visible = 0;
      this.chunks.forEach(function (c) {
        if (c.mesh) { built++; if (c.mesh.visible) visible++; }
      });
      return { chunks: this.chunks.length, built: built,
               visible: visible, queued: this.queue.length };
    }
  };
})(typeof window !== 'undefined' ? window : globalThis);
