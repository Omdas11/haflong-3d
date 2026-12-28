'use strict';
// One wrapping noise field supplies soil grain, broader patches and cloud density.
(function (H) {
  let texture;
  H.noiseMap = function () {
    if (texture) return texture;
    let seed=7331;
    const size=256, pixels=new Uint8Array(size*size*4);
    const random=()=>((seed=Math.imul(seed,1664525)+1013904223>>>0)/4294967296);
    const smooth=x=>x*x*(3-2*x);
    const mix=(a,b,t)=>a+(b-a)*t;
    const field=new Float32Array(size*size);
    for(let n=8, weight=.48;n<=256;n*=2,weight*=.59) {
      const samples=Float32Array.from({length:n*n},random);
      const at=(x,y)=>samples[(y%n)*n+x%n];
      for(let y=0;y<size;y++) for(let x=0;x<size;x++) {
        const u=x*n/size,v=y*n/size,i=Math.floor(u),j=Math.floor(v);
        const t=smooth(u-i);
        field[y*size+x]+=weight*(mix(mix(at(i,j),at(i+1,j),t),
          mix(at(i,j+1),at(i+1,j+1),t),smooth(v-j))-.5);
      }
    }
    field.forEach((f,i)=>{
      pixels[4*i]=Math.round(255*H.util.clamp(.5+f*1.4,0,1));
      pixels[4*i+1]=random()*255;
      pixels[4*i+2]=Math.round(255*H.util.clamp(.5+f+random()*.32-.16,0,1));
      pixels[4*i+3]=255;
    });
    texture=new THREE.DataTexture(pixels,size,size,THREE.RGBAFormat);
    texture.wrapS=texture.wrapT=THREE.RepeatWrapping;
    texture.generateMipmaps=true;
    texture.minFilter=THREE.LinearMipmapLinearFilter;
    texture.magFilter=THREE.LinearFilter;
    texture.needsUpdate=true;
    return texture;
  };
  H.textureGround=function(material) {
    material.onBeforeCompile=function(shader) {
      shader.uniforms.landNoise={value:H.noiseMap()};
      shader.vertexShader='varying vec2 groundXZ;\n'+shader.vertexShader.replace(
        '#include <begin_vertex>','#include <begin_vertex>\ngroundXZ=position.xz;');
      shader.fragmentShader='uniform sampler2D landNoise; varying vec2 groundXZ;\n'+
        shader.fragmentShader.replace('#include <color_fragment>',`
          #include <color_fragment>
          vec2 q=groundXZ;
          vec3 fine=texture2D(landNoise,q/7.0).rgb;
          float patches=texture2D(landNoise,mat2(.8,.6,-.6,.8)*q/67.0).r;
          float slope=texture2D(landNoise,q/487.0).r;
          float dry=smoothstep(.54,.81,.45*patches+.32*slope+.23*fine.r);
          diffuseColor.rgb=mix(diffuseColor.rgb,diffuseColor.rgb*vec3(1.48,.80,.61),dry);
          diffuseColor.rgb*=max(.32, .95 + .52*(fine.b-.5)+.42*(fine.g-.5)
                                      +.65*(patches-.5)+.56*(slope-.5));
        `);
    };
  };
})(globalThis.H3D);
