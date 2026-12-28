'use strict';
const assert=require('node:assert/strict');
global.THREE=require('../lib/three.min.js');
require('../src/land.js');
require('../src/terrain.js');

// A full-detail cell must retain its a-d diagonal even in distant chunks.
module.exports=function(hf,mask) {
  const terrain=H3D.Terrain;
  hf.detail=mask;
  terrain.init(new THREE.Scene(),hf);
  for(const step of [1,4,16]) {
    let triangles=0, checked=0;
    for(const ch of terrain.chunks) {
      const {points,idx}=terrain._layout(ch,step);
      const cells=new Map();
      let area=0;
      triangles+=idx.length/3;
      for(let i=0;i<idx.length;i+=3) {
        const [x,z]=points[idx[i]], [u,v]=points[idx[i+1]], [s,t]=points[idx[i+2]];
        const doubleArea=(v-z)*(s-x)-(u-x)*(t-z);
        assert(doubleArea>0);
        area+=doubleArea;
        if(doubleArea!==1) continue;
        const k=z*hf.nx+x;
        if(!mask[k]) continue;
        if(u===x+1 && v===z+1 && s===x+1 && t===z) cells.set(k,(cells.get(k)||0)|1);
        if(u===x && v===z+1 && s===x+1 && t===z+1) cells.set(k,(cells.get(k)||0)|2);
      }
      assert.equal(area,2*(ch.i1-ch.i0)*(ch.j1-ch.j0));
      for(let j=ch.j0;j<ch.j1;j++) for(let i=ch.i0;i<ch.i1;i++) {
        const k=j*hf.nx+i;
        if(mask[k]) {assert.equal(cells.get(k),3); checked++;}
      }
    }
    console.log({step,triangles,protectedCells:checked});
  }
};
