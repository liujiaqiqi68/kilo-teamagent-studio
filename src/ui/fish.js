"use strict";
function createFishCompanion(api,showTask,showWorkflow){
  const id=k=>document.getElementById(k),panel=id("fishPanel"), face=id("fishFace"),status=id("fishStatus"),line=id("fishLine"),action=id("fishAction"),quiet=id("fishQuiet"),toggle=id("fishDesktop");
  const motion=matchMedia("(prefers-reduced-motion: reduce)"),rewardFor=TeamFish.oncePerFlow();
  const art=new Image();art.onload=()=>paintPortrait();art.src=id("fishAtlas").src;
  let canChoose=false,ownerToken="";
  let view=TeamFish.read(null,[]),model=TeamFish.identity(""),calm=api.getState?.()?.fishQuiet===true,desktop=false;
  let last="",attention="",greeting=0,dancing=0;
  const verbs={ask:"定位待处理会话",issue:"查看问题记录",retry:"查看重试记录",review:"查看复核会话",verified:"打开验收依据",ended:"查看记录",solo:"查看本轮记录"};
  function paintPortrait(){
    const canvas=id("fishLeadSprite"),g=canvas.getContext("2d");if(!g||!art.complete||!art.naturalWidth)return;
    g.clearRect(0,0,224,256);g.drawImage(art,model.index*224,0,224,256,0,0,224,256);
  }
  function paint(){
    panel.dataset.kind=view.kind;panel.dataset.quiet=String(calm);status.textContent=view.label;
    id("fishCounts").textContent=view.count;id("fishModel").textContent=model.name;
    line.textContent=calm&&["work","review","idle","retry"].includes(view.kind)?"安静陪伴中，任务记录照常更新。":view.speech;
    id("fishCharacter").hidden=!(canChoose && model.canBind && ownerToken);
    face.setAttribute("aria-label","和"+(model.index?TeamFish.familyNames[model.index]+" 角色":"主代理")+"打招呼");
    action.hidden=!view.target;action.textContent=verbs[view.kind]||"查看小队";
    quiet.setAttribute("aria-pressed",String(calm));quiet.textContent=calm?"安静 · 已开":"安静模式";
    toggle.setAttribute("aria-pressed",String(desktop));toggle.textContent=desktop?"收起桌宠":"显示桌宠";paintPortrait();
  }
  function stop(){clearTimeout(dancing);panel.classList.remove("fish-dance");paintPortrait();}
  function dance(){stop();if(calm||motion.matches||document.hidden)return;paintPortrait();void face.offsetWidth;panel.classList.add("fish-dance");dancing=setTimeout(stop,1200);}
  function touch(msg){clearTimeout(greeting);line.textContent=msg+(["ask","issue","stale","offline","switch","unknown"].includes(view.kind)?"　"+view.speech:"");id("fishAnnounce").textContent=line.textContent;greeting=setTimeout(paint,2200);}
  function transition(next,avatar){
    const earned=rewardFor(next);const sig=JSON.stringify([next.root,next.flow,next.kind,next.label,next.count,next.target,avatar,ownerToken]);
    if(sig===last)return;last=sig;clearTimeout(greeting);stop();view=next;model=avatar;paint();
    if(earned)dance();
    const important=["ask","issue","stale"].includes(next.kind)?JSON.stringify([next.root,next.kind,next.label,next.target?.id]):"";
    if(important&&important!==attention)id("fishAnnounce").textContent=next.label+"。"+next.speech;attention=important;
  }
  face.addEventListener("click",()=>touch("碰个手。你先忙，我陪着。"));
  id("fishDance").addEventListener("click",()=>{
    if(["ask","issue","retry","stale","offline","switch","unknown"].includes(view.kind)){touch("我先守着这条进度。");return;}
    touch(calm||motion.matches?"安静碰个手。":"来，一起摇一摇。");dance();
  });
  action.addEventListener("click",()=>{if(view.target?.type==="workflow")showWorkflow();else if(view.target)showTask(view.target.type==="member"?view.target.id:null);});
  id("fishCharacter").addEventListener("click",()=>api.postMessage({type:"fish-character-pick",root:view.root,owner:ownerToken}));
  toggle.addEventListener("click",()=>api.postMessage({type:"fish-toggle"}));
  quiet.addEventListener("click",()=>{calm=!calm;api.setState?.({...api.getState?.(),fishQuiet:calm});stop();paint();api.postMessage({type:"fish-quiet",value:calm});id("fishAnnounce").textContent=calm?"已安静。待决定事项仍会显示。":"已关闭安静模式，角色动作遵循系统偏好。";});
  motion.addEventListener("change",()=>{if(motion.matches)stop();});document.addEventListener("visibilitychange",()=>{if(document.hidden)stop();});
  paint();
  return {
    inspect(key){if(view.target&&key===TeamFish.navigationKey(view,model))action.click();},
    update(s,rows){ownerToken=s.connection==="ready"&&/^[a-f0-9]{64}$/.test(s.petOwner||"")?s.petOwner:"";transition(TeamFish.read(s,rows),TeamFish.identity(s.connection==="ready"?s.root?.model:"",s.petCharacter));},
    switching(){ownerToken="";transition({...TeamFish.read(null,[]),kind:"switch",label:"正在换会话",speech:"等新会话的第一条回执。"},TeamFish.identity(""));},
    applyCharacter(msg){
      if(view.root===msg.root&&model.canBind&&ownerToken!==""&&ownerToken===msg.owner&&Number.isInteger(msg.index)&&msg.index>=0&&msg.index<TeamFish.familyNames.length){
        model={...model,index:msg.index};last="";paint();
      }
    },
    host(msg){canChoose=msg.allowed===true;desktop=msg.enabled===true;toggle.hidden=msg.allowed!==true;toggle.disabled=msg.busy===true;
      if(typeof msg.quiet==="boolean"&&calm!==msg.quiet){calm=msg.quiet;stop();api.setState?.({...api.getState?.(),fishQuiet:calm});}paint();}
  };
}
