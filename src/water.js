'use strict';
/* Water: flat lake meshes from baked triangulated polygons at their level,
   rivers as ribbons along baked pts. One merged mesh each (2 draw calls).
   Simple animated material: procedural ripple texture slowly scrolling,
   slight transparency; darker at night. No heavy shader. */
(function (root) {
  var H3D = root.H3D = root.H3D || {};
  var U = H3D.util;

  function rippleTexture() {
    var c = document.createElement('canvas'); c.width = c.height = 128;
    var g = c.getContext('2d');
    g.fillStyle = '#808080'; g.fillRect(0, 0, 128, 128);
    for (var i = 0; i < 900; i++) {
      var v = 100 + Math.random() * 90 | 0;
      g.fillStyle = 'rgb(' + v + ',' + v + ',' + v + ')';
      g.fillRect(Math.random() * 128, Math.random() * 128,
                 4 + Math.random() * 14, 1.4);
    }
    var tex = new THREE.CanvasTexture(c);
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    return tex;
  }

  var W = H3D.Water = {
    lakeMesh: null, riverMesh: null, mapType: 'terrain', _tex: null,

    riverEdges: function (river, emit) {
      var pts = river.pts, hw = U.clamp(river.width / 2, 0.7, 14), dist = 0;
      pts.forEach(function (p,i) {
        var a = pts[Math.max(0,i-1)], b = pts[Math.min(pts.length-1,i+1)];
        var dx = b[0]-a[0], dz = b[1]-a[1], k = hw / (Math.hypot(dx,dz) || 1);
        if (i) dist += Math.hypot(p[0]-a[0], p[1]-a[1]);
        var y = p[2] - H3D.Y0;
        emit([p[0]-dz*k,y,p[1]+dx*k], [p[0]+dz*k,y,p[1]-dx*k], i, dist);
      });
    },

    visitSurface: function (world, visit) {
      for (var w of world.water) {
        var t = w.tris;
        for (var i=0; i<t.length; i+=6)
          visit(...[i,i+2,i+4].map(k => [t[k],w.level-H3D.Y0,t[k+1]]));
      }
      for (var river of world.rivers) {
        var a, b;
        this.riverEdges(river, function (l,r,i) {
          if (i) { visit(a,b,r); visit(a,r,l); }
          a=l; b=r;
        });
      }
    },

    init: function (scene, world, hf) {
      // Close exposed sides at the shoreline, including steep cut banks.
      const banks=new H3D.GeoBuilder(), soil=U.col(0x70644b);
      function bank(a,b) {
        const bottom=p=>[p[0],Math.min(p[1],hf.heightAt(p[0],p[2])-H3D.Y0)-2,p[2]];
        banks.quad(a,b,bottom(b),bottom(a),soil,1);
      }
      for(const w of world.water) {
        const rim=w.poly.map(([x,z])=>[x,w.level-H3D.Y0,z]);
        rim.forEach((p,i)=>bank(p,rim[(i+1)%rim.length]));
      }
      for(const r of world.rivers) {
        let a,b;
        this.riverEdges(r,(left,right,i)=>{
          if(i) { bank(a,left); bank(b,right); }
          a=left; b=right;
        });
      }
      const sides=banks.build(new THREE.MeshLambertMaterial({vertexColors:true,side:THREE.DoubleSide}));
      if(sides) scene.add(sides);
      this._tex = rippleTexture();
      this._lakeMat = new THREE.MeshPhongMaterial({
        color: U.col(0x1d6d96), specular: U.col(0xbfe0f2), shininess: 90,
        transparent: true, opacity: 0.88, side: THREE.DoubleSide,
        bumpMap: this._tex, bumpScale: 0.6
      });
      this._riverMat = new THREE.MeshPhongMaterial({
        color: U.col(0x2a7fa8), specular: U.col(0xbfe0f2), shininess: 70,
        transparent: true, opacity: 0.85, side: THREE.DoubleSide,
        bumpMap: this._tex, bumpScale: 0.4
      });

      // Lakes: tris = flat [x1,z1,x2,z2,...] triples at level.
      var pos = [], uv = [], nrm = [];
      (world.water || []).forEach(function (w) {
        var tris = w.tris || [];
        var y = w.level - H3D.Y0;
        for (var i = 0; i + 5 < tris.length; i += 6) {
          for (var k = 0; k < 3; k++) {
            var x = tris[i + k * 2], z = tris[i + k * 2 + 1];
            pos.push(x, y, z); nrm.push(0, 1, 0); uv.push(x / 26, z / 26);
          }
        }
      });
      if (pos.length) {
        var geo = new THREE.BufferGeometry();
        geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
        geo.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
        geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
        geo.computeBoundingSphere();
        this.lakeMesh = new THREE.Mesh(geo, this._lakeMat);
        this.lakeMesh.matrixAutoUpdate = false;
        this.lakeMesh.renderOrder = 2;
        scene.add(this.lakeMesh);
      }

      // Rivers: ribbon per river, merged into one geometry.
      var rPos = [], rUv = [], rNrm = [], rIdx = [];
      (world.rivers || []).forEach(function (river) {
        var pts = river.pts || [];
        if (pts.length < 2) return;
        var base = rPos.length / 3;
        this.riverEdges(river, function (left, right, i, dist) {
          rPos.push(...left, ...right);
          rNrm.push(0, 1, 0, 0, 1, 0);
          rUv.push(0, dist / 18, 1, dist / 18);
          if (i > 0) {
            var s = base + (i - 1) * 2;
            rIdx.push(s, s + 1, s + 3, s, s + 3, s + 2);
          }
        });
      }, this);
      if (rIdx.length) {
        var rGeo = new THREE.BufferGeometry();
        rGeo.setAttribute('position', new THREE.Float32BufferAttribute(rPos, 3));
        rGeo.setAttribute('normal', new THREE.Float32BufferAttribute(rNrm, 3));
        rGeo.setAttribute('uv', new THREE.Float32BufferAttribute(rUv, 2));
        rGeo.setIndex(rIdx);
        rGeo.computeBoundingSphere();
        this.riverMesh = new THREE.Mesh(rGeo, this._riverMat);
        this.riverMesh.matrixAutoUpdate = false;
        this.riverMesh.renderOrder = 2;
        scene.add(this.riverMesh);
      }
    },

    update: function (t) {
      // Gentle scroll of the ripple bump map; cheap "animated-ish" water.
      if (this._tex) {
        this._tex.offset.set((t * 0.008) % 1, (t * 0.013) % 1);
      }
    },

    setMapType: function (type) {
      this.mapType = type;
      if (type === 'night') {
        this._lakeMat.color.copy(U.col(0x0d2f4a));
        this._riverMat.color.copy(U.col(0x123a57));
        this._lakeMat.opacity = 0.94; this._riverMat.opacity = 0.92;
      } else if (type === 'streets') {
        this._lakeMat.color.copy(U.col(0x3f8fb8));
        this._riverMat.color.copy(U.col(0x4b9cc2));
        this._lakeMat.opacity = 0.92; this._riverMat.opacity = 0.9;
      } else {
        this._lakeMat.color.copy(U.col(0x1d6d96));
        this._riverMat.color.copy(U.col(0x2a7fa8));
        this._lakeMat.opacity = 0.88; this._riverMat.opacity = 0.85;
      }
      this._lakeMat.needsUpdate = true;
      this._riverMat.needsUpdate = true;
    }
  };
})(typeof window !== 'undefined' ? window : globalThis);
