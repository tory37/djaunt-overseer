#version 300 es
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
}
