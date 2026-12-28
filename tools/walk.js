'use strict';
const assert = require('node:assert/strict');
module.exports = function(world,hf) {
  global.THREE=require('../lib/three.min.js');
  const player=H3D.Player;
  player.init(new THREE.PerspectiveCamera(),hf,world);
  const P=H3D.Physics, idx=player._index, nodes=new Map();
  let walks=0;
  function walk(a,b,id) {
    const dx=b[0]-a[0], dz=b[1]-a[1], length=Math.hypot(dx,dz);
    if(!length) return;
    player.teleport(a[0],a[1],0);
    player.yaw=player.tyaw=Math.atan2(-dx,-dz);
    const speed=player.walkSpeed;
    player.vel.set(speed*dx/length,0,speed*dz/length);
    const frames=Math.ceil(length*30/speed);
    for(let i=0;i<frames;i++) {
      player.step(length/frames/speed,{fwd:1,strafe:0},true);
      const {x,z}=player.pos;
      assert(Math.abs(player.feetH()-P.groundAt(idx,x,z,player.feetH()))<1e-5,'height '+id);
    }
    assert(Math.hypot(player.pos.x-b[0],player.pos.z-b[1])<.001,'walk '+id);
    walks++;
  }
  for(const tile of world.pavement) H3D.Roads.paved(tile,idx.addRoad);
  for(const r of world.roads) {
    if(r.bridge) H3D.Roads.visitSurface(r,idx.addRoad);
    r.nodes.forEach((id,i)=>{
      if(id==null) return;
      if(!nodes.has(id)) nodes.set(id,[]);
      nodes.get(id).push({r,i});
    });
  }
  let junctions=0, approaches=0, blocked=0;
  for(const [id,ways] of nodes) {
    if(ways.length<2) continue;
    junctions++;
    const first=ways[0].r.pts[ways[0].i];
    for(const {r,i} of ways) {
      assert.deepEqual(r.pts[i],first);
      for(const next of [r.pts[i-1],r.pts[i+1]]) {
        if(!next) continue;
        approaches++;
        walk(first,next,id); walk(next,first,id);
        let prev=first[2]+.06;
        for(let j=0;j<=10;j++) {
          const [x,z]=first.map((v,k)=>v+(next[k]-v)*j/10);
          const h=P.groundAt(idx,x,z,prev);
          if(!Number.isFinite(idx.roadAt(x,z,prev)) || Math.abs(h-prev)>1.25 ||
             P.deepWaterAt(idx,x,z,prev)) {
            if(blocked++<8) console.log('check approach',id,r.id,j,h-prev);
            break;
          }
          prev=h;
        }
      }
    }
  }
  console.log({junctions,approaches,blocked,walks});
  let deep=0;
  for(const r of world.rivers) for(let i=1;i<r.pts.length;i++)
    assert(r.pts[i][2]<=r.pts[i-1][2]);
  for(const body of world.water.concat(world.rivers)) {
    const samples=body.pts || Array.from({length:body.tris.length/6},(_,i)=>
      [0,1].map(k=>[0,2,4].reduce((v,j)=>v+body.tris[6*i+k+j]/3,0)));
    for(const [x,z] of samples) {
      if(idx.waterAt(x,z)<=P.groundAt(idx,x,z,Infinity)+.4) continue;
      assert(P.deepWaterAt(idx,x,z,Infinity));
      const safe=P.safeSpawn(idx,x,z);
      assert(safe && idx.waterAt(safe.x,safe.z)<=P.groundAt(idx,safe.x,safe.z,Infinity));
      deep++; break;
    }
  }
  console.log('Water bodies with tested deep-water redirects:',deep);
  assert.equal(junctions,world.meta.stats.junctions);
  assert.equal(blocked,0);
  assert(deep>0);
};
