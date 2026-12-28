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
      // Lake shores taper down to the bed. No vertical wall at the waterline.
      for(const w of world.water) {
        const rim=w.poly;
        let area=0;
        rim.forEach(([x,z],i)=>{
          const q=rim[(i+1)%rim.length]; area+=x*q[1]-z*q[0];
        });
        const outer=rim.map(([x,z],i)=>{
          const a=rim[(i+rim.length-1)%rim.length],b=rim[(i+1)%rim.length];
          const dx=b[0]-a[0],dz=b[1]-a[1],k=2.5*Math.sign(area)/(Math.hypot(dx,dz)||1);
          const px=x+k*dz,pz=z-k*dx;
          return [px,hf.heightAt(px,pz)-H3D.Y0-.04,pz];
        });
        const edge=rim.map(([x,z])=>[x,w.level-H3D.Y0-.016,z]);
        edge.forEach((p,i)=>{
          const j=(i+1)%edge.length;
          banks.quad(p,edge[j],outer[j],outer[i],soil,1);
        });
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
        vertexColors:true, color: U.col(0x1d6d96), specular: U.col(0xbfe0f2), shininess: 90,
        transparent: true, opacity: 0.88, side: THREE.DoubleSide,
        bumpMap: this._tex, bumpScale: 0.6
      });
      this._riverMat = new THREE.MeshPhongMaterial({
        color: U.col(0x2a7fa8), specular: U.col(0xbfe0f2), shininess: 70,
        transparent: true, opacity: 0.85, side: THREE.DoubleSide,
        bumpMap: this._tex, bumpScale: 0.4
      });

      // Lakes: tris = flat [x1,z1,x2,z2,...] triples at level.
      var pos = [], uv = [], nrm = [], colors=[];
      function patch(a,b,c,level) {
        const v=[a,b,c];
        for(let i=0;i<3;i++) {
          const p=v[i],q=v[(i+1)%3];
          if(Math.hypot(p[0]-q[0],p[1]-q[1])>8) {
            const m=[(p[0]+q[0])/2,(p[1]+q[1])/2],r=v[(i+2)%3];
            // Split the longest edge only, including long thin shoreline faces.
            if(Math.hypot(p[0]-q[0],p[1]-q[1])<Math.max(
              Math.hypot(p[0]-r[0],p[1]-r[1]),Math.hypot(q[0]-r[0],q[1]-r[1]))) continue;
            patch(p,m,r,level);patch(m,q,r,level);return;
          }
        }
        for(const [x,z] of v) {
          const shallow=1-U.smoothstep(.12,2.2,level-hf.heightAt(x,z));
          pos.push(x,level-H3D.Y0,z); nrm.push(0,1,0); uv.push(x/26,z/26);
          colors.push(.55+3.1*shallow,.65+1.18*shallow,.64+.47*shallow);
        }
      }
      for(const w of world.water) {
        for(let i=0;i<w.tris.length;i+=6)
          patch(w.tris.slice(i,i+2),w.tris.slice(i+2,i+4),w.tris.slice(i+4,i+6),w.level);
      }
      if (pos.length) {
        var geo = new THREE.BufferGeometry();
        geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
        geo.setAttribute('color',new THREE.Float32BufferAttribute(colors,3));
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
