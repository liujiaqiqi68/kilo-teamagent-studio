"use strict";
// Both web surfaces sample the same GLSL-baked tracks as the Windows pet.
function petGestures(sprite, motionImage, fxImage, overlay) {
  const roles={idle:[0,4000],work:[1,2200],wave:[2,960],jump:[3,980],dance:[4,1300],drag:[5,950]};
  let pixels=null, ambient="idle", calm=false, foreground="", movement=null, flashes=null, serial=0;
  const reduced=matchMedia("(prefers-reduced-motion: reduce)");
  function load() {
    if(motionImage.naturalWidth!==128||motionImage.naturalHeight!==6)return;
    const canvas=document.createElement("canvas");canvas.width=128;canvas.height=6;
    const g=canvas.getContext("2d");if(!g)return;
    g.drawImage(motionImage,0,0);pixels=g.getImageData(0,0,128,6).data;start(ambient,false);
  }
  function clear() {
    serial++;movement?.cancel();flashes?.cancel();movement=null;flashes=null;foreground="";
    overlay.hidden=true;
  }
  function start(role,manual) {
    if(!roles[role]||!manual&&foreground)return;
    clear();
    if(document.hidden||!manual&&(calm||reduced.matches))return;
    const token=serial,[row,duration]=roles[role],low=reduced.matches;
    if(!pixels||typeof sprite.animate!=="function")return;
    const keyframes=[];
    for(let i=0;i<=32;i++){
      const col=Math.round(i*127/32),ptr=(row*128+col)*4;
      const x=(pixels[ptr]-128)/127*12,y=(pixels[ptr+1]-128)/127*42,a=(pixels[ptr+2]-128)/127*12;
      keyframes.push({offset:i/32,transform:low?"none":`translate(${x.toFixed(2)}px,${y.toFixed(2)}px) rotate(${a.toFixed(2)}deg)`});
    }
    movement=sprite.animate(keyframes,{duration,iterations:manual?1:Infinity});
    if(!manual)return;
    foreground=role;
    if(fxImage.complete&&fxImage.naturalWidth===384&&fxImage.naturalHeight===288) {
      overlay.hidden=false;const fxRow=role==="jump"?0:role==="dance"?2:1;
      overlay.style.backgroundImage="url("+fxImage.src+")";overlay.style.backgroundSize="400% 300%";
      overlay.style.backgroundPositionY=fxRow*50+"%";
      flashes=overlay.animate(["0%","33.333%","66.667%","100%","100%"].map((x,i)=>({backgroundPositionX:x,offset:i/4,easing:"steps(1,end)"})),
        {duration,fill:"forwards"});
    }
    movement.onfinish=()=>{if(token===serial){clear();start(ambient,false);}};
  }
  function base(state,quiet){
    const next=["work","review","read","check","retry"].includes(state)?"work":"idle";
    if(next===ambient&&calm===quiet)return;
    ambient=next;calm=quiet;
    if(!foreground)start(ambient,false);
  }
  function resume(){clear();start(ambient,false);}
  motionImage.addEventListener("load",load);if(motionImage.complete)load();
  reduced.addEventListener("change",resume);document.addEventListener("visibilitychange",resume);
  return {play(action){start(action,true);},base};
}
