#version 300 es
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
}
