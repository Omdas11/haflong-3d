// Clip each rendered triangle to the two terrain triangles in every cell
// it touches. Height difference is affine on each overlap, so checking all
// polygon vertices covers edges and interiors as well as the original knots.
'use strict';
const fs = require('node:fs'), zlib = require('node:zlib');
for (const name of ['heightfield','roads','water','buildings','player']) require('../src/'+name+'.js');
const dir = __dirname+'/../site/data/';
const world = JSON.parse(fs.readFileSync(dir+'world.json'));
const g = world.meta.grid, file = dir+'height.bin.gz', bake = process.argv.includes('--bake');
const raw = zlib.gunzipSync(fs.readFileSync(file));
const data = new Int16Array(raw.buffer,raw.byteOffset,g.nx*g.nz);
for (let k=1;k<data.length;k++) if (k%g.nx) data[k]+=data[k-1];
const hf = H3D.createHeightfield(g,data);
const mask = new Uint8Array(data.length);
function clip(poly, distance) {
  const out = [];
  let a = poly[poly.length-1];
  for (const b of poly) {
    const u=distance(a), v=distance(b);
    if ((u<0)!==(v<0)) out.push(a.map((x,k)=>x+(b[k]-x)*u/(u-v)));
    if (v>=0) out.push(b);
    a=b;
  }
  return out;
}
let failed=0, count=0, worst=Infinity, wet=false;
function check(a,b,c) {
  const p=[a,b,c].map(([x,y,z])=>[(x-g.x0)/g.dx,y,(z-g.z0)/g.dx]);
  const xs=p.map(v=>v[0]), zs=p.map(v=>v[2]);
  const endX=Math.min(g.nx-2, Math.floor(Math.max(...xs)));
  const endZ=Math.min(g.nz-2, Math.floor(Math.max(...zs)));
  for(let j=Math.max(0,Math.floor(Math.min(...zs)));j<=endZ;j++) {
    const row=clip(clip(p,v=>v[2]-j),v=>j+1-v[2]);
    if(!row.length) continue;
    for(let i=Math.max(0,Math.floor(Math.min(...xs)));i<=endX;i++) {
      const cell=clip(clip(row,v=>v[0]-i),v=>i+1-v[0]);
      if(!cell.length) continue;
      const k=j*g.nx+i;
      mask[k]=1;
      for(const sign of [-1,1]) {
        const part=clip(cell,v=>sign*((v[0]-i)-(v[2]-j)));
        for(const [x,y,z] of part) {
          const clear=y-hf.heightAt(g.x0+x*g.dx,g.z0+z*g.dx);
          count++;
          worst=Math.min(worst,clear);
          if(clear<0) failed++;
          const margin=wet ? .08 : .025;
          if(bake && clear<margin) {
            const drop=Math.ceil((margin-clear)/g.heightScale);
            for(const n of [k,k+1,k+g.nx,k+g.nx+1]) data[n]-=drop;
          }
        }
      }
    }
  }
}
world.pavement=JSON.parse(zlib.gunzipSync(fs.readFileSync(dir+'pavement.gz')));
for(const tile of world.pavement) H3D.Roads.paved(tile,check);
for(const r of world.roads) if(r.bridge) H3D.Roads.visitSurface(r,check);
console.log(bake ? "Before terrain correction" : "Final", {roadOverlapVertices:count,failed,worst});
if(!bake && failed) process.exitCode=1;
wet=true; failed=count=0; worst=Infinity;
H3D.Water.visitSurface(world,check);
console.log(bake ? "Before terrain correction" : "Final", {waterOverlapVertices:count,failed,worst});
if(bake) {
  for(let k=data.length-1;k>0;k--) if(k%g.nx) data[k]-=data[k-1];
  fs.writeFileSync(file,zlib.gzipSync(Buffer.concat([raw.subarray(0,data.byteLength),mask]),{level:9}));
} else {
  if(failed || !raw.subarray(data.byteLength).equals(mask)) process.exitCode=1;
  require('./walk.js')(world,hf);
  require('./lod.js')(hf,mask);
}
