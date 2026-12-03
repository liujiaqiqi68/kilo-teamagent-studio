"use strict";
const ROLE={
 lead:{name:"主控",pet:"领航狐",t:"#ffb37c",body:"#ee925d",shade:"#98526a",light:"#ffddb0",trim:"#90f5d2",x:.50,y:.46},
 web:{name:"前端",pet:"像素猫",t:"#c5acff",body:"#ac8fe7",shade:"#65518f",light:"#e3d7ff",trim:"#78e1e3",x:.225,y:.285},
 api:{name:"后端",pet:"齿轮熊",t:"#83e2ba",body:"#69c89e",shade:"#3c7e78",light:"#c7f4d6",trim:"#ffc773",x:.225,y:.735},
 vision:{name:"看图",pet:"雷达兔",t:"#91ccff",body:"#76aee0",shade:"#486892",light:"#d4ebff",trim:"#ffbdd8",x:.775,y:.285},
 review:{name:"复核",pet:"校对企鹅",t:"#f1bc75",body:"#e9b56e",shade:"#946674",light:"#fff0c9",trim:"#a4e8c0",x:.775,y:.735}
};
const baseRoles=["lead","web","api","vision","review"];
const byId=id=>document.getElementById(id);
function hashId(text){let v=2166136261;for(const c of String(text)){v^=c.codePointAt(0);v=Math.imul(v,16777619)}return v>>>0}
const tints=["#ebaa98","#9abcf1","#bda5ec","#82d6c0","#f2c27c","#91cce0","#dc9cba","#adcf90","#88b5db","#dfb191","#83cdca","#bab6ed"];
function styleFor(key,routes={}){
 if(!Object.hasOwn(ROLE,key)){
   const n=hashId(key),species=baseRoles[n%5],preset=ROLE[species],hue=(n>>>4)%360;
   const rgb=(l,s)=>{const a=s*Math.min(l,1-l),g=k=>{const f=(k+hue/30)%12;return Math.round(255*(l-a*Math.max(-1,Math.min(f-3,9-f,1)))).toString(16).padStart(2,"0")};return "#"+g(0)+g(8)+g(4)};
   const short=key.replace(/^role:/,"").replace(/^teamagent-/,"");
   ROLE[key]={name:key==="pending"?"待识别":short,pet:["彗星狐","星云猫","薄荷熊","天线兔","巡航企鹅"][n%5],t:rgb(.77,.67),body:rgb(.66,.65),shade:rgb(.42,.33),light:rgb(.87,.65),trim:tints[(n>>>9)%tints.length],species};
 }
 if(routes[key]?.label)ROLE[key].name=routes[key].label;
 return ROLE[key]
}
function portrait(canvas,role,identity=""){
 const c=canvas.getContext("2d"),d=styleFor(role),key=d.species||role;canvas.width=40;canvas.height=40;
 c.imageSmoothingEnabled=false;
 const ink="#17263c", eye="#183249",cheek="#f09ca7", paper="#dbf6e8";
 const box=(x,y,w,h,color)=>{c.fillStyle=color;c.fillRect(x,y,w,h)};
 const stepPoly=(points,color)=>{let lo=Math.floor(Math.min(...points.map(v=>v[1]))),hi=Math.ceil(Math.max(...points.map(v=>v[1])));for(let y=lo;y<hi;y++){const xs=[];for(let a=0,b=points.length-1;a<points.length;b=a++){const [x0,y0]=points[a],[x1,y1]=points[b],sy=y+.5;if((y0>sy)!==(y1>sy))xs.push(x0+(sy-y0)*(x1-x0)/(y1-y0))}xs.sort((a,b)=>a-b);for(let k=0;k+1<xs.length;k+=2)box(Math.round(xs[k]),y,Math.round(xs[k+1])-Math.round(xs[k]),1,color)}};
 function ear(points,inside){stepPoly(points,ink);stepPoly(inside,d.body)}
 // Each silhouette has a distinct pair of ears, crest, or rim.
 if(key==="lead"||key==="web"){
   ear([[5,15],[5,4],[9,4],[16,11],[15,16]],[[7,13],[7,6],[10,7],[14,12]]);
   ear([[25,11],[32,3],[35,3],[34,16]],[[27,12],[32,6],[33,6],[32,14]]);
   box(8,8,2,4,key==="web"?cheek:d.trim);box(30,8,2,4,cheek);
 }else if(key==="vision"){
   ear([[11,13],[8,3],[10,0],[14,1],[17,12]],[[12,11],[10,3],[12,2],[15,11]]);
   ear([[23,12],[25,2],[28,0],[30,1],[29,5],[26,14]],[[24,12],[26,3],[28,2],[27,8]]);
   box(11,4,2,4,cheek);box(26,4,1,5,cheek);
 }else if(key==="api"){
   box(5,8,8,8,ink);box(6,7,6,2,ink);box(7,9,4,4,d.light);
   box(27,8,8,8,ink);box(28,7,6,2,ink);box(29,9,4,4,d.light);
 }else{
   stepPoly([[14,13],[14,8],[18,10],[19,5],[23,8],[25,6],[27,13]],ink);
   box(19,8,2,4,d.light);box(22,9,3,3,d.body);
 }
 const head=[[8,12],[12,9],[27,9],[32,12],[34,15],[34,24],[30,28],[10,28],[6,24],[6,16]];
 stepPoly(head,ink);
 stepPoly([[9,13],[13,11],[26,11],[30,13],[32,16],[32,23],[29,26],[11,26],[8,23],[8,16]],d.body);
 box(12,11,14,2,d.light);box(9,15,2,4,d.light);box(30,19,2,5,d.shade);
 // Shared tiny suit and articulated boots
 stepPoly([[12,26],[28,26],[31,31],[28,35],[25,37],[15,37],[10,34],[10,30]],ink);
 box(13,27,14,7,d.shade);box(14,28,11,5,d.body);box(16,29,6,4,d.light);
 box(11,34,7,4,ink);box(22,34,7,4,ink);box(12,35,5,2,d.body);box(24,35,4,2,d.light);
 if(key==="review"){
   stepPoly([[11,18],[15,14],[19,15],[21,18],[24,15],[28,15],[31,18],[30,24],[26,26],[14,25],[10,22]],d.light);
   box(14,18,2,3,eye);box(25,18,2,3,eye);box(19,20,5,2,"#df8e4e");box(20,22,3,1,d.shade);
   box(23,26,9,11,ink);box(24,27,7,8,paper);box(26,26,4,2,d.shade);box(25,31,2,2,"#4e9f83");box(27,32,1,1,"#4e9f83");box(28,30,2,2,"#4e9f83");
 }else{
   stepPoly([[10,17],[13,15],[27,15],[30,17],[30,22],[27,25],[13,25],[10,22]],d.light);
   if(key==="vision"){
    box(10,16,19,6,d.shade);box(11,17,9,4,eye);box(12,17,3,2,d.trim);box(18,19,1,1,"#72dded");box(22,17,6,4,"#40618d");box(24,18,2,2,paper);
    box(29,16,5,5,ink);box(31,17,2,2,d.trim);box(19,28,4,4,eye);box(20,29,2,2,d.trim);
   }else{
    box(13,17,3,4,eye);box(24,17,3,4,eye);box(13,17,1,1,paper);box(24,17,1,1,paper);
    if(key==="lead"){box(12,15,4,1,d.shade);box(24,15,4,1,d.shade)}
   }
   box(11,21,3,1,cheek);box(27,21,2,1,cheek);box(19,21,3,1,d.shade);
   if(key==="lead"){
    box(10,26,16,2,d.trim);stepPoly([[13,27],[19,27],[15,31],[12,31]],"#509d9e");
    box(7,28,5,5,ink);box(8,29,3,3,d.body);box(28,25,5,5,ink);box(29,26,3,2,d.light);
    box(21,30,2,2,d.trim);
   }else if(key==="web"){
    box(6,17,3,7,ink);box(5,18,3,4,d.trim);box(30,17,4,7,ink);box(32,18,2,4,d.trim);box(28,23,3,1,ink);
    stepPoly([[4,28],[16,28],[18,33],[6,33]],ink);box(6,29,9,3,"#71c6c7");box(8,30,3,1,paper);box(6,33,14,1,d.shade);
   }else if(key==="api"){
    box(11,12,19,3,d.shade);box(10,13,21,2,d.trim);box(17,11,5,3,d.light);
    box(25,28,4,2,ink);box(23,30,10,7,ink);box(24,31,8,5,d.trim);box(27,32,2,2,paper);
   }
 }
 if(identity){
   const n=hashId(identity),accent=tints[n%tints.length];box(14,26,10,2,accent);
   const side=(n>>>5)%2?6:30,trim=(n>>>7)%4;
   if(trim===0){box(side,14,3,2,accent);box(side,12,1,2,d.light)}
   if(trim===1){box(14,12,5,2,accent);box(19,11,2,2,d.light)}
   if(trim===2){box(side,18,3,4,accent);box(side+1,19,1,1,ink)}
   if(trim===3){box(21,13,6,1,accent);box(25,12,2,1,accent)}
   for(let j=0;j<9;j++)box(16+j%3,29+Math.floor(j/3),1,1,((n>>>(10+j))&1)?ink:accent);
 }
}
function drawDeck(canvas,units,phase,reduced){
 const ctx=canvas.getContext("2d"),rect=canvas.getBoundingClientRect(),w=rect.width,h=rect.height;
 if(!w||!h)return;const dpr=Math.min(2,devicePixelRatio||1),px=Math.round(w*dpr),py=Math.round(h*dpr);
 if(canvas.width!==px||canvas.height!==py){canvas.width=px;canvas.height=py}
 ctx.setTransform(dpr,0,0,dpr,0,0);ctx.clearRect(0,0,w,h);
 const line=(pts,color,thick=1)=>{ctx.beginPath();pts.forEach(([x,y],i)=>i?ctx.lineTo(x*w,y*h):ctx.moveTo(x*w,y*h));ctx.strokeStyle=color;ctx.lineWidth=thick;ctx.stroke()};
 const disc=(x,y,r,color)=>{ctx.fillStyle=color;ctx.beginPath();ctx.arc(x*w,y*h,r,0,Math.PI*2);ctx.fill()};
 const oval=(x,y,rx,ry,color,thick=1)=>{ctx.beginPath();ctx.ellipse(x*w,y*h,rx*w,ry*h,0,0,Math.PI*2);ctx.strokeStyle=color;ctx.lineWidth=thick;ctx.stroke()};
 for(let i=0;i<82;i++){const x=((i*317+11)%991)/991,y=((i*i*79+145)%983)/983;disc(x,y,i%10===0?1.35:.7,i%5===0?"#a2c1d1":"#5c7994")}
 // A small ringed planet and navigation stars behind the working deck.
 const px0=w*.906,py0=h*.175,rad=Math.max(8,Math.min(17,w*.026));
 ctx.save();ctx.translate(px0,py0);ctx.rotate(-.32);
 ctx.strokeStyle="#8ba1d080";ctx.lineWidth=1.5;ctx.beginPath();ctx.ellipse(0,0,rad*1.67,rad*.30,0,Math.PI,Math.PI*2);ctx.stroke();
 ctx.save();ctx.beginPath();ctx.arc(0,0,rad,0,Math.PI*2);ctx.clip();const planet=ctx.createLinearGradient(-rad,-rad,rad,rad);planet.addColorStop(0,"#a6a6cf");planet.addColorStop(.52,"#6476a2");planet.addColorStop(1,"#2c4269");ctx.fillStyle=planet;ctx.fillRect(-rad,-rad,rad*2,rad*2);
 ctx.fillStyle="#aab3d950";ctx.fillRect(-rad,-rad*.35,rad*2,rad*.16);ctx.fillStyle="#425d852e";ctx.fillRect(-rad,rad*.12,rad*2,rad*.25);ctx.restore();
 ctx.strokeStyle="#bfbbdf";ctx.beginPath();ctx.ellipse(0,0,rad*1.67,rad*.30,0,0,Math.PI);ctx.stroke();ctx.restore();
 for(const [gx,gy] of [[.119,.22],[.68,.09],[.91,.66]]){line([[gx-.005,gy],[gx+.005,gy]],"#9ec7d6ab");line([[gx,gy-.009],[gx,gy+.009]],"#9ec7d6ab")}
 // Angular bridge viewport, orbital rails and vanishing floor grid.
 line([[0,.16],[.075,.04],[.31,.04]],"#5c80933f");line([[.72,.04],[.93,.04],[1,.16]],"#44729060");
 for(let k=-7;k<=7;k++){line([[.50+k*.10,.20],[.50+k*.20,1]],"#47708a25")}
 for(let i=0;i<7;i++){let y=.35+.014*i*i;line([[0,y],[1,y]],"#4e788925")}
 oval(.5,.56,.41,.32,"#49648464");oval(.5,.56,.365,.27,"#719bbb32");oval(.50,.53,.15,.12,"#6b9caa55");oval(.5,.53,.115,.088,"#7fb7bb85");
 for(let i=0;i<12;i++){const a=Math.PI*2*i/12;line([[.5+.407*Math.cos(a),.56+.316*Math.sin(a)],[.5+.417*Math.cos(a),.56+.324*Math.sin(a)]],"#95b4c073",1.4)}
 const coords=new Map(units.map(u=>[u.id,u]));
 for(const d of units){
  if(d.lead)continue;
  const parent=coords.get(d.parent)||units[0];if(!parent)continue;
  const offset=units.length>9?.027:.07;
  const a=[parent.x,parent.y+offset],b=[d.x,d.y+offset];
  const pts=[a,[a[0]+(b[0]-a[0])*.37,a[1]],[a[0]+(b[0]-a[0])*.71,b[1]],b];
  const s=d.state,active=s==="busy"||s==="retry",done=s==="finished";
  if(units.length>12&&!active)continue;
  line(pts,active?d.t:done?d.t+"83":"#627a9466",active?2:1.15);
  disc(pts[1][0],pts[1][1],2.3,active?d.t:"#526b82");
  if(active&&!reduced){const pos=((phase*.36+d.y)%1)*3,i=Math.min(2,Math.floor(pos)),f=pos-i;const x=pts[i][0]+(pts[i+1][0]-pts[i][0])*f,y=pts[i][1]+(pts[i+1][1]-pts[i][1])*f;disc(x,y,4,d.t+"52");disc(x,y,2.1,"#effffc")}
 }
 // Built-in corner consoles, drawn as two small instrument panels.
 for(const mirror of [false,true]){const tr=x=>mirror?1-x:x;
 line([[tr(.012),.955],[tr(.044),.88],[tr(.125),.88],[tr(.151),.955]],"#60809680",1.5);
 for(let i=0;i<5;i++){line([[tr(.042+i*.013),.916],[tr(.049+i*.013),.916]],i<3?"#80cbb590":"#b6b1c693",2)}
 }
}

