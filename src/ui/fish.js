"use strict";
function createFishCompanion(api,showTask,showWorkflow){
  const id=k=>document.getElementById(k),panel=id("fishPanel"), face=id("fishFace"),status=id("fishStatus"),line=id("fishLine"),action=id("fishAction"),quiet=id("fishQuiet"),toggle=id("fishDesktop");
  const moves=petGestures(id("fishLeadSprite"),id("fishMotion"),id("fishFxAtlas"),id("fishFx")),rewardFor=TeamFish.oncePerFlow();
  const art=new Image();art.onload=()=>paintPortrait();art.src=id("fishAtlas").src;
  let canChoose=false,ownerToken="";
  let view=TeamFish.read(null,[]),model=TeamFish.identity(""),calm=api.getState?.()?.fishQuiet===true,desktop=false;
  let last="",attention="",greeting=0,greetingText="";
  const verbs={ask:"定位待处理会话",issue:"查看问题记录",retry:"查看重试记录",review:"查看复核会话",verified:"打开验收依据",ended:"查看记录",solo:"查看本轮记录"};
  function paintPortrait(){
    const canvas=id("fishLeadSprite"),g=canvas.getContext("2d");if(!g||!art.complete||!art.naturalWidth)return;
    g.clearRect(0,0,224,256);g.drawImage(art,model.index*224,0,224,256,0,0,224,256);
  }
  function paint(){
    panel.dataset.kind=view.kind;panel.dataset.quiet=String(calm);status.textContent=view.label;
    id("fishCounts").textContent=view.count;id("fishModel").textContent=model.name;
    line.textContent=greetingText||(calm&&["work","review","idle","retry"].includes(view.kind)?"安静陪伴中，任务记录照常更新。":view.speech);
    id("fishCharacter").hidden=!(canChoose && model.canBind && ownerToken);
    face.setAttribute("aria-label","和"+(model.index?TeamFish.familyNames[model.index]+" 角色":"主代理")+"打招呼");
    action.hidden=!view.target;action.textContent=verbs[view.kind]||"查看小队";id("fishAck").hidden=!view.notice||!canChoose;
    quiet.setAttribute("aria-pressed",String(calm));quiet.textContent=calm?"安静 · 已开":"安静模式";
    toggle.setAttribute("aria-pressed",String(desktop));toggle.textContent=desktop?"收起桌宠":"显示桌宠";moves.base(view.kind,calm);paintPortrait();
  }
  function perform(action){
    const replies={jump:"跳起来啦！",dance:"陪你跳一支舞。",wave:"嗨，我在这里。"};
    if(!Object.hasOwn(replies,action))return;
    moves.play(action);if(desktop)api.postMessage({type:"fish-perform",action});
    clearTimeout(greeting);greetingText=replies[action];line.textContent=greetingText;
    id("fishAnnounce").textContent=greetingText;
    greeting=setTimeout(()=>{greetingText="";paint();},1800);
  }
  function transition(next,avatar){
    const earned=rewardFor(next);const sig=JSON.stringify([next.root,next.flow,next.kind,next.label,next.count,next.target,next.notice,avatar,ownerToken]);
    if(sig===last)return;last=sig;clearTimeout(greeting);greetingText="";view=next;model=avatar;paint();
    if(earned&&!calm)moves.play("dance");
    const important=["ask","issue","stale"].includes(next.kind)?JSON.stringify([next.root,next.kind,next.label,next.target?.id,next.notice]):"";
    if(important&&important!==attention)id("fishAnnounce").textContent=next.label+"。"+next.speech;attention=important;
  }
  face.addEventListener("click",()=>perform("wave"));
  id("fishDance").addEventListener("click",()=>perform("jump"));
  id("fishMove").addEventListener("change",e=>{perform(e.target.value);e.target.value="";});
  id("fishAck").addEventListener("click",()=>{if(view.notice)api.postMessage({type:"fish-acknowledge",root:view.root,notice:view.notice});});
  action.addEventListener("click",()=>{if(view.target?.type==="workflow")showWorkflow();else if(view.target)showTask(view.target.type==="member"?view.target.id:null);});
  id("fishCharacter").addEventListener("click",()=>api.postMessage({type:"fish-character-pick",root:view.root,owner:ownerToken}));
  toggle.addEventListener("click",()=>api.postMessage({type:"fish-toggle"}));
  quiet.addEventListener("click",()=>{calm=!calm;api.setState?.({...api.getState?.(),fishQuiet:calm});paint();api.postMessage({type:"fish-quiet",value:calm});id("fishAnnounce").textContent=calm?"已安静。仍可点动作。":"已关闭安静模式。";});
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
      if(typeof msg.quiet==="boolean"&&calm!==msg.quiet){calm=msg.quiet;api.setState?.({...api.getState?.(),fishQuiet:calm});}paint();}
  };
}
