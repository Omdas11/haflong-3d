'use strict';
(function(H) {
  const {clamp,col}=H.util;
  // Bake the rigid pieces of each moving part into one vertex-coloured mesh.
  function part(build) {
    const pos=[],normal=[],colors=[];
    function add(g,color,x,y,z,rx=0,ry=0,rz=0) {
      if(g.index) g=g.toNonIndexed();
      g.rotateX(rx).rotateY(ry).rotateZ(rz).translate(x,y,z);
      pos.push(...g.attributes.position.array);
      normal.push(...g.attributes.normal.array);
      const c=col(color);
      for(let i=0;i<g.attributes.position.count;i++) colors.push(c.r,c.g,c.b);
    }
    const box=(c,x,y,z,w,h,d,rx,ry,rz)=>add(new THREE.BoxGeometry(w,h,d),c,x,y,z,rx,ry,rz);
    const tube=(c,x,y,z,r,h,rx,rz)=>add(new THREE.CylinderGeometry(r,r,h,12),c,x,y,z,rx,0,rz);
    build(box,tube);
    const geo=new THREE.BufferGeometry();
    for(const [name,a] of [['position',pos],['normal',normal],['color',colors]])
      geo.setAttribute(name,new THREE.Float32BufferAttribute(a,3));
    return new THREE.Mesh(geo,new THREE.MeshLambertMaterial({vertexColors:true}));
  }
  const dark=0x202934, rubber=0x171b20, steel=0x9aaab1, orange=0xe45723, cream=0xf6e4ba;
  const gold=0xf3a325, teal=0x17505a, skin=0xb7774d;
  function hiker() {
    const body=part((b,c)=>{
      b(gold,0,1.14,0,.43,.59,.28);
      b(dark,0,.88,0,.43,.12,.29);
      b(skin,0,1.56,-.015,.294,.33,.27);
      b(0x33221f,0,1.61,.085,.315,.24,.15);
      c(teal,0,1.74,0,.207,.115);
      b(teal,0,1.69,-.17,.34,.035,.23);
      b(0x9d351b,0,1.415,0,.4,.092,.34);
      b(teal,0,1.18,.202,.38,.49,.215);
      b(0x226775,0,1.1,.33,.31,.21,.067);
      b(cream,0,1.15,.366,.12,.032,.012);
      c(0x99412a,0,1.42,.217,.089,.5,0,Math.PI/2);
      for(const side of [-1,1]) {
        b(dark,side*.14,1.42,.21,.036,.194,.19);
        b(dark,side*.07,1.58,-.156,.032,.035,.014);
      }
    });
    const limbs=[];
    for(const side of [-1,1]) {
      const arm=part(b=>{
        b(gold,0,-.22,0,.147,.5,.19);
        b(teal,0,-.475,0,.15,.07,.19);
        b(skin,0,-.573,0,.113,.135,.143);
      });
      arm.position.set(side*.293,1.355,0);
      const thigh=part(b=>b(dark,0,-.2,0,.184,.44,.224));
      thigh.position.set(side*.116,.886,0);
      const shin=part(b=>{
        b(0x30434c,0,-.17,0,.169,.377,.194);
        b(0x653d27,0,-.383,-.044,.192,.133,.305);
        b(rubber,0,-.452,-.044,.2,.046,.315);
      });
      shin.position.y=-.41;
      thigh.add(shin); body.add(arm,thigh);
      limbs.push({arm,thigh,shin,side});
    }
    body.pose=(phase,strength)=>{
      for(const {arm,thigh,shin,side} of limbs) {
        const swing=side*Math.sin(phase)*strength;
        arm.rotation.x=-swing*.65+.12;
        thigh.rotation.x=swing*.63+.15*strength;
        shin.rotation.x=-Math.max(0,side*Math.cos(phase))*.88*strength;
      }
    };
    return body;
  }
  function jeep() {
    const glass=0x203b51;
    const body=part((b,c)=>{
      b(dark,0,.47,0,1.63,.28,3.66);
      b(orange,0,.887,0,1.79,.691,3.82);
      b(orange,0,1.24,-1.35,1.74,.13,1.06);
      b(glass,0,1.51,.463,1.658,.59,2.73);
      b(cream,0,1.84,.46,1.82,.13,2.89);
      b(dark,0,.609,1.93,1.93,.2,.2);
      b(dark,0,.609,-1.93,1.93,.2,.2);
      b(rubber,0,1,-1.92,1.1,.31,.055);
      for(let i=-3;i<=3;i++) b(steel,i*.133,1,-1.958,.052,.263,.035);
      for(const s of [-1,1]) {
        for(const z of [-.86,.14,1.07,1.78]) b(orange,s*.829,1.5,z,.085,.63,.09);
        b(dark,s*.973,1.37,-.71,.22,.16,.155);
        b(orange,s*.78,1.52,1.825,.12,.61,.07);
        b(0xff3025,s*.713,1.01,1.93,.213,.32,.06);
        b(cream,s*.713,.953,1.966,.2,.06,.015);
        c(cream,s*.707,1.047,-1.918,.138,.07,Math.PI/2);
        b(dark,s*.65,1.966,.45,.07,.12,2.49);
        for(const z of [-1.224,1.224]) b(dark,s*.891,.843,z,.208,.139,1.015);
      }
      for(const z of [-.7,.43,1.6]) b(dark,0,2.022,z,1.47,.048,.085);
      c(rubber,0,1.141,2.014,.389,.241,Math.PI/2);
      c(steel,0,1.141,2.146,.211,.045,Math.PI/2);
      c(dark,0,1.141,2.179,.113,.03,Math.PI/2);
      b(cream,-.52,.756,1.926,.375,.12,.038);
    });
    const wheels=[];
    for(const side of [-1,1]) for(const z of [-1.224,1.224]) {
      const wheel=part((b,c)=>{
        c(rubber,0,0,0,.391,.286,0,Math.PI/2);
        c(steel,side*.149,0,0,.217,.036,0,Math.PI/2);
        c(dark,side*.17,0,0,.112,.04,0,Math.PI/2);
        for(let i=0;i<12;i++) {
          const a=i*Math.PI/6;
          b(dark,0,.387*Math.cos(a),.387*Math.sin(a),.303,.045,.114,a);
        }
      });
      wheel.position.set(side*.868,.409,z);
      body.add(wheel); wheels.push(wheel);
    }
    body.roll=distance=>wheels.forEach(w=>w.rotation.x-=distance/.41);
    return body;
  }
  const T=H.Travel={
    mode:'fpv', phase:0,
    init(scene) {
      this.hiker=hiker(); this.car=jeep();
      this.shadow=new THREE.Mesh(new THREE.CircleGeometry(1,24),
        new THREE.MeshBasicMaterial({color:0x151927,transparent:true,opacity:.32,depthWrite:false}));
      this.shadow.geometry.rotateX(-Math.PI/2);
      scene.add(this.hiker,this.car,this.shadow);
      document.querySelectorAll('[data-travel]').forEach(b=>b.onclick=()=>this.set(b.dataset.travel));
      this.set('fpv');
    },
    set(mode) {
      const p=H.Player;
      if(mode!=='fpv' && p.fly) p.setFly(false);
      p.driving=mode==='drive';
      if(p.driving) { p.teleport(p.pos.x,p.pos.z,0); p.jumpBuffer=0; }
      p.vel.set(0,0,0);
      p.sprintTouch=false;
      document.getElementById('btnRun').classList.remove('on');
      document.getElementById('btnRun').textContent=p.driving?'BOOST':'RUN';
      this.mode=mode;
      document.body.classList.toggle('driving',p.driving);
      document.getElementById('cross').style.visibility=mode==='fpv'?'visible':'hidden';
      document.querySelectorAll('[data-travel]').forEach(b=>{
        b.classList.toggle('on',b.dataset.travel===mode);
        b.setAttribute('aria-pressed',b.dataset.travel===mode);
      });
      this.car.visible=this.hiker.visible=this.shadow.visible=false;
      p.tpitch=p.pitch=mode==='fpv'?-.1:-.21;
      H.Quality.forceRender=true;
    },
    update(dt) {
      const p=H.Player, cam=p._camera, car=p.driving;
      if(this.mode==='fpv') return;
      const model=car?this.car:this.hiker;
      model.visible=true;
      const {x,z}=p.pos, y=p.feetH()-H.Y0, sn=Math.sin(p.yaw),cs=Math.cos(p.yaw);
      const ground=(a,b)=>H.Physics.groundAt(p._index,a,b,p.feetH())-H.Y0;
      const local=(right,back)=>ground(x+cs*right+sn*back,z-sn*right+cs*back);
      const tilt=Math.atan2(local(0,-1.22)-local(0,1.22),2.44);
      const bank=Math.atan2(local(.87,0)-local(-.87,0),1.74);
      const speed=Math.hypot(p.vel.x,p.vel.z);
      model.position.set(x,y,z);
      model.rotation.set(0,p.yaw,0,'YXZ');
      if(car) {
        model.rotation.x=clamp(tilt,-.65,.65);
        model.rotation.z=clamp(bank,-.45,.45);
        model.roll(-(sn*p.vel.x+cs*p.vel.z)*dt);
      } else {
        this.phase+=dt*Math.min(15,speed*2.15);
        model.pose(this.phase,p.grounded?Math.min(1,speed/3):.24);
      }
      this.shadow.visible=p.grounded;
      this.shadow.scale.set(car?1.18:.46,1,car?2.26:.56);
      this.shadow.position.set(x,y+.037,z);
      this.shadow.rotation.set(tilt,p.yaw,bank,'YXZ');
      const dist=car?7.6:4.5, pitch=clamp(p.pitch,-1.18,.18);
      const range=dist*Math.cos(pitch);
      const target=y+(car?1.24:1.05);
      let high=target-dist*Math.sin(pitch)+.56;
      // Lift the sight line over rising ground behind the player.
      for(let k=1;k<=7;k++) {
        const t=k/7;
        high=Math.max(high,target+(local(0,range*t)+.48-target)/t);
      }
      cam.position.set(x+sn*range,high,z+cs*range);
      cam.lookAt(x-sn*1.1,target+.11,z-cs*1.1);
    }
  };
})(globalThis.H3D);
