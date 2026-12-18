// const helmet = await HelmetViewer.create(canvas, urlOrArrayBuffer)
// helmet.draw({position:[0,0,0], rotation:[0,yaw,0], scale:1, distance:6, jaw:0})
// Right-handed, +Y up, +Z toward camera. Radians, yaw then pitch then roll.
// draw takes a complete pose. Supply drawing-buffer dimensions via canvas.width/height.
// Call dispose() when removing a viewer.
(() => {
  'use strict';
  const defaultURL = new URL('helmet.glb', document.currentScript.src);
  const vertex = `#version 300 es
    layout(location=0) in vec3 pos;
    layout(location=1) in vec3 normal;
    layout(location=2) in vec3 tint;
    out float ao;
    uniform mat3 model;
    uniform vec3 origin;
    uniform float size;
    uniform vec2 focal;
    out vec3 n, view;
    void main(){
      ao=tint.r;
      n = model*normal;
      vec3 p = origin + size*(model*pos);
      view = -p;
      // Standard perspective depth with near .1 and far 100.
      gl_Position = vec4(focal*p.xy, -p.z*1.002002-0.2002002, -p.z);
    }`;
  const fragment = `#version 300 es
    precision highp float;
    in float ao;
    in vec3 n, view;
    uniform int material;
    out vec4 color;
    void main(){
      vec3 N=normalize(n), V=normalize(view);
      if(dot(N,V)<0.) N=-N;
      vec3 L=normalize(vec3(-.38,.78,.49));
      float d=dot(N,L)+.37*(ao-1.);
      float f=dot(N,V);
      float h=dot(normalize(V+L),N);
      float bounce=dot(N,normalize(vec3(.83,.49,-.27)));
      float rim=step(f,.32)*step(.05,N.y);
      vec3 c;
      if(material==2){
        c=d<-.16 ? vec3(.45,.255,.034) : d<.51 ? vec3(.81,.524,.084) : vec3(1.,.777,.247);
        c+=.113*d + rim*vec3(.18,.14,.05);
        if(h>.950 || bounce>.92) c=vec3(1.,.89,.45);
        if(h>.984 || bounce>.983) c=vec3(1.,.985,.82);
      }else if(material==4){
        float a=dot(N,normalize(vec3(.04,.32,1.)));
        c=mix(vec3(.66,.158,.008),vec3(1.,.49,.016),smoothstep(.18,.82,a));
        c+=vec3(.24,.16,.03)*smoothstep(.65,.95,a);
        float shine=dot(N,normalize(vec3(sign(N.x)*.73,.32,.66)));
        if(h>.926 || bounce>.85 || shine>.980) c=vec3(1.,.83,.28);
        if(h>.978 || shine>.997) c=vec3(1.,1.,.87);
        c*=vec3(.26+.74*ao,ao,ao);
      }else if(material==5){
        c=vec3(.029,.027,.043);
      }else if(material==3||material==6){
        c=d>.55?vec3(.18,.18,.21):vec3(.054,.052,.078);
        if(material==6) c+=.085;
      }else{
        c=d<-.12 ? vec3(.46,.47,.52) : d<.45 ? vec3(.745,.75,.77) : vec3(.944,.936,.913);
        c+=.05*d+rim*.082;
        if(material==1) c*=vec3(.90,.91,.948);
        if(material==7) c*=vec3(.53,.54,.58);
        if(h>.975 || bounce>.97) c+=.15;
      }
      if(material!=4) c*=ao;
      color=vec4(c,1.);
    }`;
  // A depth discontinuity pass draws ink around the silhouette and overlapping
  // plates without inflating the geometry along split normals.
  const screen = `#version 300 es
    out vec2 uv;
    void main(){
      uv=vec2((gl_VertexID<<1)&2,gl_VertexID&2);
      gl_Position=vec4(uv*2.-1.,0.,1.);
    }`;
  const ink = `#version 300 es
    precision highp float;
    precision highp sampler2D;
    in vec2 uv;
    uniform sampler2D paint, depth;
    uniform vec2 pixel;
    uniform float threshold, width;
    out vec4 color;
    float z(vec2 p){return .1001/(1.001001-texture(depth,p).x);}
    void main(){
      float center=z(uv);
      vec4 base=vec4(0.);
      float border=0.;
      for(int i=0;i<4;i++){
        vec2 dir=vec2(float(i&1),float(i>>1))*2.-1.;
        base+=texture(paint,uv+pixel*dir*.25)*.25;
        vec2 diagonal=pixel*dir*width*.707;
        vec2 axis=pixel*vec2(dir.x+dir.y,dir.x-dir.y)*.5*width;
        float nearZ=min(z(uv+diagonal),z(uv+axis));
        float inside=min(z(uv+.59*diagonal),z(uv+.59*axis));
        float edge=smoothstep(threshold,threshold*2.5,center-nearZ);
        border=max(border,edge*(.61+.39*smoothstep(threshold*.75,threshold*1.65,center-inside)));
      }
      color=mix(base,vec4(.029,.022,.043,1.),border);
    }`;

  function program(gl,vs,fs){
    const result=gl.createProgram();
    for(const [type,text] of [[gl.VERTEX_SHADER,vs],[gl.FRAGMENT_SHADER,fs]]){
      const shader=gl.createShader(type);
      gl.shaderSource(shader,text);
      gl.compileShader(shader);
      if(!gl.getShaderParameter(shader,gl.COMPILE_STATUS)) throw Error(gl.getShaderInfoLog(shader));
      gl.attachShader(result,shader);
      gl.deleteShader(shader);
    }
    gl.linkProgram(result);
    if(!gl.getProgramParameter(result,gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(result));
    const u={program:result};
    for(let i=0;i<gl.getProgramParameter(result,gl.ACTIVE_UNIFORMS);i++){
      const name=gl.getActiveUniform(result,i).name;
      u[name]=gl.getUniformLocation(result,name);
    }
    return u;
  }
  function rotate(m,v){
    return [0,1,2].map(i=>m[i]*v[0]+m[i+3]*v[1]+m[i+6]*v[2]);
  }
  function product(a,b){
    return [0,3,6].flatMap(i=>rotate(a,b.slice(i,i+3)));
  }
  function pitch(t){
    const c=Math.cos(t),s=Math.sin(t);
    return [1,0,0,0,c,s,0,-s,c];
  }
  function orientation([x,y,z]){
    const c=Math.cos(y),s=Math.sin(y),a=Math.cos(z),b=Math.sin(z);
    return product([a,b,0,-b,a,0,0,0,1],product(pitch(x),[c,0,-s,0,1,0,s,0,c]));
  }

  async function load(url=defaultURL){
    const response=await fetch(url);
    if(!response.ok) throw Error('Helmet GLB '+response.status);
    return response.arrayBuffer();
  }

  async function create(canvas,source=defaultURL){
    const input=await source;
    const raw=input instanceof ArrayBuffer?input:await load(input);
    // Reader for the generator's GLB subset (packed FLOAT vec3, ushort indices).
    const jsonLength=new DataView(raw).getUint32(12,true);
    const doc=JSON.parse(new TextDecoder().decode(new Uint8Array(raw,20,jsonLength)));
    const gl=canvas.getContext('webgl2',{alpha:true,antialias:false,depth:false});
    if(!gl) throw Error('WebGL 2 is unavailable');
    const main=program(gl,vertex,fragment), post=program(gl,screen,ink);
    const buffers=[];
    function upload(id){
      const acc=doc.accessors[id],v=doc.bufferViews[acc.bufferView];
      const buf=gl.createBuffer();
      buffers.push(buf);
      gl.bindBuffer(v.target,buf);
      gl.bufferData(v.target,new Uint8Array(raw,28+jsonLength+v.byteOffset,v.byteLength),gl.STATIC_DRAW);
      return acc.count;
    }
    const meshes=doc.nodes.map(node=>doc.meshes[node.mesh].primitives.map(p=>{
      const vao=gl.createVertexArray();
      gl.bindVertexArray(vao);
      [p.attributes.POSITION,p.attributes.NORMAL,p.attributes.COLOR_0].forEach((id,i)=>{
        upload(id);
        gl.enableVertexAttribArray(i);
        gl.vertexAttribPointer(i,3,gl.FLOAT,false,0,0);
      });
      return {vao,count:upload(p.indices),material:p.material};
    }));
    gl.bindVertexArray(null);
    const fb=gl.createFramebuffer(), paint=gl.createTexture(), depth=gl.createTexture();
    let w=0,h=0;
    function allocate(texture,unit,attachment,format,type,internal){
      gl.activeTexture(unit);
      gl.bindTexture(gl.TEXTURE_2D,texture);
      gl.texImage2D(gl.TEXTURE_2D,0,internal,w,h,0,format,type,null);
      for(const param of [gl.TEXTURE_MIN_FILTER,gl.TEXTURE_MAG_FILTER])
        gl.texParameteri(gl.TEXTURE_2D,param,gl.NEAREST);
      for(const param of [gl.TEXTURE_WRAP_S,gl.TEXTURE_WRAP_T])
        gl.texParameteri(gl.TEXTURE_2D,param,gl.CLAMP_TO_EDGE);
      gl.framebufferTexture2D(gl.FRAMEBUFFER,attachment,gl.TEXTURE_2D,texture,0);
    }
    function draw({position=[0,0,0],rotation=[0,0,0],scale=1,distance=6,jaw=0}={}){
      const W=canvas.width,H=canvas.height;
      if(!W||!H)return;
      const aa=W*H<=410000?2:1;
      gl.bindFramebuffer(gl.FRAMEBUFFER,fb);
      if(w!==W*aa||h!==H*aa){
        w=W*aa; h=H*aa;
        allocate(paint,gl.TEXTURE0,gl.COLOR_ATTACHMENT0,gl.RGBA,gl.UNSIGNED_BYTE,gl.RGBA8);
        allocate(depth,gl.TEXTURE1,gl.DEPTH_ATTACHMENT,gl.DEPTH_COMPONENT,gl.UNSIGNED_INT,gl.DEPTH_COMPONENT24);
        if(gl.checkFramebufferStatus(gl.FRAMEBUFFER)!==gl.FRAMEBUFFER_COMPLETE)throw Error('Incomplete framebuffer');
      }
      gl.viewport(0,0,w,h);
      gl.enable(gl.DEPTH_TEST);
      gl.clear(gl.COLOR_BUFFER_BIT|gl.DEPTH_BUFFER_BIT);
      gl.useProgram(main.program);
      const focal=4.4*Math.min(w,h), pose=orientation(rotation);
      gl.uniform2f(main.focal,focal/w,focal/h);
      gl.uniform1f(main.size,scale);
      const origin=[position[0],position[1],position[2]-distance];
      const hinge=rotate(pose,doc.nodes[1].translation);
      meshes.forEach((mesh,i)=>{
        gl.uniform3fv(main.origin,i?origin.map((v,j)=>v+scale*hinge[j]):origin);
        gl.uniformMatrix3fv(main.model,false,i?product(pose,pitch(.47*Math.min(1,Math.max(0,jaw)))):pose);
        for(const p of mesh){
          gl.bindVertexArray(p.vao);
          gl.uniform1i(main.material,p.material);
          gl.drawElements(gl.TRIANGLES,p.count,gl.UNSIGNED_SHORT,0);
        }
      });
      gl.bindVertexArray(null);
      gl.disable(gl.DEPTH_TEST);
      gl.bindFramebuffer(gl.FRAMEBUFFER,null);
      gl.viewport(0,0,W,H);
      gl.useProgram(post.program);
      gl.uniform1i(post.paint,0);
      gl.uniform1i(post.depth,1);
      gl.uniform2f(post.pixel,1/W,1/H);
      gl.uniform1f(post.width,Math.max(1.05,Math.min(W,H)*.0038));
      gl.uniform1f(post.threshold,.079*scale);
      gl.drawArrays(gl.TRIANGLES,0,3);
    }
    function dispose(){
      meshes.flat().forEach(p=>gl.deleteVertexArray(p.vao));
      buffers.forEach(b=>gl.deleteBuffer(b));
      gl.deleteFramebuffer(fb);
      gl.deleteTexture(paint); gl.deleteTexture(depth);
      gl.deleteProgram(main.program); gl.deleteProgram(post.program);
    }
    return {draw,dispose};
  }
  window.HelmetViewer={create,load};
})();
