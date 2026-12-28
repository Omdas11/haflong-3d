'use strict';
// Exterior footprints in metres. The roof ridge follows the longest wall.
// All elevations, facade details and colours are estimates unless overridden.
(function(H) {
  const {col}=H.util;
  const walls=[0xe0cfac,0xeddfc6,0xd8b69a,0xc2d5cf,0xe4d7bc,0xc4bfb2];
  const roofs=[0x647b82,0x829294,0x497579,0xb45345,0x557f68,0x527198];
  function inside(ring,x,z) {
    let hit=false;
    for(let i=0,j=ring.length-1;i<ring.length;j=i++) {
      const [a,b]=ring[i],[c,d]=ring[j];
      if((b>z)!==(d>z) && x<a+(z-b)*(c-a)/(d-b)) hit=!hit;
    }
    return hit;
  }
  function key(x,z) {return Math.floor(x/32)*65536+Math.floor(z/32);}
  function bounds(ring) {
    const xs=ring.map(p=>p[0]),zs=ring.map(p=>p[1]);
    return [Math.min(...xs),Math.min(...zs),Math.max(...xs),Math.max(...zs)];
  }

  function build(b,hf,shell,detail) {
    let hash=0;
    for(const ch of b.id) hash=(hash*31+ch.charCodeAt(0))>>>0;
    const station=b.kind==='train_station';
    const wall=col(b.colour||walls[hash%walls.length]);
    const roof=col(station?0x3b7789:roofs[(hash>>>4)%roofs.length]);
    const base=col(0x817765), glass=col(0x304554), trim=col(0xeee3cc);
    const ring=b.rings[0], y=([x,z])=>hf.heightAt(x,z)-H.Y0;
    const heights=ring.map(y), low=Math.min(...heights)-1.2;
    const floor=Math.max(...heights)+.12, eave=floor+b.height;
    let dx=1,dz=0,best=0;
    ring.forEach(([x,z],i)=>{
      const [a,c]=ring[(i+1)%ring.length],l=Math.hypot(a-x,c-z);
      if(l>best){best=l; dx=(a-x)/l;dz=(c-z)/l;}
    });
    const cross=([x,z])=>x*dz-z*dx;
    const sides=ring.map(cross), mid=(Math.min(...sides)+Math.max(...sides))/2;
    const half=Math.max(.01,Math.max(...sides)-mid);
    const rise=Math.min(2.3,half*.32);
    const top=p=>[p[0],eave+rise*(1-Math.abs(cross(p)-mid)/half),p[1]];
    b.roof=eave+rise;
    const split=(a,c)=>{
      const t=(mid-cross(a))/(cross(c)-cross(a));
      return [a[0]+t*(c[0]-a[0]),a[1]+t*(c[1]-a[1])];
    };
    // Clip each roof triangle to its own slope. Preserve inner courtyards.
    const outlines=b.rings.map(r=>r.map(p=>new THREE.Vector2(...p)));
    const pts=b.rings.flat();
    const faces=THREE.ShapeUtils.triangulateShape(outlines[0],outlines.slice(1));
    for(const f of faces) for(const sign of [-1,1]) {
      const poly=[];
      for(let i=0;i<3;i++) {
        const a=pts[f[i]], c=pts[f[(i+1)%3]];
        const u=cross(a)-mid,v=cross(c)-mid;
        if(u*sign>=0) poly.push(top(a));
        if(u*v<0) poly.push(top(split(a,c)));
      }
      for(let i=2;i<poly.length;i++)
        shell.tri(poly[0],poly[i],poly[i-1],roof,sign>0?.83:1);
    }
    for(const loop of b.rings) loop.forEach((a,i)=>{
      const c=loop[(i+1)%loop.length];
      const len=Math.hypot(c[0]-a[0],c[1]-a[1]);
      if(len<.01) return;
      const ux=(c[0]-a[0])/len,uz=(c[1]-a[1])/len;
      const corner=(p,h)=>[p[0],h,p[1]];
      shell.quad(corner(a,low),corner(c,low),corner(c,floor),corner(a,floor),base,.86);
      shell.quad(corner(a,floor),corner(c,floor),corner(c,eave),corner(a,eave),wall,1);
      const edge=[a,c];
      if((cross(a)-mid)*(cross(c)-mid)<0) edge.splice(1,0,split(a,c));
      for(let j=1;j<edge.length;j++) {
        const l=edge[j-1],r=edge[j];
        // Start at the taller end so the normal uses a nonzero vertical edge.
        if(top(l)[1]>eave+.001)
          shell.quad(corner(l,eave),corner(r,eave),top(r),top(l),wall,.9);
        else if(top(r)[1]>eave+.001)
          shell.quad(corner(r,eave),top(r),top(l),corner(l,eave),wall,.9);
      }
      if(len<2) return;
      const count=Math.min(18,Math.floor(len/2.35));
      // Recess-coloured panels and a narrow sill on each visible storey.
      for(let k=0;k<count;k++) for(let level=0;level<Math.round(b.height/3.3);level++) {
        const d=len*(k+.5)/count,h=floor+level*3.3;
        const door=!level && len===best && k===Math.floor(count/2);
        const rect=(w,lo,hi,color,offset)=>{
          for(const s of [-1,1]) {
            const point=(t,y)=>[a[0]+t*ux-s*uz*offset,y,a[1]+t*uz+s*ux*offset];
            detail.quad(point(d-w,lo),point(d+w,lo),point(d+w,hi),point(d-w,hi),color,1);
          }
        };
        rect(.63,door?h:h+.94,h+2.32,trim,.032);
        rect(.53,door?h:h+1.04,h+2.22,glass,.055);
      }
    });
  }

  H.Buildings={
    createIndex(rows) {
      const cells=new Map();
      for(const b of rows) {
        const [l,t,r,d]=bounds(b.rings[0]);
        for(let x=Math.floor(l/32)*32;x<=r;x+=32)
          for(let z=Math.floor(t/32)*32;z<=d;z+=32) {
            const k=key(x,z);
            if(!cells.has(k)) cells.set(k,[]);
            cells.get(k).push(b);
          }
      }
      return (x,z)=>cells.get(key(x,z))?.find(b=>inside(b.rings[0],x,z) &&
        !b.rings.slice(1).some(r=>inside(r,x,z)))||false;
    },
    async init(scene,world,hf) {
      this.chunks=[];
      const mat=new THREE.MeshLambertMaterial({vertexColors:true,side:THREE.DoubleSide});
      const bins=new Map();
      for(const b of world.buildings) {
        const k=key(b.x/8,b.z/8);
        if(!bins.has(k)) bins.set(k,[]);
        bins.get(k).push(b);
      }
      let start=performance.now();
      for(const group of bins.values()) {
        const shell=new H.GeoBuilder(),detail=new H.GeoBuilder();
        for(const b of group) build(b,hf,shell,detail);
        const body=shell.build(mat), windows=detail.build(mat);
        scene.add(body);
        if(windows) scene.add(windows);
        this.chunks.push({body,windows});
        if(performance.now()-start>6) {
          await new Promise(requestAnimationFrame); start=performance.now();
        }
      }
    },
    update(camera) {
      for(const {body,windows} of this.chunks) {
        const sphere=body.geometry.boundingSphere;
        const dist=camera.position.distanceTo(sphere.center)-sphere.radius;
        body.visible=dist<2800;
        if(windows) windows.visible=dist<300;
      }
    }
  };
})(globalThis.H3D);
