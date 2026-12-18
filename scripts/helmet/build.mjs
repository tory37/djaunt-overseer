// node build.mjs -- no packages. The two orthogonal drawings share height.
// Control points are [half-width, height down, distance forward] in reference
// pixels. Convert to right-handed, Y-up glTF coordinates only when packing.
import { writeFileSync } from 'node:fs';

const add = (a,b) => a.map((x,i)=>x+b[i]);
const sub = (a,b) => a.map((x,i)=>x-b[i]);
const mul = (a,k) => a.map(x=>x*k);
const lerp = (a,b,t) => add(a,mul(sub(b,a),t));
const dot = (a,b) => a.reduce((s,x,i)=>s+x*b[i],0);
const unit = a => mul(a,1/(Math.hypot(...a)||1));
const cross = ([x,y,z],[X,Y,Z]) => [y*Z-z*Y,z*X-x*Z,x*Y-y*X];
const tau = 2*Math.PI, {sin,cos} = Math;
const X=[1,0,0], Y=[0,1,0], Z=[0,0,1];
const WHITE=0, SILVER=1, GOLD=2, RUBBER=3, EYE=4, DARK=5, SEAM=6, TRIM=7;
const materials = [
  ['Pearl enamel',[.92,.91,.88],.26,.32],
  ['Silver panels',[.48,.49,.52],.64,.42],
  ['Burnished gold',[1,.52,.065],.78,.28],
  ['Onyx bezel',[.012,.014,.02],.4,.38],
  ['Amber glass',[1,.23,.006],.32,.18],
  ['Interior',[.005,.005,.008],.05,.85],
  ['Graphite seams',[.055,.057,.065],.38,.55],
  ['Satin steel',[.26,.27,.30],.68,.4]
].map(([name,base,metallicFactor,roughnessFactor],i)=>({
  name, doubleSided:true, pbrMetallicRoughness:{baseColorFactor:[...base,1],metallicFactor,roughnessFactor},
  ...(i===EYE?{emissiveFactor:[.76,.13,.002]}:{})
}));
const parts = [new Map(),new Map()];
let jaw=0, pair=false;

// Uniform Catmull-Rom interpolation with linear end tangents.
function spline(a,t,loop=false){
  let f=t*(a.length-(loop?0:1)), i=Math.floor(f);
  if(!loop && i>=a.length-1) return a.at(-1);
  f-=i;
  const at=j=>loop?a[(j+a.length)%a.length]:a[j];
  let p=at(i),q=at(i+1),l=at(i-1)||sub(mul(p,2),q),r=at(i+2)||sub(mul(q,2),p);
  return p.map((v,k)=>v+.5*f*(q[k]-l[k]+f*(2*l[k]-5*v+4*q[k]-r[k]+f*(3*(v-q[k])+r[k]-l[k]))));
}
function emit(mat,pts,indices,normals){
  const obj=parts[jaw];
  if(!obj.has(mat)) obj.set(mat,{p:[],n:[],idx:[]});
  const {p,n,idx}=obj.get(mat);
  for(const s of pair?[1,-1]:[1]){
    const offset=p.length;
    for(let i=0;i<pts.length;i++){
      const [x,y,z]=pts[i],[a,b,c]=normals[i];
      p.push([s*x*1.042,y,z]); n.push(unit([s*a/1.042,b,c]));
    }
    for(let i=0;i<indices.length;i+=3){
      // Coordinate conversion flips Y.
      idx.push(offset+indices[i],offset+indices[i+(s===1?2:1)],offset+indices[i+(s===1?1:2)]);
    }
  }
}
function grid(mat,nu,nv,fn,face,wrap=false){
  let pts=[],idx=[],normals=[];
  const w=nv+(wrap?0:1);
  for(let i=0;i<=nu;i++)for(let j=0;j<w;j++)pts.push(fn(i/nu,j/nv));
  function at(i,j){return pts[Math.max(0,Math.min(nu,i))*w+(wrap?(j+w)%w:Math.max(0,Math.min(nv,j)))]}
  for(let i=0;i<=nu;i++)for(let j=0;j<w;j++){
    const normal=unit(cross(sub(at(i+1,j),at(i-1,j)),sub(at(i,j+1),at(i,j-1))));
    normals.push(normal);
  }
  const flip=typeof face==='number'?face<0:dot(normals[Math.floor(nu/2)*w+Math.floor(nv/2)],face)<0;
  if(flip)normals=normals.map(n=>mul(n,-1));
  for(let i=0;i<nu;i++)for(let j=0;j<nv;j++){
    const a=i*w+j,b=i*w+(j+1)%w;
    if(flip)idx.push(a,b,a+w,b,b+w,a+w);
    else idx.push(a,a+w,b,b,a+w,b+w);
  }
  emit(mat,pts,idx,normals);
}
function loft(rows){
  return (u,v)=>spline(rows.map(r=>spline(r,v)),u);
}
function plate(mat,rows,face,nu,nv,offset,edges=[0,1,2,3],side=mat){
  const fn=loft(rows);
  grid(mat,nu,nv,fn,face);
  if(offset){
    const back=(u,v)=>add(fn(u,v),offset);
    grid(DARK,nu,nv,back,mul(face,-1));
    for(const k of edges){
      const edge=t=>k<2?fn(k,t):fn(t,k-2);
      const inward=t=>k<2?fn(k?.99:.01,t):fn(t,k===2?.01:.99);
      grid(side,k<2?nv:nu,1,(t,s)=>add(edge(t),mul(offset,s)),sub(edge(.5),inward(.5)));
    }
  }
  return fn;
}
// Sweep a rounded, ridged cross section along a curved centerline.
// The two radii are independent, so the tips flatten as they curl.
function sweep(mat,path,axis=X,steps=24,sides=12,section=null){
  function frame(t){
    const p=spline(path,t),c=p.slice(0,3);
    const dir=unit(sub(spline(path,Math.min(1,t+.001)).slice(0,3),spline(path,Math.max(0,t-.001)).slice(0,3)));
    const b=unit(cross(dir,axis)),a=cross(b,dir);
    return [c,mul(a,p[3]),mul(b,p[4]??p[3]),dir];
  }
  const fn=(u,v)=>{
    const [c,a,b]=frame(u);
    const [x,y]=section?spline(section,v,true):[cos(tau*v),sin(tau*v)];
    return add(c,add(mul(a,x),mul(b,y)));
  };
  grid(mat,steps,sides,fn,-1,true);
  for(const t of [0,1]){
    const [c,,,d]=frame(t);
    const rim=Array.from({length:sides},(_,i)=>fn(t,i/sides));
    const tris=[];
    for(let i=0;i<sides;i++)tris.push(sides,t?i:(i+1)%sides,t?(i+1)%sides:i);
    emit(mat,[...rim,c],tris,Array(sides+1).fill(mul(d,t?1:-1)));
  }
}
function line(path,r=2,axis=X,mat=SEAM,steps=14){
  sweep(mat,path.map(p=>[...p,r]),axis,steps,6);
}
function stud(c,axis,r=5){
  const n=unit(axis);
  const path=[[-2,1.12],[1,1.1],[2,.9],[3,.76],[3.6,.25]].map(([s,a])=>[...add(c,mul(n,s)),r*a]);
  sweep(TRIM,path,Y,4,10);
}

pair=true;
const ridge=[[1,0],[.91,.27],[.48,.79],[.1,.99],[-.35,.94],[-.85,.58],[-1,0],[-.86,-.58],[-.34,-.98],[.25,-.92],[.78,-.48],[.96,-.18]];
sweep(GOLD,[
 [114,407,730,44,46],[121,382,722,53,61],[143,332,685,64,77],[173,315,600,67,69],
 [229,349,496,65,69],[265,389,368,63,70],[295,382,255,60,68],
 [304,343,181,52,54],[301,279,127,39,40],[292,202,94,29,26],
 [281,129,79,11,12],[271,92,75,2.5,2.5]
],X,46,24,ridge);
sweep(GOLD,[
 [106,333,558,38,44],[139,316,480,43,46],[182,302,386,39,39],
 [208,276,318,29,30],[217,235,276,17,18],[207,165,250,2.5,2.5]
],X,27,16,ridge);

const blade=[[1,0],[.89,.23],[.43,.79],[-.08,1],[-.8,.74],[-1,0],[-.8,-.74],[-.08,-1],[.47,-.75],[.91,-.19]];
for(const path of [
 [[220,517,490,36,45],[227,518,472,37,45],[239,531,429,36,44],[277,560,357,32,39],[303,607,303,21,26],[318,663,272,10,13],[322,704,260,1.5,1.5]],
 [[218,597,513,37,41],[230,606,496,37,41],[239,633,448,39,44],[281,692,399,35,44],[302,758,350,30,36],[319,808,283,22,24],[333,832,220,11,12],[344,836,180,2,2]],
 [[201,648,568,33,34],[210,658,548,33,36],[222,681,521,33,34],[245,747,478,30,33],[258,816,436,24,29],[270,868,387,17,20],[288,903,337,8,9],[304,923,311,1.5,1.5]]
]) sweep(GOLD,path,X,30,20,blade);

// Open helmet bowl. The rim rises at the nape and dips below the jaw pivot.
pair=false;
function bowl(t,v,inset=0){
  const a=t*tau, f=(1-cos(a))/2;
  const [r,h,z,d]=spline([
    [1,246,511,1],[84,257,512,102],[148,293,512,183],
    [194,354,511,235],[218,424,508,258],[224,493,504,260],
    [218,534+67*f,498,248],[196,565+157*f,492,233]
  ],v);
  const k=1-inset/225;
  return [r*sin(a)*k,h+inset*(1-v),z-d*cos(a)*k-87*Math.max(0,v-.7)*3.3*Math.max(0,-cos(a))];
}
grid(WHITE,21,56,(v,u)=>bowl(u,v*.66),1,true);
grid(TRIM,9,56,(v,u)=>bowl(u,.66+v*.34),1,true);
grid(DARK,19,56,(v,u)=>bowl(u,v,14),-1,true);
grid(DARK,2,56,(v,u)=>lerp(bowl(u,1,14),[0,600,498],v*.999),-1,true);
grid(SILVER,3,56,(v,u)=>bowl(u,1,14*v),-1,true);
grid(SILVER,3,56,(v,u)=>bowl(u,.98+v*.02,-4),1,true);
// Close the crown with a triangle fan.
const crown=Array.from({length:56},(_,i)=>bowl(i/56,0));
emit(WHITE,[[0,246,511],...crown],crown.flatMap((_,i)=>[0,i+1,1+(i+1)%56]),Array(57).fill([0,-1,0]));
pair=true;
function rear(u,v){
  const low=spline([[.98],[.97],[.94],[.736],[.69],[.74],[.88],[.97],[.99]],u)[0];
  return bowl(.31*u,.32+(low-.32)*v,-5);
}
grid(WHITE,30,14,rear,[1,0,-1]);
line(Array.from({length:17},(_,i)=>rear(i/16,1)),3,Y,SEAM,36);
stud(rear(.19,.96),[.35,0,-1]);
stud(rear(.84,.93),X);
line(Array.from({length:9},(_,i)=>rear(.255+i*.012,1)),5,Y,RUBBER);
line(Array.from({length:9},(_,i)=>bowl(.25+i*.016,.982,-4)),2,Y,SEAM);
stud(bowl(.105,.958,-7),[.55,0,-1],5);
plate(WHITE,[
 [[0,420,244],[58,393,256],[107,376,287]],
 [[0,347,273],[66,340,285],[115,333,310]],
 [[0,280,343],[77,279,349],[116,293,371]],
 [[0,240,460],[68,247,460],[109,260,460]],
 [[0,236,527],[60,244,527],[105,263,527]],
 [[0,248,607],[54,256,607],[91,275,607]],
 [[0,276,670],[46,283,670],[75,299,670]]
],[0,-1,0],19,7,[0,14,13],[0,1,3],TRIM);
// Two raised transverse bands across the back of the crown.
for(const z of [367,428]){
  const y=z===367?264:241;
  plate(WHITE,[
    [[0,y+6,z-10],[63,y+10,z-10],[103,y+26,z-10]],
    [[0,y,z],[63,y+5,z],[103,y+21,z]],
    [[0,y-1,z+10],[63,y+4,z+10],[103,y+20,z+10]]
  ],[0,-1,-.5],5,9,[0,9,2],[0,1,3],SILVER);
}
line([[83,374,268],[87,364,275],[90,354,279]],2,X,TRIM);

// Center spine, silver crown, brows and eye gaskets
plate(SILVER,[
 [[0,259,638],[65,275,638],[140,327,643]],
 [[0,309,715],[62,321,708],[123,348,690]],
 [[0,390,776],[66,384,757],[111,385,725]],
 [[0,451,812],[44,444,796],[93,412,756]],
 [[0,526,845],[28,501,833],[73,469,791]]
], [0,-1,1],16,9,[0,9,-15],[1,3]);
const crest=plate(WHITE,[
 [[0,237,533],[42,241,535],[84,259,543]],
 [[0,252,621],[42,258,618],[76,270,618]],
 [[0,276,676],[36,278,670],[67,281,665]],
 [[0,304,718],[33,305,708],[65,299,695]],
 [[0,325,741],[26,323,738],[48,318,729]],
 [[0,408,804],[24,395,792],[48,375,779]]
],[0,-1,1],16,6,[0,8,-9],[1,3],TRIM);
stud(crest(.976,.8),[.25,-.5,1],4);
stud([66,401,772],[.45,-.4,1],5);

const brow=plate(WHITE,[
 [[203,432,483],[214,396,486],[203,368,502],[184,356,518],[164,350,530]],
 [[210,424,553],[222,402,552],[210,366,562],[171,346,580],[145,338,606]],
 [[210,426,609],[219,402,610],[197,377,616],[147,357,641],[106,361,674]],
 [[190,444,689],[195,419,694],[171,396,695],[114,379,714],[84,396,749]],
 [[148,475,762],[152,459,767],[131,431,763],[79,417,773],[49,439,799]],
 [[111,513,814],[111,498,816],[94,470,807],[60,447,804],[35,465,823]],
 [[78,556,851],[72,546,852],[55,515,844],[39,485,837],[23,484,838]]
],[1,-1,1],28,12,[-9,6,-9],[0,1,2,3],TRIM);

const eyeRows=[
 [[214,416,596],[216,428,601],[215,475,606],[216,495,616]],
 [[208,424,618],[208,458,630],[209,505,638],[206,536,647]],
 [[196,438,666],[197,481,671],[193,534,680],[186,551,689]],
 [[164,464,734],[175,502,727],[166,544,733],[159,555,742]],
 [[120,501,805],[140,523,783],[130,546,785],[114,557,804]],
 [[91,532,838],[108,544,821],[97,549,827],[90,555,839]],
 [[75,550,852],[78,554,850],[80,557,847],[79,561,847]]
];
const gasket=plate(RUBBER,eyeRows,[1,0,1],24,10,[-13,3,-16]);
function lens(u,v){
  const p=gasket(.168+.668*u+.054*(1-sin(Math.PI*v))*(1-u),.142+.657*v);
  const h=2+9*sin(u*Math.PI)*sin(v*Math.PI);
  return add(p,[h*.47,0,h*1.87]);
}
grid(EYE,24,12,lens,[1,0,1]);
for(const k of [0,1,2,3]){
  const edge=t=>k<2?lens(k,t):lens(t,k-2);
  line(Array.from({length:11},(_,i)=>edge(i/10)),3.3,X,RUBBER,20);
}

const cheek=plate(WHITE,[
 [[214,491,490],[218,505,495],[229,520,506],[229,545,516],[211,581,534],[203,595,550]],
 [[216,470,512],[231,502,520],[244,528,534],[244,557,547],[226,609,563],[208,620,580]],
 [[217,446,575],[234,511,565],[250,548,573],[248,573,583],[231,624,599],[210,636,613]],
 [[214,479,606],[231,519,601],[247,558,608],[245,583,617],[229,627,623],[208,640,633]],
 [[206,530,641],[219,550,640],[235,567,644],[234,586,646],[217,630,651],[199,637,657]],
 [[183,547,682],[198,558,687],[213,572,687],[211,588,686],[198,621,685],[181,629,691]],
 [[151,553,743],[161,559,733],[171,570,722],[168,585,724],[160,611,727],[152,615,730]]
],[1,0,1],24,12,[-22,0,-14],[0,1,2,3],SILVER);
line(Array.from({length:8},(_,i)=>cheek(1,i/7)),2,X);
// Recessed border around the cheek and small fasteners at the pivots.
line(Array.from({length:9},(_,i)=>cheek(0,i/8)),2.3,Z,TRIM);
line(Array.from({length:9},(_,i)=>cheek(i/19,0)),2.2,X,TRIM);
line([[202,438,479],[210,453,484],[214,484,491],[216,504,496]],2.5,Z,SEAM);
stud([221,598,524],X,6);
stud([209,640,557],X,6);

// Hooked upper mandible. Sweep from the cheek seam to a hard center ridge.
const beak=plate(SILVER,[
 [[150,553,741],[161,559,733],[171,570,722],[168,585,724],[160,611,727],[152,615,730],[146,616,731]],
 [[120,553,805],[137,560,785],[143,566,762],[137,582,765],[133,607,767],[120,616,766],[108,617,761]],
 [[80,553,850],[103,559,837],[111,565,810],[104,580,810],[97,610,809],[91,630,811],[82,642,818]],
 [[58,527,855],[75,548,859],[87,572,860],[86,601,858],[78,632,850],[75,651,844],[68,660,839]],
 [[31,493,863],[47,535,880],[58,576,899],[58,625,899],[54,661,885],[51,673,872],[46,679,850]],
 [[14,477,884],[29,526,911],[39,591,934],[38,647,930],[32,692,913],[27,714,897],[23,724,884]],
 [[4,465,895],[11,538,944],[15,602,956],[15,652,950],[11,719,921],[9,741,902],[7,750,896]],
 [[0,461,898],[0,535,950],[0,601,962],[0,657,955],[0,718,926],[0,746,906],[0,753,897]]
],[1,-.3,1],32,19,[0,0,-15],[0,2,3],TRIM);
for(const [lo,hi,mat] of [[.568,.602,SEAM],[.602,.66,DARK]]){
  grid(mat,6,9,(u,v)=>{
    const a=.615+(lo+(hi-lo)*u-.615)*(1-.91*v);
    let p=beak(a+.045*v+.014*sin(v*Math.PI),.24+v*.148+.026*Math.abs(a-.61)*18);
    return add(p,[2,0,2]);
  },[1,0,1]);
}

// A recessed, dark throat leaves space between the two moving shells.
plate(DARK,[
 [[196,504,571],[206,589,574],[177,640,604],[137,663,621]],
 [[179,511,682],[168,566,687],[126,646,681],[91,662,675]],
 [[119,515,757],[107,575,750],[91,634,742],[59,661,723]],
 [[62,525,816],[56,596,815],[48,654,810],[36,662,780]],
 [[0,504,865],[0,589,866],[0,674,857],[0,669,784]]
],[1,0,1],16,12);

jaw=1;
const mandible=plate(WHITE,[
 [[187,592,557],[200,608,564],[201,624,574],[180,652,582],[172,655,588]],
 [[181,611,625],[204,626,618],[202,661,620],[180,692,628],[161,703,638]],
 [[158,615,670],[184,659,665],[177,688,669],[158,718,663],[138,729,667]],
 [[149,638,695],[163,675,696],[160,705,699],[135,731,706],[116,741,708]],
 [[119,669,748],[124,691,752],[121,716,758],[100,738,756],[88,747,753]],
 [[79,697,800],[83,715,803],[79,737,807],[60,761,800],[55,770,794]],
 [[35,739,836],[43,754,837],[38,774,840],[28,794,834],[22,800,828]],
 [[16,767,855],[16,783,854],[14,793,854],[10,801,852],[7,804,850]],
 [[0,774,855],[0,789,859],[0,803,861],[0,810,861],[0,815,860]]
],[1,0,1],32,12,[0,-7,-12],[0,2,3],WHITE);
// The lining travels with the jaw and overlaps the throat throughout the arc.
grid(DARK,32,9,(u,v)=>{
  const lip=add(mandible(u,0),[0,-7,-12]);
  return lerp(lip,[0,591,615],v*.999);
},[0,-1,1]);
stud(mandible(.20,.29),[1,0,.25],7);
stud(mandible(.29,.80),[1,0,.3],5);
pair=false;
jaw=0;

// Bake soft contact shading into COLOR_0. For each direction on the unit
// sphere, rasterize the helmet into a small orthographic depth buffer.
// Measure visibility over the outward hemisphere of each vertex.
function bake(){
  const meshes=parts.flatMap(p=>[...p.values()]);
  const points=[],indices=[],normals=[];
  for(const {p,n,idx} of meshes){
    const offset=points.length;
    for(const i of idx)indices.push(i+offset);
    points.push(...p); normals.push(...n);
  }
  const N=points.length, res=640, samples=96;
  const depth=new Float32Array(res*res);
  const [x,y,z,light,total]=Array.from({length:5},()=>new Float32Array(N));
  for(let k=0;k<samples;k++){
    const a=k*2.39996323,b=(k+.5)*2/samples-1,r=Math.sqrt(1-b*b);
    const dir=[cos(a)*r,b,sin(a)*r],u=unit(cross(dir,Y)),v=cross(dir,u);
    depth.fill(-Infinity);
    for(let i=0;i<N;i++){
      const p=sub(points[i],[0,500,500]);
      x[i]=res/2+dot(p,u)*.44;
      y[i]=res/2+dot(p,v)*.44;
      z[i]=dot(p,dir);
    }
    for(let t=0;t<indices.length;t+=3){
      const i=indices[t],j=indices[t+1],h=indices[t+2];
      const dx=x[j]-x[i],dy=y[j]-y[i],ex=x[h]-x[i],ey=y[h]-y[i];
      const det=dx*ey-dy*ex;
      if(Math.abs(det)<.00001)continue;
      const right=Math.max(x[i],x[j],x[h]),left=Math.ceil(Math.min(x[i],x[j],x[h]));
      const bottom=Math.max(y[i],y[j],y[h]);
      for(let py=Math.ceil(Math.min(y[i],y[j],y[h]));py<=bottom;py++){
        for(let px=left;px<=right;px++){
          const s=((px-x[i])*ey-(py-y[i])*ex)/det;
          const q=((py-y[i])*dx-(px-x[i])*dy)/det;
          if(s<0||q<0||s+q>1)continue;
          const d=z[i]+s*(z[j]-z[i])+q*(z[h]-z[i]);
          const at=py*res+px;
          if(d>depth[at])depth[at]=d;
        }
      }
    }
    for(let i=0;i<N;i++){
      const w=dot(normals[i],dir);
      if(w<=0)continue;
      total[i]+=w;
      if(z[i]+3.2/w>=depth[Math.round(y[i])*res+Math.round(x[i])])light[i]+=w;
    }
  }
  let i=0;
  for(const m of meshes){
    m.ao=m.p.map(()=>{
      const visibility=light[i]/(total[i]||1);
      i++;
      return Math.min(1,.46+.60*visibility);
    });
  }
}
bake();

const pivots=[[0,506,515],[0,613,595]];
const gltf={asset:{version:'2.0',generator:'build.mjs'},scene:0,scenes:[{nodes:[0]}],
  nodes:[{name:'Helmet',mesh:0,children:[1]},{name:'Jaw',mesh:1}],
  meshes:[],materials,accessors:[],bufferViews:[],buffers:[]};
const transform=([x,y,z])=>[x,-y,z];
const local=(p,i)=>mul(transform(sub(p,pivots[i])),1/400);
gltf.nodes[1].translation=local(pivots[1],0);
const chunks=[];
let size=0,tris=0;
function pack(data,index=false){
  const bytes=Buffer.from(data.buffer);
  const acc={componentType:index?5123:5126,type:index?'SCALAR':'VEC3',count:data.length/(index?1:3),bufferView:gltf.bufferViews.length};
  if(!index){
    const low=[Infinity,Infinity,Infinity], high=low.map(x=>-x);
    data.forEach((v,i)=>{
      if(!Number.isFinite(v))throw Error('invalid coordinate');
      low[i%3]=Math.min(low[i%3],v); high[i%3]=Math.max(high[i%3],v);
    });
    Object.assign(acc,{min:low,max:high});
  }
  gltf.bufferViews.push({buffer:0,byteOffset:size,byteLength:bytes.length,target:index?34963:34962});
  chunks.push(bytes);size+=bytes.length;
  if(size%4){chunks.push(Buffer.alloc(2));size+=2}
  return gltf.accessors.push(acc)-1;
}
for(const [i,part] of parts.entries()){
  const primitives=[];
  for(const [material,{p,n,idx,ao}] of part){
    if(n.some(v=>Math.abs(Math.hypot(...v)-1)>1e-5))throw Error('invalid normal');
    if(idx.some(i=>i<0||i>=p.length))throw Error('index outside primitive');
    if(p.length>=65536)throw Error('index overflow');
    tris+=idx.length/3;
    const POSITION=pack(Float32Array.from(p.flatMap(v=>local(v,i))));
    const NORMAL=pack(Float32Array.from(n.flatMap(transform)));
    // Darken the bevel at the perimeter of each 24 x 12 lens patch.
    const COLOR_0=pack(Float32Array.from(ao.flatMap((a,j)=>{
      if(material===EYE){
        const v=(j%13)/12,u=(Math.floor(j/13)%25)/24;
        a=.51+.49*Math.min(1,5*u,5*(1-u),4*v,4*(1-v));
      }
      return [a,a,a];
    })));
    primitives.push({material,attributes:{POSITION,NORMAL,COLOR_0},indices:pack(Uint16Array.from(idx),true)});
  }
  gltf.meshes.push({primitives});
}
gltf.buffers.push({byteLength:size});
const json=JSON.stringify(gltf);
const desc=Buffer.from(json.padEnd((json.length+3)&~3,' '));
const words=(...a)=>Buffer.from(new Uint32Array(a).buffer);
const glb=Buffer.concat([words(0x46546c67,2,size+28+desc.length,desc.length,0x4e4f534a),desc,words(size,0x004e4942),...chunks]);
writeFileSync(new URL('../../media/helmet/helmet.glb',import.meta.url),glb);
console.log(tris,'triangles,',glb.length,'bytes');
