(() => {
 'use strict';

 const canvas = document.createElement('canvas');
 canvas.setAttribute('aria-hidden','true');
 const reduced = matchMedia('(prefers-reduced-motion: reduce)');
 const frameMs = 1000/30;
 const turnSeconds = 0.18;
 const rest = {x:-0.18, y:0.04, pitch:0.1, yaw:-0.7, jaw:0.04};
 const still = {
  idle:rest,
  working:{...rest, pitch:0.04, jaw:0.45},
  answer:{...rest, x:0, y:0, yaw:0, jaw:0},
  offline:{...rest, y:-0.21, pitch:0.25, yaw:-0.5, jaw:0}
 };
 let viewer, slot, state, frame, lastDraw, width, height;
 let seconds = 0, talk = 0, pose, turnFrom, turnStart;
 const between = (a,b) => a + Math.random()*(b-a);
 const dartInterval = () => between(2.2,4);
 let dart = {start:0, next:dartInterval(), x:0, y:0, dx:0, dy:0, glance:false};

 function roaming(elapsed){
  if(seconds >= dart.next){
   const x = between(-0.18,0.18), y = between(-0.06,0.06);
   dart = {
    start:seconds, next:seconds+dartInterval(), x, y,
    dx:x-dart.x, dy:y-dart.y, glance:state==='idle' && Math.random()<0.4
   };
  }
  const age = seconds-dart.start;
  const damping = 8, stiffness = 26;
  const decay = damping/2, speed = Math.sqrt(stiffness-decay*decay);
  const envelope = Math.exp(-decay*age);
  const left = envelope*(Math.cos(speed*age)+decay/speed*Math.sin(speed*age));
  const heading = dart.dx*envelope*stiffness/speed*Math.sin(speed*age);
  const glance = dart.glance && age<1.6 ? Math.sin(Math.PI*age/1.6)**2 : 0;
  talk += (Number(state==='working')-talk)*(1-Math.exp(-elapsed/0.6));
  const flap = 0.9*Math.max(0,Math.sin(seconds*11))*(0.55+0.45*Math.sin(seconds*3.7));
  return {
   x:rest.x + dart.x-dart.dx*left + 0.18*glance,
   y:rest.y + dart.y-dart.dy*left + 0.05*Math.sin(seconds*2.6),
   pitch:rest.pitch + 0.06*Math.sin(seconds*0.8),
   yaw:rest.yaw + 0.16*Math.sin(seconds*0.5) + 0.1*heading + 1.1*glance,
   jaw:rest.jaw + (flap-rest.jaw)*talk
  };
 }

 function moving(){
  return !reduced.matches && (state==='idle' || state==='working');
 }

 function nextPose(elapsed){
  if(reduced.matches && state==='answer'){
   turnFrom = null;
   return {...still.answer,yaw:-0.35};
  }
  const target = moving() ? roaming(elapsed) : still[state];
  const progress = (seconds-turnStart)/turnSeconds;
  if(!turnFrom || progress>=1 || reduced.matches){
   turnFrom = null;
   return target;
  }
  const ease = progress*progress*(3-2*progress);
  const result = {};
  for(const key in target)result[key] = turnFrom[key]+(target[key]-turnFrom[key])*ease;
  return result;
 }

 function schedule(){
  if(slot && viewer && !frame && !document.hidden)frame = requestAnimationFrame(draw);
 }

 function fallback(){
  viewer = null;
  slot?.classList.remove('live');
  canvas.remove();
 }

 function draw(now){
  frame = null;
  if(!slot || !viewer || document.hidden)return;
  if(now-lastDraw < frameMs-0.1)return schedule();
  const elapsed = lastDraw ? Math.min((now-lastDraw)/1000,0.1) : 0;
  lastDraw = now;
  seconds += elapsed;
  pose = nextPose(elapsed);
  const {x,y,pitch,yaw,jaw} = pose;
  if(width!==canvas.width || height!==canvas.height){
   canvas.width = width;
   canvas.height = height;
  }
  try{
   viewer.draw({distance:10, scale:1.8, position:[x,y,0], rotation:[pitch,yaw,0], jaw});
  }catch{
   fallback();
   return;
  }
  if(!slot.classList.contains('live'))slot.classList.add('live');
  if(moving() || turnFrom)schedule();
 }

 function resize(){
  if(!slot || !viewer)return;
  const density = Math.max(1.5,Math.min(devicePixelRatio,2));
  width = Math.round(slot.clientWidth*density);
  height = Math.round(slot.clientHeight*density);
  schedule();
 }
 const observer = new ResizeObserver(resize);
 function mount(destination,nextState){
  observer.disconnect();
  slot = destination;
  if(state!==nextState){
   if(!moving() || nextState==='answer' || nextState==='offline'){
    turnFrom = pose;
    turnStart = seconds;
    talk = 0;
   }
   state = nextState;
  }
  if(!slot){
   canvas.remove();
   return;
  }
  if(viewer){
   slot.append(canvas);
   slot.classList.add('live');
  }
  observer.observe(slot);
  resize();
 }

 async function initialize(){
  try{
   const model = Uint8Array.from(atob(window.HELMET_GLB),c=>c.charCodeAt(0));
   viewer = await window.HelmetViewer.create(canvas,model.buffer);
   if(slot)slot.append(canvas);
   resize();
  }catch{
   fallback();
  }
 }
 canvas.addEventListener('webglcontextlost',event=>{
  event.preventDefault();
  fallback();
 });
 canvas.addEventListener('webglcontextrestored',initialize);
 document.addEventListener('visibilitychange',()=>{
  cancelAnimationFrame(frame);
  frame = lastDraw = null;
  schedule();
 });
 reduced.addEventListener('change',schedule);
 window.mobileHelmet = {mount};
 initialize();
})();
