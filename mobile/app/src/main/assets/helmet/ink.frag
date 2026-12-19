#version 300 es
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
}
