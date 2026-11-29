const $=s=>document.querySelector(s);const INITIAL_MSG_LIMIT=16,OLDER_MSG_LIMIT=24,AUTO_PREFETCH_CHUNKS=3;let current=null,me=null,busy=false,viewEpoch=0,currentCharacters=[],actionChat=null,currentIsDraft=false,draftSaved=false,draftBaseline='',streamAbort=null,needsResync=false,stickToBottom=true,chatHasMore=false,chatOldestId=null,loadingOlder=false,currentSummaryUntil=0,currentParentChatId=null,currentPrivateCharacter='',editingAiMessageId=null;
const VALID_SIZES=new Set(['xs','sm','md','lg','xl']);
function applyFontSize(size){
 let s=VALID_SIZES.has(size)?size:'md';
 document.documentElement.dataset.fontSize=s;
 try{localStorage.setItem('dear_font_size',s)}catch{}
 for(const btn of document.querySelectorAll('#font-size-options [data-size]'))btn.setAttribute('aria-checked',String(btn.dataset.size===s));
}
(()=>{let s='md';try{s=localStorage.getItem('dear_font_size')||'md'}catch{}applyFontSize(s)})();
for(const btn of document.querySelectorAll('#font-size-options [data-size]'))btn.onclick=()=>applyFontSize(btn.dataset.size);
function distanceFromBottom(){let box=$('#messages');return box?box.scrollHeight-box.scrollTop-box.clientHeight:0}
function updateScrollBottomBtn(){let btn=$('#scroll-bottom-btn');if(!btn)return;btn.classList.toggle('hidden',!(current&&distanceFromBottom()>260))}
function scrollToBottom(smooth=false){let box=$('#messages');if(!box)return;stickToBottom=true;if(smooth)box.scrollTo({top:box.scrollHeight,behavior:'smooth'});else box.scrollTop=box.scrollHeight;updateScrollBottomBtn()}
function maybeAutoScroll(){if(stickToBottom){let box=$('#messages');if(box)box.scrollTop=box.scrollHeight}updateScrollBottomBtn()}
const emptyStoryTemplate=$('#messages .empty').cloneNode(true);
function updateEmptyStory(chats){if(current)return;let messages=$('#messages');if(chats.length===0){if(!messages.querySelector('.empty')){let empty=emptyStoryTemplate.cloneNode(true);empty.querySelector('#empty-new').onclick=newChat;messages.replaceChildren(empty)}}else messages.querySelector('.empty')?.remove()}
const characterTemplate=`# 중요 지침
묘사 방식:
가능한 것:
금지하는 것:

# 캐릭터의 이름
나이:
키:
직업/소속:

## 외형
체형:
인상:
얼굴 생김새:
복장:

## 성격
겉으로 보이는 성격:
실제 성격:

## 특징
습관:
좋아하는 것:
싫어하는 것:
약점:`;
async function decodeAvatarImage(file){
 if(!file||file.size>20*1024*1024)throw Error('사진은 20MB 이하로 선택해 주세요.');
 let image,release=()=>{};
 if(typeof createImageBitmap==='function'){try{image=await createImageBitmap(file);release=()=>image.close()}catch{}}
 if(!image){let url=URL.createObjectURL(file);try{image=await new Promise((resolve,reject)=>{let im=new Image();im.onload=()=>resolve(im);im.onerror=()=>reject(Error('이 기기에서 열 수 없는 이미지예요. JPG 또는 PNG로 다시 선택해 주세요.'));im.src=url})}finally{URL.revokeObjectURL(url)}}
 if(!image.width||!image.height){release();throw Error('사진 크기를 확인할 수 없어요.')}
 return {image,release};
}
async function convertFullPhoto(file){
 const {image,release}=await decodeAvatarImage(file);try{let canvas=document.createElement('canvas'),scale=Math.min(1,768/Math.max(image.width,image.height));
 for(let attempt=0;attempt<5;attempt++){canvas.width=Math.max(1,Math.round(image.width*scale));canvas.height=Math.max(1,Math.round(image.height*scale));let ctx=canvas.getContext('2d');ctx.fillStyle='#fff';ctx.fillRect(0,0,canvas.width,canvas.height);ctx.drawImage(image,0,0,canvas.width,canvas.height);for(let quality of [0.82,0.7,0.55,0.4]){let value=canvas.toDataURL('image/jpeg',quality);if(value.length<=120000)return value}scale*=0.75}throw Error('사진을 변환하지 못했어요. 다른 사진을 선택해 주세요.');}finally{release()}
}
async function choosePhoto(file){let dlg=$('#photo-mode-dialog');let mode=await new Promise(resolve=>{const finish=v=>{dlg.removeEventListener('cancel',cancel);dlg.close();resolve(v)},cancel=e=>{e?.preventDefault();finish(null)};$('#photo-mode-cancel').onclick=cancel;$('#photo-mode-original').onclick=()=>finish('original');$('#photo-mode-crop').onclick=()=>finish('crop');dlg.addEventListener('cancel',cancel);dlg.showModal()});return mode==='crop'?openAvatarCropper(file):mode==='original'?convertFullPhoto(file):null}
async function openAvatarCropper(file){
 const {image,release}=await decodeAvatarImage(file);
 const dlg=$('#avatar-crop-dialog'),stage=$('#avatar-crop-stage'),canvas=$('#avatar-crop-canvas'),zoomInput=$('#avatar-crop-zoom');
 const ctx=canvas.getContext('2d'),SIZE=520,CIRCLE=432,MARGIN=(SIZE-CIRCLE)/2;
 const imgW=image.width,imgH=image.height,baseScale=CIRCLE/Math.min(imgW,imgH);
 let zoom=1,ox=0,oy=0,pointers=new Map(),lastPinchDist=0;
 function clamp(){
  let sc=baseScale*zoom,dw=imgW*sc,dh=imgH*sc;
  let maxX=Math.max(0,(dw-CIRCLE)/2),maxY=Math.max(0,(dh-CIRCLE)/2);
  ox=Math.max(-maxX,Math.min(maxX,ox));oy=Math.max(-maxY,Math.min(maxY,oy));
 }
 function draw(){
  clamp();
  let sc=baseScale*zoom,dw=imgW*sc,dh=imgH*sc,dx=SIZE/2-dw/2+ox,dy=SIZE/2-dh/2+oy;
  ctx.fillStyle='#1b1a28';ctx.fillRect(0,0,SIZE,SIZE);
  ctx.drawImage(image,dx,dy,dw,dh);
 }
 function setZoom(next){
  zoom=Math.max(1,Math.min(3.5,next));
  zoomInput.value=String(zoom);
  draw();
 }
 function exportJpeg(){
  clamp();
  let sc=baseScale*zoom,dw=imgW*sc,dh=imgH*sc,dx=SIZE/2-dw/2+ox,dy=SIZE/2-dh/2+oy;
  let sx=(MARGIN-dx)/sc,sy=(MARGIN-dy)/sc,sw=CIRCLE/sc,sh=CIRCLE/sc;
  let out=document.createElement('canvas');out.width=256;out.height=256;
  let octx=out.getContext('2d');octx.fillStyle='#ffffff';octx.fillRect(0,0,256,256);
  octx.drawImage(image,sx,sy,sw,sh,0,0,256,256);
  let data=out.toDataURL('image/jpeg',0.84);
  if(data.length>110000)data=out.toDataURL('image/jpeg',0.65);
  if(!data.startsWith('data:image/jpeg;base64,')||data.length>120000)throw Error('사진을 작게 변환하지 못했어요. 다른 사진을 선택해 주세요.');
  return data;
 }
 zoomInput.value='1';draw();
 return await new Promise((resolve,reject)=>{
  const onDown=e=>{stage.setPointerCapture(e.pointerId);pointers.set(e.pointerId,{x:e.clientX,y:e.clientY});if(pointers.size===2){let [a,b]=[...pointers.values()];lastPinchDist=Math.hypot(a.x-b.x,a.y-b.y)}};
  const onMove=e=>{
   if(!pointers.has(e.pointerId))return;
   let prev=pointers.get(e.pointerId),cur={x:e.clientX,y:e.clientY};
   pointers.set(e.pointerId,cur);
   if(pointers.size===1){
    let ratio=SIZE/(stage.clientWidth||260);
    ox+=(cur.x-prev.x)*ratio;oy+=(cur.y-prev.y)*ratio;draw();
   }else if(pointers.size===2){
    let [a,b]=[...pointers.values()],dist=Math.hypot(a.x-b.x,a.y-b.y);
    if(lastPinchDist>0&&dist>0)setZoom(zoom*(dist/lastPinchDist));
    lastPinchDist=dist;
   }
  };
  const onUp=e=>{pointers.delete(e.pointerId);if(pointers.size<2)lastPinchDist=0};
  const onWheel=e=>{e.preventDefault();setZoom(zoom-e.deltaY*0.002)};
  const onZoomInput=()=>setZoom(Number(zoomInput.value)||1);
  const cleanup=()=>{
   stage.removeEventListener('pointerdown',onDown);stage.removeEventListener('pointermove',onMove);
   stage.removeEventListener('pointerup',onUp);stage.removeEventListener('pointercancel',onUp);
   stage.removeEventListener('wheel',onWheel);zoomInput.removeEventListener('input',onZoomInput);
   dlg.removeEventListener('cancel',onCancel);release();
  };
  const onCancel=e=>{e?.preventDefault();cleanup();if(dlg.open)dlg.close();resolve(null)};
  const onApply=()=>{try{let data=exportJpeg();cleanup();if(dlg.open)dlg.close();resolve(data)}catch(err){cleanup();if(dlg.open)dlg.close();reject(err)}};
  $('#avatar-crop-reset').onclick=()=>{zoom=1;ox=0;oy=0;zoomInput.value='1';draw()};
  $('#avatar-crop-cancel').onclick=onCancel;
  $('#avatar-crop-close').onclick=onCancel;
  $('#avatar-crop-apply').onclick=onApply;
  stage.addEventListener('pointerdown',onDown);stage.addEventListener('pointermove',onMove);
  stage.addEventListener('pointerup',onUp);stage.addEventListener('pointercancel',onUp);
  stage.addEventListener('wheel',onWheel,{passive:false});zoomInput.addEventListener('input',onZoomInput);
  dlg.addEventListener('cancel',onCancel);
  dlg.showModal();
 });
}
function defaultAvatarNode(){
 const ns='http://www.w3.org/2000/svg',svg=document.createElementNS(ns,'svg');
 svg.setAttribute('class','default-avatar-svg');svg.setAttribute('viewBox','0 0 48 48');svg.setAttribute('fill','none');svg.setAttribute('aria-hidden','true');
 for(const [tag,attrs] of [['circle',{cx:'13',cy:'11',r:'14',fill:'currentColor',opacity:'0.2'}],['circle',{cx:'24',cy:'18.5',r:'7.4',fill:'currentColor',opacity:'0.94'}],['path',{d:'M8.5 48C9.6 35 16 29.5 24 29.5C32 29.5 38.4 35 39.5 48H8.5Z',fill:'currentColor',opacity:'0.88'}],['path',{d:'M35.8 8.6C36.1 10.9 37 11.9 39.4 12.2C37 12.5 36.1 13.5 35.8 15.8C35.5 13.5 34.6 12.5 32.2 12.2C34.6 11.9 35.5 10.9 35.8 8.6Z',fill:'currentColor',opacity:'0.92'}]]){let n=document.createElementNS(ns,tag);for(const [k,v] of Object.entries(attrs))n.setAttribute(k,v);svg.append(n)}
 return svg;
}
function firstInitial(name){let clean=(name||'').trim();return clean?Array.from(clean)[0]:''}
function avatarElement(url,name,extra='tiny-avatar',useInitial=false,toneIndex=0){
 let el=document.createElement('span');el.className=extra;let initial=useInitial?firstInitial(name):'';
 if(url){let image=document.createElement('img');image.src=url;image.alt=(name||'캐릭터')+' 사진';el.append(image);el.dataset.avatarKey='img:'+url}
 else if(initial){let t=toneIndex%5;el.dataset.tone=String(t);el.dataset.avatarKey='init:'+t+':'+initial;let txt=document.createElement('span');txt.className='avatar-initial';txt.textContent=initial;el.append(txt)}
 else{el.dataset.avatarKey='default';el.append(defaultAvatarNode())}
 return el;
}
function getActiveCharacters(){let list=currentCharacters.filter(c=>c.active!==false);return list.length?list:currentCharacters.slice(0,1)}
function activeSpeakerKey(){return getActiveCharacters().map(c=>(c.name||'').trim()).filter(Boolean).join(', ')}
function speakerAvatarElement(chars,extra='tiny-avatar'){
 let list=(chars||[]).filter(Boolean),multi=currentCharacters.length>=2;
 if(list.length<=1){
  let c=list[0]||{},idx=Math.max(0,currentCharacters.indexOf(c));
  return avatarElement(c.avatar||'',c.name,extra,multi,idx);
 }
 let shown=list.slice(0,2);
 let el=document.createElement('span');el.className=extra+' avatar-group';
 let keys=[];
 for(const c of shown){
  let idx=Math.max(0,currentCharacters.indexOf(c));
  let item=avatarElement(c.avatar||'',c.name,'avatar-group-item',true,idx);
  keys.push(item.dataset.avatarKey||'');
  el.append(item);
 }
 el.dataset.avatarKey='grp:'+keys.join('|');
 return el;
}
function setHeaderAvatar(url,name,useInitial=false,toneIndex=0){
 let old=$('#header-avatar');old.replaceChildren();old.classList.remove('avatar-group');delete old.dataset.tone;let initial=useInitial?firstInitial(name):'';
 if(url){let image=document.createElement('img');image.src=url;image.alt=(name||'캐릭터')+' 사진';old.append(image)}
 else if(initial){old.dataset.tone=String(toneIndex%5);let txt=document.createElement('span');txt.className='avatar-initial';txt.textContent=initial;old.append(txt)}
 else old.append(defaultAvatarNode());
}
function syncHeaderAvatar(){
 if(!currentCharacters.length){setHeaderAvatar('','',false,0);return}
 let active=getActiveCharacters();
 if(active.length>=2){
  let old=$('#header-avatar');old.replaceChildren();delete old.dataset.tone;old.classList.add('avatar-group');
  for(const c of active.slice(0,2)){
   let idx=Math.max(0,currentCharacters.indexOf(c));
   old.append(avatarElement(c.avatar||'',c.name,'avatar-group-item',true,idx));
  }
  return;
 }
 let multi=currentCharacters.length>=2;
 let lead=active[0]||currentCharacters[0];
 let idx=Math.max(0,currentCharacters.indexOf(lead));
 setHeaderAvatar(lead?.avatar||'',lead?.name||'',multi,idx);
}
function chooseSpeakingCharacters(text,speaker=''){
 if(speaker&&speaker.includes(',')){
  let names=speaker.split(',').map(s=>s.trim()).filter(Boolean);
  let matched=names.map(n=>currentCharacters.find(c=>c.name&&c.name.trim()===n)).filter(Boolean);
  if(matched.length>=2)return matched;
 }
 return [chooseSpeakingCharacter(text,speaker)];
}
function chooseSpeakingCharacter(text,speaker=''){
 if(speaker){let exact=currentCharacters.find(c=>c.name&&c.name.trim()===speaker.trim());if(exact)return exact}
 let aliases=currentCharacters.map(c=>{let full=(c.name||'').trim(),short=full.length>=3&&/^[가-힣]+$/.test(full)?full.slice(1):'';return {c,full,short}});
 let shortCounts={};for(const a of aliases)if(a.short)shortCounts[a.short]=(shortCounts[a.short]||0)+1;
 let namesFor=a=>[a.full,...(a.short&&shortCounts[a.short]===1?[a.short]:[])].filter(Boolean);
 let clean=(text||'').trimStart().replace(/^[(\[*"'“‘\s]+/,'');
 for(const a of aliases){
  for(const n of namesFor(a)){
   if([n+':',n+'：',n+']',n+'은',n+'는',n+'이',n+'가',n+'의',n+'도',n+'만',n+' '].some(p=>clean.startsWith(p)))return a.c;
  }
 }
 let narr=[...(text||'').matchAll(/\(([^)]+)\)/g)].map(m=>m[1]).join(' ');
 if(narr){
  let best=null,bestPos=Infinity;
  for(const a of aliases){
   for(const n of namesFor(a)){
    let m=narr.match(new RegExp(n.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')+'(?:은|는|이|가|의|도|만|\\s)'));
    if(m&&m.index<bestPos){bestPos=m.index;best=a.c}
   }
  }
  if(best)return best;
 }
 return currentCharacters.find(c=>c.active!==false)||currentCharacters[0]||{};
}
function refreshMessageAvatar(row,text){
 if(!row||row.classList.contains('is-segmented'))return;
 let avatar=row.querySelector(':scope > .tiny-avatar');if(!avatar)return;
 if((row.dataset.speaker||'').includes(',')&&(text||'').trim()){
  let segs=moaSplitSpeakerSegments(text,currentCharacters);
  if(segs.length===1&&segs[0].speaker){
   let next=speakerAvatarElement([segs[0].speaker],'tiny-avatar');
   if(avatar.dataset.avatarKey!==next.dataset.avatarKey)avatar.replaceWith(next);
   return;
  }
 }
 let chars=chooseSpeakingCharacters(text,row.dataset.speaker||''),next=speakerAvatarElement(chars,'tiny-avatar');
 if(avatar.dataset.avatarKey===next.dataset.avatarKey)return;
 avatar.replaceWith(next);
}
let castSaving=false;
function removeTurnPrompt(){$('#messages')?.querySelector('.turn-prompt-row')?.remove()}
function renderTurnPrompt(){
 removeTurnPrompt();
 if(!current||currentIsDraft||!currentHasMessages||busy)return;
 let rows=[...$('#messages').querySelectorAll('.bubble-row')],last=rows.at(-1);
 if(!last)return;
 let isPendingUser=last.dataset.role==='user';
 if(!isPendingUser&&currentCharacters.length<2)return;
 let active=getActiveCharacters();if(!active.length)return;
 let lastSpeaker=(last.dataset.role==='assistant'?(last.dataset.speaker||''):'').trim();
 let activeKey=active.map(c=>(c.name||'').trim()).filter(Boolean).join(', ');
 if(!isPendingUser&&lastSpeaker&&activeKey&&lastSpeaker===activeKey)return;
 let labels=active.map(c=>(c.name||'').trim()||('캐릭터 '+(Math.max(0,currentCharacters.indexOf(c))+1)));
 let row=document.createElement('div');row.className='turn-prompt-row';
 row.append(speakerAvatarElement(active,'tiny-avatar'));
 let btn=document.createElement('button');btn.type='button';btn.className='turn-continue-btn';
 btn.textContent=labels.join(' · ')+(isPendingUser?' · 답변 받기':' · 대화 이어서 하기');
 btn.onclick=()=>interjectReply();
 row.append(btn);
 $('#messages').append(row);
 maybeAutoScroll();
}
function activateCharacterByName(speakerName){
 let names=(speakerName||'').split(',').map(s=>s.trim()).filter(Boolean);if(!names.length||currentCharacters.length<2)return;
 let matched=new Set(currentCharacters.map((c,i)=>names.includes((c.name||'').trim())?i:-1).filter(i=>i>=0));
 if(!matched.size)return;
 let already=currentCharacters.every((c,i)=>(c.active!==false)===matched.has(i));
 if(already)return;
 currentCharacters.forEach((c,i)=>{c.active=matched.has(i)});
 [...$('#character-list').children].forEach((card,i)=>{let r=card.querySelector('.character-active');if(r)r.checked=matched.has(i)});
 syncCharacterMeta();syncHeaderAvatar();syncHeaderSub();renderSceneCast();
}
function maybeShowCastTip(){
 if(!current||currentIsDraft||currentCharacters.length<2)return;
 let key='dear_cast_tip_v1:'+(me?.email||me?.name||'default');
 try{if(localStorage.getItem(key))return;localStorage.setItem(key,'1')}catch{return}
 let dlg=$('#cast-tip-dialog');
 if(dlg&&!dlg.open)dlg.showModal();
}
function syncHeaderSub(){
 if(!current){$('#header-sub').textContent='최애와의 이야기를 시작해 보세요';return}
 if(currentIsDraft){$('#header-sub').textContent='설정 작성 중';return}
 if(currentParentChatId){$('#header-sub').textContent='단체방 기억 연동 · 1:1 비밀 대화';return}
 if(currentCharacters.length>=2){
  let names=getActiveCharacters().map(c=>(c.name||'').trim()).filter(Boolean);
  $('#header-sub').textContent=names.length?names.join(' · ')+' · 대화 중':'이야기 진행 중';
  return;
 }
 $('#header-sub').textContent='이야기 진행 중';
}
function renderSceneCast(){
 let wrap=$('#scene-cast');if(!wrap)return;
 wrap.replaceChildren();
 if(!current||currentIsDraft||currentCharacters.length<2){wrap.classList.add('hidden');return}
 wrap.classList.remove('hidden');
 currentCharacters.forEach((c,idx)=>{
  let isOn=c.active!==false,label=(c.name||'').trim()||('캐릭터 '+(idx+1));
  let btn=document.createElement('button');btn.type='button';btn.className='cast-chip';
  btn.setAttribute('aria-pressed',String(isOn));
  btn.setAttribute('aria-label',label+(isOn?' · 대화 참여 중 (눌러서 제외)':' · 대기 중 (눌러서 참여)'));
  btn.title=label+(isOn?' · 참여 중 (눌러서 끄기)':' · 대기 중 (눌러서 켜기)');
  btn.dataset.name=label;
  let av=avatarElement(c.avatar||'',label,'cast-chip-avatar',true,idx);
  let dot=document.createElement('span');dot.className='cast-chip-dot';dot.setAttribute('aria-hidden','true');
  btn.append(av,dot);
  btn.onclick=()=>toggleSceneCharacter(idx);
  wrap.append(btn);
 });
}
async function toggleSceneCharacter(idx){
 if(busy){$('#status').textContent='응답이 끝난 뒤 참여 캐릭터를 바꿀 수 있어요.';return}
 if(castSaving||!current||currentIsDraft)return;
 let c=currentCharacters[idx];if(!c)return;
 let prevStates=currentCharacters.map(x=>x.active!==false);
 let nextOn=!prevStates[idx];
 if(!nextOn&&prevStates.filter(Boolean).length<=1){$('#status').textContent='최소 1명은 대화에 참여해야 해요.';return}
 castSaving=true;
 c.active=nextOn;
 [...$('#character-list').children].forEach((card,i)=>{let r=card.querySelector('.character-active');if(r)r.checked=currentCharacters[i].active!==false});
 syncCharacterMeta();syncHeaderAvatar();syncHeaderSub();renderSceneCast();renderTurnPrompt();
 let cname=(c.name||'').trim()||('캐릭터 '+(idx+1));
 $('#status').textContent=cname+(nextOn?' · 대화에 참여시켰어요.':' · 대화에서 잠시 뺐어요.');
 try{
  await api('/api/chats/'+current+'/cast',{method:'PATCH',body:{active:currentCharacters.map(x=>x.active!==false)}});
 }catch(e){
  currentCharacters.forEach((x,i)=>{x.active=prevStates[i]});
  [...$('#character-list').children].forEach((card,i)=>{let r=card.querySelector('.character-active');if(r)r.checked=prevStates[i]});
  syncCharacterMeta();syncHeaderAvatar();syncHeaderSub();renderSceneCast();renderTurnPrompt();error(e);
 }finally{castSaving=false}
}

function makeCharacter(c={name:'',persona:'',gender:'',relationship:''},opts={}){
 let card=document.createElement('section');card.className='character-card';
 if(opts.collapsed)card.classList.add('is-collapsed');
 let top=document.createElement('div');top.className='character-top';
 let headBtn=document.createElement('button');headBtn.type='button';headBtn.className='character-head-btn';
 let title=document.createElement('span');title.className='character-head-title';title.textContent='캐릭터';
 let activeBadge=document.createElement('span');activeBadge.className='character-active-badge hidden';activeBadge.textContent='대화 중';
 let chevron=document.createElement('span');chevron.className='character-chevron';chevron.setAttribute('aria-hidden','true');chevron.textContent='▾';
 headBtn.append(title,activeBadge,chevron);
 headBtn.onclick=()=>{if($('#character-list').children.length>1){card.classList.toggle('is-collapsed');headBtn.setAttribute('aria-expanded',String(!card.classList.contains('is-collapsed')))}};
 let remove=document.createElement('button');remove.type='button';remove.className='remove-character';remove.textContent='삭제';
 let saveCharacter=document.createElement('button');saveCharacter.type='button';saveCharacter.className='template-button character-save';saveCharacter.textContent='보관';saveCharacter.onclick=()=>openAssetSave('character',characterFromCard(card));
 let removeConfirm=document.createElement('div');removeConfirm.className='inline-confirm hidden';let removeText=document.createElement('span');removeText.textContent='캐릭터를 삭제할까요?';let removeCancel=document.createElement('button');removeCancel.type='button';removeCancel.textContent='취소';let removeYes=document.createElement('button');removeYes.type='button';removeYes.textContent='삭제';let removeSave=document.createElement('button');removeSave.type='button';removeSave.textContent='보관 후 삭제';removeConfirm.append(removeText,removeCancel,removeYes,removeSave);
 remove.onclick=()=>{if($('#character-list').children.length>1)removeConfirm.classList.remove('hidden');else $('#settings-status').textContent='최소 1명의 캐릭터가 필요해요.'};
 removeCancel.onclick=()=>removeConfirm.classList.add('hidden');
 const commitCharacterRemoval=async()=>{
  card.remove();syncCharacterMeta();
  if(currentIsDraft||!current){$('#settings-status').textContent='캐릭터를 뺐어요. 설정 저장을 누르면 반영돼요.';return}
  try{
   let payload=collectSettings(),characters=payload.characters;
   await api('/api/chats/'+current,{method:'PUT',body:payload});
   currentCharacters=characters;
   syncHeaderAvatar();renderSceneCast();renderTurnPrompt();
   $('#header-name').textContent=characters.map(x=>x.name.trim()).join(' · ');
   syncHeaderSub();syncConditionalFields();
   await refresh();
   $('#settings-status').textContent='캐릭터를 삭제했어요.';
  }catch(e){$('#settings-status').textContent='아래 설정 저장을 눌러야 삭제가 반영돼요. ('+e.message+')'}
 };
 removeYes.onclick=commitCharacterRemoval;
 removeSave.onclick=()=>openAssetSave('character',characterFromCard(card),commitCharacterRemoval);
 let topActions=document.createElement('div');topActions.className='character-top-actions';topActions.append(saveCharacter,remove);
 top.append(headBtn,topActions);
 let bodyWrap=document.createElement('div');bodyWrap.className='character-body';
 let imageField=document.createElement('div');imageField.className='avatar-field';card.avatar=c.avatar||'';let photo=avatarElement(card.avatar,c.name,'avatar-preview');let photoControls=document.createElement('div');photoControls.className='avatar-controls';let photoLabel=document.createElement('div');photoLabel.className='avatar-label';photoLabel.textContent='프로필 이미지';let file=document.createElement('input');file.type='file';file.accept='image/*';file.hidden=true;let choose=document.createElement('button');choose.type='button';choose.className='outline avatar-choose';choose.textContent='이미지 선택';choose.onclick=()=>file.click();let clear=document.createElement('button');clear.type='button';clear.className='avatar-remove';clear.textContent='삭제';clear.disabled=!card.avatar;let photoConfirm=document.createElement('div');photoConfirm.className='inline-confirm hidden';let question=document.createElement('span');question.textContent='이미지를 삭제할까요?';let cancel=document.createElement('button');cancel.type='button';cancel.textContent='취소';let yes=document.createElement('button');yes.type='button';yes.textContent='삭제';photoConfirm.append(question,cancel,yes);function refreshPhoto(){let next=avatarElement(card.avatar,name.value,'avatar-preview');photo.replaceWith(next);photo=next;clear.disabled=!card.avatar}clear.onclick=()=>photoConfirm.classList.remove('hidden');cancel.onclick=()=>photoConfirm.classList.add('hidden');yes.onclick=()=>{card.avatar='';file.value='';refreshPhoto();photoConfirm.classList.add('hidden')};file.onchange=async()=>{let selected=file.files?.[0];if(!selected)return;card.imageProcessing=true;choose.disabled=true;$('#settings-status').textContent='사진 위치를 조정해 주세요.';try{let cropped=await choosePhoto(selected);if(cropped){card.avatar=cropped;refreshPhoto();photoConfirm.classList.add('hidden');$('#settings-status').textContent='이미지가 준비됐어요. 저장하면 바로 반영돼요.'}else{$('#settings-status').textContent=''}file.value=''}catch(e){$('#settings-status').textContent=e.message;file.value=''}finally{card.imageProcessing=false;choose.disabled=false}};photoControls.append(photoLabel,choose,clear,file,photoConfirm);imageField.append(photo,photoControls);
 let nameLabel=document.createElement('label');nameLabel.textContent='이름';let name=document.createElement('input');name.className='character-name';name.maxLength=50;name.placeholder='캐릭터의 이름을 입력해 주세요';name.value=c.name||'';name.addEventListener('input',()=>syncCharacterMeta());nameLabel.append(name);
 let genderLabel=document.createElement('div');genderLabel.className='gender-field';let genderTitle=document.createElement('span');genderTitle.textContent='성별';genderLabel.append(genderTitle);let gender=document.createElement('div');gender.className='gender-options';gender.setAttribute('role','radiogroup');gender.setAttribute('aria-label','캐릭터 성별');for(const [value,label] of [['','미설정'],['여성','여성'],['남성','남성']]){let button=document.createElement('button');button.type='button';button.dataset.value=value;button.textContent=label;button.setAttribute('role','radio');button.setAttribute('aria-checked',String(value===(['여성','남성'].includes(c.gender)?c.gender:'')));button.onclick=()=>{for(let item of gender.children)item.setAttribute('aria-checked',String(item===button))};gender.append(button)}genderLabel.append(gender);
 let ageLabel=document.createElement('label');ageLabel.textContent='나이 ';let ageOpt=document.createElement('span');ageOpt.textContent='선택';let age=document.createElement('input');age.className='character-age';age.maxLength=30;age.placeholder='예: 22세, 고등학생';age.value=c.age||'';age.addEventListener('input',updateSettingsLength);ageLabel.append(ageOpt,age);
 let activeLabel=document.createElement('label');activeLabel.className='world-toggle character-active-label';let active=document.createElement('input');active.type='checkbox';active.className='character-active';active.checked=opts.forceActive??(c.active!==false);active.onchange=()=>{let cards=[...$('#character-list').children];if(!active.checked&&cards.every(x=>!x.querySelector('.character-active').checked)){active.checked=true;$('#settings-status').textContent='최소 1명은 대화에 참여해야 해요.';return}syncCharacterMeta()};activeLabel.append(active,document.createTextNode('이 대화에 참여'));
 let relLabel=document.createElement('label');relLabel.textContent='나와의 관계 ';let relOpt=document.createElement('span');relOpt.textContent='선택';let rel=document.createElement('textarea');rel.className='character-relationship';rel.rows=2;rel.maxLength=2000;rel.placeholder='이 캐릭터와 내가 어떤 사이인지 적어주세요';rel.value=c.relationship||'';rel.addEventListener('input',updateSettingsLength);relLabel.append(relOpt,rel);
 let descLabel=document.createElement('label');descLabel.textContent='캐릭터 설정';let desc=document.createElement('textarea');desc.className='character-persona';desc.rows=6;desc.maxLength=4000;desc.placeholder='외형, 성격, 말투, 특징 등을 자유롭게 적어주세요';desc.value=c.persona||'';descLabel.append(desc);
 let template=document.createElement('button');template.type='button';template.className='template-button';template.textContent='템플릿 채우기';
 let removeTemplate=document.createElement('button');removeTemplate.type='button';removeTemplate.className='template-remove';removeTemplate.textContent='템플릿 지우기';
 let previous=desc.value;let existing=desc.value.indexOf(characterTemplate);
 card.templateRange=c.templateRange&&Number.isInteger(c.templateRange.start)&&Number.isInteger(c.templateRange.end)&&c.templateRange.start>=0&&c.templateRange.end<=desc.value.length&&c.templateRange.start<c.templateRange.end?{...c.templateRange}:existing>=0?{start:existing,end:existing+characterTemplate.length}:null;
 function updateButtons(){template.disabled=!!card.templateRange;removeTemplate.disabled=!card.templateRange}
 desc.addEventListener('input',()=>{
  if(card.templateRange){let before=previous,after=desc.value,prefix=0,suffix=0;while(prefix<before.length&&prefix<after.length&&before[prefix]===after[prefix])prefix++;while(suffix<before.length-prefix&&suffix<after.length-prefix&&before[before.length-1-suffix]===after[after.length-1-suffix])suffix++;
   let oldEnd=before.length-suffix,newEnd=after.length-suffix,delta=newEnd-oldEnd,r=card.templateRange;
   if(oldEnd<=r.start&&prefix<r.start){r.start+=delta;r.end+=delta}else if(prefix>r.end){}else{if(prefix<r.start)r.start=prefix;r.end=Math.max(r.start,r.end+delta)}
   if(r.start>=r.end)card.templateRange=null;
  }previous=desc.value;updateButtons();updateSettingsLength();
 });
 template.onclick=()=>{let addition=(desc.value.trim()?'\n\n':'')+characterTemplate;if(desc.value.length+addition.length>desc.maxLength){$('#settings-status').textContent='글자 수가 부족해 템플릿을 넣을 수 없어요.';return}let start=desc.value.length;desc.value+=addition;card.templateRange={start,end:desc.value.length};previous=desc.value;updateButtons();updateSettingsLength();desc.focus()};
 removeTemplate.onclick=()=>{let r=card.templateRange;if(!r)return;desc.value=desc.value.slice(0,r.start)+desc.value.slice(r.end);card.templateRange=null;previous=desc.value;updateButtons();updateSettingsLength();desc.focus()};updateButtons();
 let templateActions=document.createElement('div');templateActions.className='template-actions';templateActions.append(template,removeTemplate);
 bodyWrap.append(imageField,nameLabel,genderLabel,ageLabel,activeLabel,relLabel,descLabel,templateActions);
 card.append(top,removeConfirm,bodyWrap);$('#character-list').append(card);syncCharacterMeta();
}
function syncCharacterMeta(){
 let cards=[...$('#character-list').children],multi=cards.length>=2;
 if(cards.length&&cards.every(c=>!c.querySelector('.character-active').checked))cards[0].querySelector('.character-active').checked=true;
 cards.forEach((c,i)=>{
  let r=c.querySelector('.character-active');
  if(!multi)r.checked=true;
  let cname=c.querySelector('.character-name').value.trim();
  c.querySelector('.character-head-title').textContent=cname?`캐릭터 ${i+1} · ${cname}`:`캐릭터 ${i+1}`;
  c.querySelector('.character-active-label').classList.toggle('hidden',!multi);
  c.querySelector('.character-active-badge').classList.toggle('hidden',!multi||!r.checked);
  c.querySelector('.character-chevron').classList.toggle('hidden',!multi);
  if(!multi)c.classList.remove('is-collapsed');
  c.querySelector('.character-head-btn').setAttribute('aria-expanded',String(!c.classList.contains('is-collapsed')));
 });
 $('#add-character').disabled=cards.length>=5;
 let count=$('#tab-cast-count');if(count){count.textContent=String(cards.length);count.classList.toggle('hidden',!multi)}
 $('#group-relationship-wrap')?.classList.toggle('hidden',!multi);
 updateSettingsLength();
}
function characterFromCard(c){return {name:c.querySelector('.character-name').value,gender:c.querySelector('.gender-options [aria-checked="true"]').dataset.value,age:c.querySelector('.character-age')?.value||'',persona:c.querySelector('.character-persona').value,relationship:c.querySelector('.character-relationship').value,templateRange:c.templateRange,avatar:c.avatar||'',active:c.querySelector('.character-active').checked}}
function getCharacters(){return [...$('#character-list').children].map(characterFromCard)}
async function api(url,options={}){let r=await fetch(url,{...options,headers:{'Content-Type':'application/json',...options.headers},body:options.body?JSON.stringify(options.body):undefined});let value=await r.json();if(!r.ok)throw Error(value.error||'요청에 실패했어요');return value}
function appendStoryParts(container,parts){for(const part of parts){let el=document.createElement('div');el.className=part.kind==='thought'?'story-thought':part.kind==='narration'?'story-narration':'story-dialogue';el.textContent=part.kind==='thought'?'‘'+part.text+'’':part.text;if(part.kind==='thought')el.setAttribute('aria-label','속마음: '+part.text);container.append(el)}}
function setStoryText(bubble,text){
 bubble.storyText=String(text??'');bubble.replaceChildren();
 let row=bubble.parentElement;
 let isGroupTurn=row&&(row.dataset.speaker||'').includes(',')&&currentCharacters.length>=2;
 if(isGroupTurn&&bubble.storyText.trim()){
  let segs=moaSplitSpeakerSegments(bubble.storyText,currentCharacters);
  if(segs.length>=2){
   row.classList.add('is-segmented');
   let fallbackChars=chooseSpeakingCharacters(bubble.storyText,row.dataset.speaker||'');
   for(const seg of segs){
    let turn=document.createElement('div');turn.className='story-turn';
    turn.append(speakerAvatarElement(seg.speaker?[seg.speaker]:fallbackChars,'tiny-avatar'));
    let body=document.createElement('div');body.className='story-turn-body';
    appendStoryParts(body,seg.parts);turn.append(body);bubble.append(turn);
   }
   return;
  }
  row.classList.remove('is-segmented');
  if(segs.length===1){
   if(segs[0].speaker){
    let av=row.querySelector(':scope > .tiny-avatar'),next=speakerAvatarElement([segs[0].speaker],'tiny-avatar');
    if(av&&av.dataset.avatarKey!==next.dataset.avatarKey)av.replaceWith(next);
   }
   appendStoryParts(bubble,segs[0].parts);return;
  }
 }
 if(row)row.classList.remove('is-segmented');
 let singleSegs=currentCharacters.length>=1&&bubble.storyText.trim()?moaSplitSpeakerSegments(bubble.storyText,currentCharacters):null;
 appendStoryParts(bubble,singleSegs&&singleSegs.length?singleSegs.flatMap(s=>s.parts):moaParseStory(bubble.storyText));
}
function setUserText(bubble,text){bubble.storyText=String(text??'');bubble.replaceChildren();for(const part of moaParseUserMessage(bubble.storyText)){let el=document.createElement('div');el.className=part.kind==='action'?'user-action':'user-dialogue';el.textContent=part.text;bubble.append(el)}}
function getPendingLoadingChars(row){
 let sp=(row?.dataset?.speaker||'').trim();
 if(sp){
  let names=sp.split(',').map(s=>s.trim()).filter(Boolean);
  let matched=names.map(n=>currentCharacters.find(c=>c.name&&c.name.trim()===n)).filter(Boolean);
  if(matched.length)return matched;
 }
 return getActiveCharacters();
}
function buildTypingBubble(note=''){
 let el=document.createElement('div');el.className='typing-bubble';
 if(note){
  let wave=document.createElement('span');wave.className='typing-wave';wave.setAttribute('aria-label',note);
  for(const ch of [...note]){
   let s=document.createElement('span');s.setAttribute('aria-hidden','true');
   s.textContent=ch===' '?'\u00A0':ch;
   wave.append(s);
  }
  el.append(wave);
 }else{
  let dots=document.createElement('span');dots.className='typing-dots';dots.setAttribute('aria-hidden','true');
  dots.append(document.createElement('i'),document.createElement('i'),document.createElement('i'));
  el.append(dots);
 }
 return el;
}
function setBubbleLoading(bubble,note='',asContinue=false){
 if(!bubble)return;
 let row=bubble.parentElement;
 let existingTurn=bubble.querySelector(':scope > .typing-turn');
 let existingBubble=existingTurn?existingTurn.querySelector('.typing-bubble'):bubble.querySelector(':scope > .typing-bubble');
 let nextBubble=buildTypingBubble(note);
 if(existingBubble){existingBubble.replaceWith(nextBubble);maybeAutoScroll();return}
 if(asContinue&&row){
  if(!row.classList.contains('is-segmented')&&bubble.children.length){
   let firstTurn=document.createElement('div');firstTurn.className='story-turn';
   let outerAv=row.querySelector(':scope > .tiny-avatar');
   firstTurn.append(outerAv?outerAv.cloneNode(true):speakerAvatarElement(getPendingLoadingChars(row),'tiny-avatar'));
   let firstBody=document.createElement('div');firstBody.className='story-turn-body';
   firstBody.append(...bubble.childNodes);
   firstTurn.append(firstBody);
   bubble.append(firstTurn);
   row.classList.add('is-segmented');
  }
  let turn=document.createElement('div');turn.className='story-turn typing-turn';
  turn.append(speakerAvatarElement(getPendingLoadingChars(row),'tiny-avatar'));
  let body=document.createElement('div');body.className='story-turn-body';
  body.append(nextBubble);
  turn.append(body);
  bubble.append(turn);
 }else{
  bubble.append(nextBubble);
 }
 maybeAutoScroll();
}
function getStoryText(bubble){return bubble.storyText??bubble.textContent}
function syncActionHint(){
 if(!current||currentIsDraft)return;
 let box=$('#messages');if(!box||box.querySelector('.chat-action-hint'))return;
 let first=box.querySelector('.bubble-row[data-role="assistant"]');
 if(!first)return;
 let hint=document.createElement('p');hint.className='chat-action-hint';hint.textContent='*행동* 으로 감싸면 대사 외에 행동이나 상황도 설명할 수 있어요';
 first.after(hint);
}
function renderUserEditAction(row){
 if(!row||row.dataset.role!=='user'||!row.dataset.messageId)return;
 row.querySelector('.user-msg-actions')?.remove();
 let bar=document.createElement('div');bar.className='user-msg-actions';
 let edit=document.createElement('button');edit.type='button';edit.textContent='✎ 수정';edit.disabled=busy;
 edit.onclick=()=>{if(busy)return;editingMessageId=Number(row.dataset.messageId);$('#edit-message-text').value=getStoryText(row.querySelector('.bubble'));$('#edit-message-error').textContent='';$('#edit-message-dialog').showModal();$('#edit-message-text').focus()};
 bar.append(edit);row.append(bar);
}
function openAiEdit(row){
 if(busy||!row||row.dataset.role!=='assistant'||!row.dataset.messageId)return;
 editingAiMessageId=Number(row.dataset.messageId);
 $('#edit-ai-text').value=getStoryText(row.querySelector('.bubble'));
 $('#edit-ai-error').textContent='';
 $('#edit-ai-dialog').showModal();
 $('#edit-ai-text').focus();
}
function renderAiEditAction(row){
 if(!row||row.dataset.role!=='assistant'||!row.dataset.messageId)return;
 row.querySelector('.ai-msg-actions')?.remove();
 if(Number(row.dataset.messageId)<=currentSummaryUntil)return;
 let bar=document.createElement('div');bar.className='ai-msg-actions';
 let edit=document.createElement('button');edit.type='button';edit.textContent='✎ 수정';edit.disabled=busy;
 edit.onclick=()=>openAiEdit(row);
 bar.append(edit);
 row.append(bar);
}
function message(role,text,id=null,speaker='',container=null){let row=document.createElement('div');row.className='bubble-row '+(role==='user'?'user-row':'');row.dataset.role=role;if(id!=null)row.dataset.messageId=String(id);if(role!=='user'){let chars=chooseSpeakingCharacters(text,speaker);row.dataset.speaker=speaker||chars.map(c=>c.name).filter(Boolean).join(', ')||'';row.append(speakerAvatarElement(chars,'tiny-avatar'))}let bubble=document.createElement('div');bubble.className='bubble '+(role==='user'?'user-story':'story-response');row.append(bubble);if(role==='user'){setUserText(bubble,text);renderUserEditAction(row)}else{setStoryText(bubble,text);renderAiEditAction(row)}let target=container||$('#messages');target.append(row);if(!container)maybeAutoScroll();return bubble}
function error(e){$('#status').textContent=e.message||String(e)}
function canSendChat(){return Boolean(current&&!currentIsDraft&&currentCharacters.length&&!currentCharacters.some(c=>!c.name.trim()||!c.persona.trim()))}
function syncComposerControls(){let ok=canSendChat();$('#send')?.classList.toggle('hidden',busy);$('#stop')?.classList.toggle('hidden',!busy);if($('#send'))$('#send').disabled=busy||!ok;if($('#stop')&&!busy)$('#stop').disabled=false}
function setBusy(active){busy=active;if(active&&$('#stop'))$('#stop').disabled=false;syncComposerControls()}
function detachStream(){if(streamAbort){let ac=streamAbort;streamAbort=null;ac.abort()}setBusy(false)}
async function openPrivateChatPicker(parentChat,existingSubs){
 if(busy){$('#status').textContent='응답이 끝난 뒤 추가할 수 있어요.';return}
 let list=$('#private-chat-list');list.replaceChildren();$('#private-chat-error').textContent='';
 let existingByName=new Map((existingSubs||[]).map(s=>[s.privateCharacter,s]));
 const renderChars=chars=>{
  list.replaceChildren();
  chars.filter(ch=>ch?.name?.trim()).forEach((ch,idx)=>{
   let cname=ch.name.trim();
   let btn=document.createElement('button');btn.type='button';btn.className='private-char-option';
   btn.append(avatarElement(ch.avatar||'',cname,'tiny-avatar',true,idx));
   let info=document.createElement('div');
   let title=document.createElement('strong');title.textContent=cname;
   let sub=document.createElement('small');
   let existed=existingByName.get(cname);
   sub.textContent=existed?'이미 만든 개인채팅방 열기':'단체방 기억을 이어받는 1:1 비밀 채팅 만들기';
   info.append(title,sub);btn.append(info);
   btn.onclick=async()=>{
    if(existed){$('#private-chat-dialog').close();await openChat(existed.id,false,{skipRefresh:true});return}
    btn.disabled=true;$('#private-chat-error').textContent='';
    try{
     let res=await api('/api/chats/'+parentChat.id+'/private',{method:'POST',body:{characterName:cname}});
     $('#private-chat-dialog').close();
     await refresh();
     await openChat(res.id,false,{skipRefresh:true});
    }catch(e){$('#private-chat-error').textContent=e.message}finally{btn.disabled=false}
   };
   list.append(btn);
  });
 };
 if(current===parentChat.id&&currentCharacters.length>=2){
  renderChars(currentCharacters);
  $('#private-chat-dialog').showModal();
  return;
 }
 let loading=document.createElement('p');loading.className='muted';loading.textContent='캐릭터 목록을 불러오는 중이에요...';
 list.append(loading);
 $('#private-chat-dialog').showModal();
 try{
  let data=await api('/api/chats/'+parentChat.id+'?limit=1');
  if($('#private-chat-dialog').open)renderChars(data.characters||[]);
 }catch(e){list.replaceChildren();$('#private-chat-error').textContent=e.message}
}
$('#private-chat-close').onclick=()=>$('#private-chat-dialog').close();
function buildChatRowElement(c,isSub=false){
 let row=document.createElement('div');row.className='chat-row'+(current===c.id?' active':'');row.dataset.chatId=c.id;
 let b=document.createElement('button');b.type='button';b.className='chat-item';
 let icon=avatarElement(c.avatar||'',c.privateCharacter||'캐릭터','chat-avatar',isSub);
 let title=document.createElement('span');title.className='chat-title';title.textContent=c.title;
 b.append(icon,title);
 if(c.generating){let badge=document.createElement('span');badge.className='generating-badge';badge.textContent='생성 중';b.append(badge)}
 else if(isSub){let badge=document.createElement('span');badge.className='subchat-badge';badge.textContent='개인';b.append(badge)}
 else if(c.isDraft&&c.draftSaved){let badge=document.createElement('span');badge.className='draft-badge';badge.textContent='임시저장';b.append(badge)}
 b.onclick=()=>openChat(c.id,false,{skipRefresh:true});
 let action=document.createElement('button');action.type='button';action.className='chat-actions';action.textContent='✎';action.setAttribute('aria-label',c.title+' 관리');action.title='이야기 관리';
 action.onclick=()=>{if(busy){$('#status').textContent='응답이 끝난 뒤 관리할 수 있어요.';return}actionChat={id:c.id,title:c.title};$('#action-chat-title').textContent=c.title;$('#chat-actions-dialog').showModal()};
 row.append(b,action);
 return row;
}
async function refresh(){
 let data=await api('/api/chats');updateEmptyStory(data.chats);
 let list=$('#chats');list.replaceChildren();
 let byId=new Map(data.chats.map(c=>[c.id,c])),subsByParent=new Map(),topLevel=[];
 for(const c of data.chats){
  if(c.parentChatId&&byId.has(c.parentChatId)){
   if(!subsByParent.has(c.parentChatId))subsByParent.set(c.parentChatId,[]);
   subsByParent.get(c.parentChatId).push(c);
  }else topLevel.push(c);
 }
 for(const c of topLevel){
  list.append(buildChatRowElement(c,!!c.parentChatId));
  let subs=subsByParent.get(c.id)||[];
  if(!c.parentChatId&&(c.characterCount>=2||subs.length)){
   let subWrap=document.createElement('div');subWrap.className='subchat-list';
   for(const sc of subs)subWrap.append(buildChatRowElement(sc,true));
   if(c.characterCount>=2){
    let addBtn=document.createElement('button');addBtn.type='button';addBtn.className='subchat-add-btn';addBtn.textContent='＋ 개인채팅 추가하기';
    addBtn.onclick=()=>openPrivateChatPicker(c,subs);
    subWrap.append(addBtn);
   }
   list.append(subWrap);
  }
 }
 return data.chats;
}
let currentHasMessages=false;
function switchSettingsTab(tab='cast'){
 for(const btn of document.querySelectorAll('.settings-tab'))btn.setAttribute('aria-selected',String(btn.dataset.tab===tab));
 for(const [name,id] of [['cast','#tab-cast'],['story','#tab-story'],['memory','#tab-memory'],['font','#tab-font']])$(id)?.classList.toggle('hidden',name!==tab);
 let body=$('.settings-body');if(body)body.scrollTop=0;
}
for(const btn of document.querySelectorAll('.settings-tab'))btn.onclick=()=>switchSettingsTab(btn.dataset.tab);
function syncConditionalFields(){
 $('#first-message-wrap')?.classList.toggle('hidden',!currentIsDraft&&currentHasMessages);
 $('#summary-wrap')?.classList.toggle('hidden',currentIsDraft&&!$('#summary').value.trim());
}
function syncStylePresets(){
 let val=$('#system-prompt').value,matched='';
 for(const btn of document.querySelectorAll('[data-style]')){
  let isMatch=stylePresets[btn.dataset.style]===val;
  btn.setAttribute('aria-pressed',String(isMatch));
  if(isMatch)matched=btn.dataset.style;
 }
 let badge=$('#style-preset-badge');
 if(badge)badge.textContent=matched?'':'직접 수정됨';
}
function updateSettingsLength(){
 let el=$('#settings-length');if(!el)return;
 let v=collectSettings();
 let total=v.characters.reduce((n,c)=>n+c.name.trim().length+c.persona.length+(c.relationship||'').length+(c.age||'').trim().length,0)+(v.worldEnabled?v.worldText.length:0)+v.userName.length+(v.userAge||'').trim().length+v.systemPrompt.length+v.relationship.length+v.openingScene.length+v.pinnedMemory.length;
 el.textContent=`${total.toLocaleString('ko-KR')} / 8,000자`;
 el.classList.toggle('over-limit',total>8000);
}
for(const id of ['#user-name','#user-age','#relationship','#opening-scene','#first-message','#world-text','#system-prompt','#pinned-memory','#summary']){
 $(id)?.addEventListener('input',()=>{if(id==='#system-prompt')syncStylePresets();updateSettingsLength()});
}
function updateOlderIndicator(){
 let box=$('#messages');if(!box)return;
 let el=box.querySelector('.older-loader');
 if(!chatHasMore){el?.remove();return}
 if(!el){el=document.createElement('button');el.type='button';el.className='older-loader';el.onclick=()=>loadOlderMessages(viewEpoch,0);box.prepend(el)}
 el.disabled=loadingOlder;
 el.textContent=loadingOlder?'이전 대화를 불러오는 중...':'↑ 이전 대화 더 보기';
}
async function loadOlderMessages(epoch,remainingAuto=0){
 let chatId=current;
 if(!chatId||!chatHasMore||loadingOlder||chatOldestId==null||epoch!==viewEpoch)return;
 loadingOlder=true;updateOlderIndicator();
 try{
  let data=await api('/api/chats/'+chatId+'/messages?before='+chatOldestId+'&limit='+OLDER_MSG_LIMIT);
  if(current!==chatId||epoch!==viewEpoch)return;
  let box=$('#messages'),wasBottom=stickToBottom,prevHeight=box.scrollHeight,prevTop=box.scrollTop;
  let msgs=data.messages||[];
  chatHasMore=!!data.hasMore;
  if(msgs.length){
   chatOldestId=msgs[0].id;
   let frag=document.createDocumentFragment();
   for(let m of msgs)message(m.role,m.content,m.id,m.speaker||'',frag);
   let loader=box.querySelector('.older-loader');
   if(loader)loader.after(frag);else box.prepend(frag);
   if(wasBottom)box.scrollTop=box.scrollHeight;
   else box.scrollTop=prevTop+(box.scrollHeight-prevHeight);
   updateScrollBottomBtn();
  }else chatHasMore=false;
 }catch{}finally{
  if(current===chatId&&epoch===viewEpoch){
   loadingOlder=false;updateOlderIndicator();
   if(remainingAuto>0&&chatHasMore)setTimeout(()=>loadOlderMessages(epoch,remainingAuto-1),120);
  }
 }
}
async function openChat(id,force=false,opts={}){if(busy&&current===id&&!force)return;if(busy)detachStream();needsResync=false;try{let epoch=++viewEpoch,data=opts.prefetched||await api('/api/chats/'+id+'?limit='+INITIAL_MSG_LIMIT);if(epoch!==viewEpoch)return;current=id;currentIsDraft=!!data.isDraft;draftSaved=!!data.draft;currentHasMessages=data.messages.length>0;lastVersionCount=data.lastVersionCount||0;currentSummaryUntil=data.summaryUntil||0;currentParentChatId=data.parentChatId||null;currentPrivateCharacter=data.privateCharacter||'';chatHasMore=!!data.hasMore;chatOldestId=data.messages.length?data.messages[0].id:null;loadingOlder=false;if(!currentIsDraft)try{sessionStorage.setItem('dear_open_chat',id)}catch{}let settings=data.draft||data;let chars=(settings.characters||[]).map(c=>({...c}));if(chars.length===1&&!chars[0].relationship&&settings.relationship){chars[0].relationship=settings.relationship;settings={...settings,relationship:''}}if(chars.length>=2&&chars.every(c=>c.active===false))chars[0].active=true;currentCharacters=chars;syncHeaderAvatar();renderSceneCast();let frag=document.createDocumentFragment();for(let m of data.messages)message(m.role,m.content,m.id,m.speaker||'',frag);$('#messages').replaceChildren(frag);updateOlderIndicator();stickToBottom=true;syncActionHint();renderReplyActions();renderTurnPrompt();scrollToBottom(false);$('#header-name').textContent=chars.map(c=>c.name).filter(Boolean).join(' · ')||'캐릭터 미설정';syncHeaderSub();$('#character-list').replaceChildren();chars.forEach((c,i)=>makeCharacter(c,{collapsed:chars.length>=2&&i>0,forceActive:chars.length<2?true:c.active!==false}));$('#user-name').value=settings.userName;setUserGender(settings.userGender);if($('#user-age'))$('#user-age').value=settings.userAge||'';$('#system-prompt').value=settings.systemPrompt;if($('#prompt-advanced'))$('#prompt-advanced').open=false;$('#world-enabled').checked=settings.worldEnabled;$('#world-text').value=settings.worldText;$('#world-wrap').classList.toggle('hidden',!settings.worldEnabled);closeWorldGenBox();$('#summary').value=settings.summary;for(const [fid,key] of [['first-message','firstMessage'],['opening-scene','openingScene'],['relationship','relationship'],['pinned-memory','pinnedMemory']])$('#'+fid).value=settings[key]||'';syncCharacterMeta();syncConditionalFields();syncStylePresets();updateSettingsLength();$('#input').disabled=currentIsDraft;syncComposerControls();$('#edit').disabled=false;closeSidebar();$('#status').textContent='';draftBaseline=JSON.stringify(collectSettings());if(opts.skipRefresh){for(let row of document.querySelectorAll('.chat-row'))row.classList.toggle('active',row.dataset.chatId===id)}else{await refresh();if(epoch!==viewEpoch)return}if(chatHasMore)setTimeout(()=>loadOlderMessages(epoch,AUTO_PREFETCH_CHUNKS),80);if(data.activeJob){attachActiveJob(id,data.activeJob,epoch)}else if(currentIsDraft){switchSettingsTab('cast');$('#settings').showModal()}else maybeShowCastTip()}catch(e){error(e)}}
let creatingChat=false;
async function newChat(){if(creatingChat)return;if(busy){$('#status').textContent='응답이 끝난 뒤 새로 만들 수 있어요.';return}creatingChat=true;try{let epoch=viewEpoch,data=await api('/api/chats',{method:'POST'});if(epoch!==viewEpoch)return;await openChat(data.id)}catch(e){error(e)}finally{creatingChat=false}}
async function loadMe(initialMe=null){try{me=initialMe||await api('/api/me');$('#login').classList.add('hidden');$('#app').classList.remove('hidden');$('#username').textContent=me.name;$('#logout').classList.remove('hidden');$('#avatar').textContent=me.name.slice(0,1);let saved='';try{saved=sessionStorage.getItem('dear_open_chat')||''}catch{}let savedReq=saved?api('/api/chats/'+saved+'?limit='+INITIAL_MSG_LIMIT).catch(()=>null):null;let chats=await refresh();if(!current&&chats.length){let target=(saved&&chats.find(c=>c.id===saved)?.id)||chats.find(c=>c.generating)?.id||'';if(target){let prefetched=target===saved&&savedReq?await savedReq:null;await openChat(target,false,{skipRefresh:true,prefetched})}}}catch{}}
async function clearShellCache(){if(!('caches' in window))return;try{let keys=await caches.keys();await Promise.all(keys.map(k=>caches.delete(k)))}catch{}}
window.onGoogleCredential=async response=>{try{await api('/api/login',{method:'POST',body:{credential:response.credential}});await clearShellCache();location.reload()}catch(e){$('#login-status').textContent=e.message}};
async function start(){let [cfgRes,meRes]=await Promise.allSettled([api('/api/config'),api('/api/me')]);if(meRes.status==='fulfilled'){await loadMe(meRes.value);return}$('#app').classList.add('hidden');$('#login').classList.remove('hidden');if(cfgRes.status!=='fulfilled')throw cfgRes.reason;let config=cfgRes.value;if(!config.clientId){$('#login-status').textContent='구글 로그인 설정이 필요합니다.';return}let script=document.createElement('script');script.src='https://accounts.google.com/gsi/client';script.async=true;document.head.append(script);let tries=0;let timer=setInterval(()=>{if(window.google?.accounts?.id){clearInterval(timer);let box=$('#signin'),reveal=()=>box?.classList.add('is-ready');google.accounts.id.initialize({client_id:config.clientId,callback:window.onGoogleCredential});google.accounts.id.renderButton(box,{theme:'outline',size:'large',shape:'pill',text:'continue_with',width:Math.min(280,Math.max(220,Math.floor(box?.parentElement?.clientWidth||280)))});let frame=box?.querySelector('iframe');if(frame)frame.addEventListener('load',reveal,{once:true});setTimeout(reveal,450)}else if(++tries>100){clearInterval(timer);$('#login-status').textContent='로그인 화면을 불러오지 못했어요.'}},100)}
function closeSidebar(){$('#sidebar').classList.remove('open');$('#sidebar-backdrop').hidden=true;$('#menu').setAttribute('aria-expanded','false')}
$('#new-chat').onclick=newChat;$('#empty-new').onclick=newChat;$('#menu').onclick=()=>{let open=$('#sidebar').classList.toggle('open');$('#sidebar-backdrop').hidden=!open;$('#menu').setAttribute('aria-expanded',String(open))};$('#sidebar-backdrop').onclick=closeSidebar;$('#edit').onclick=()=>{if(current){if(!currentIsDraft&&currentCharacters.length){$('#character-list').replaceChildren();currentCharacters.forEach((c,i)=>makeCharacter(c,{collapsed:currentCharacters.length>=2&&i>0,forceActive:currentCharacters.length<2?true:c.active!==false}));syncCharacterMeta()}switchSettingsTab('cast');syncConditionalFields();syncStylePresets();updateSettingsLength();$('#settings-status').textContent='';$('#settings').showModal()}else newChat()};$('#logout').onclick=async()=>{await api('/api/logout',{method:'POST'});await clearShellCache();location.reload()};
$('#add-character').onclick=()=>{let list=$('#character-list');if(list.children.length>=5)return;for(const card of list.children){if(card.querySelector('.character-name').value.trim())card.classList.add('is-collapsed')}makeCharacter({name:'',persona:'',gender:'',age:'',relationship:''},{forceActive:true});let last=list.lastElementChild;last?.querySelector('.character-name')?.focus()};
function setUserGender(value){for(const button of $('#user-gender').children)button.setAttribute('aria-checked',String(button.dataset.value===(value||'')))}
for(const button of $('#user-gender').children)button.onclick=()=>setUserGender(button.dataset.value);
const defaultSystemPrompt='웹소설처럼 자연스럽고 생생하게 이어간다. 대사는 캐릭터 성격이 묻어나는 실제 한국어 구어체로 쓰고, 직전 말과 행동에 감정적으로 반응한다. 표정·시선·손짓·호흡과 공간의 공기는 소괄호 안에 3인칭 현재형 평서체로 2~3문장 정도 감각적으로 묘사한다. 설명하려 들지 말고 행동으로 감정을 보여주며, 번역투나 같은 표현·감정어 반복을 피한다. 장면이 살아 숨 쉬듯 자연스럽게 이어가고 사용자가 답할 여지를 남긴다.';
$('#reset-system').onclick=()=>{$('#system-prompt').value=defaultSystemPrompt;syncStylePresets();updateSettingsLength()};
const stylePresets={chat:'가까운 사이가 메신저로 대화하듯 가볍고 자연스럽게 주고받는다. 설명이나 장황한 묘사는 줄이고, 실제 카톡 말투처럼 짧은 호흡의 대사와 자연스러운 줄바꿈을 쓴다. 행동 묘사가 필요할 때만 소괄호로 아주 짧게 한 줄 곁들이고, 번역투나 과한 극적 표현 없이 담백하고 리듬감 있게 이어간다.',novel:defaultSystemPrompt,dialogue:'캐릭터의 말투, 농담, 말끝의 뉘앙스가 살아있는 대사를 중심으로 티키타카하듯 이어간다. 소괄호 묘사는 시선 변화나 짧은 동작처럼 꼭 필요한 순간에만 한 문장 이내로 절제해 쓴다. 말을 길게 늘어놓지 말고 상대의 말에 즉각 반응하며, 대사만 읽어도 캐릭터 성격과 감정선이 선명하게 드러나게 쓴다.',detail:'장면의 분위기, 빛과 소리, 인물의 미세한 시선·호흡·손끝 움직임과 감정의 결을 소괄호 안에 3인칭 현재형 웹소설 문체로 깊이 있게 묘사한다. 감정을 직접 이름 붙이기보다 작은 행동과 침묵, 말투의 온도로 은근하게 드러낸다. 서술과 대사의 여운을 살려 밀도 있게 쓰되, 같은 감각어나 비유를 반복하지 않고 자연스럽게 다음 순간으로 넘긴다.'};
for(const button of document.querySelectorAll('[data-style]'))button.onclick=()=>{$('#system-prompt').value=stylePresets[button.dataset.style];syncStylePresets();updateSettingsLength()};

$('#import-close').onclick=()=>$('#import-dialog').close();
async function showImports(kind){try{let [data,library]=await Promise.all([api('/api/imports'),api('/api/assets')]);let list=$('#import-list');list.replaceChildren();$('#import-title').textContent=kind==='character'?'캐릭터 불러오기':kind==='world'?'세계관 불러오기':'임시 설정 불러오기';$('#import-hint').textContent=kind==='character'?'임시저장하거나 보관한 캐릭터와 다른 이야기의 캐릭터를 가져와요.':kind==='world'?'임시저장하거나 보관한 세계관을 가져와 현재 내용을 덮어써요.':'임시저장한 전체 설정을 불러와 현재 작성 중인 설정을 덮어써요.';
 function appendItem(label,source,item){let button=document.createElement('button');button.type='button';button.className='import-entry';let name=document.createElement('strong');name.textContent=label;let detail=document.createElement('small');detail.textContent=source;button.append(name,detail);button.onclick=()=>{if(kind==='draft'){applyDraftSettings(item)}else if(kind==='world'){$('#world-text').value=item;$('#world-enabled').checked=true;$('#world-wrap').classList.remove('hidden');updateSettingsLength()}else{let cards=[...$('#character-list').children];let empty=cards.length===1&&!cards[0].querySelector('.character-name').value.trim()&&!cards[0].querySelector('.character-persona').value.trim();if(!empty&&cards.length>=5){$('#settings-status').textContent='캐릭터는 최대 5명까지 추가할 수 있어요.';$('#import-dialog').close();return}if(empty)cards[0].remove();else for(const card of cards){if(card.querySelector('.character-name').value.trim())card.classList.add('is-collapsed')}makeCharacter({...item,gender:['여성','남성'].includes(item.gender)?item.gender:''},{forceActive:item.active!==false})}$('#import-dialog').close();$('#settings-status').textContent='설정을 불러왔어요. 저장하면 반영돼요.'};list.append(button)}
 for(const draft of data.drafts.filter(c=>c.id!==current)){let d=draft.settings;if(kind==='draft')appendItem(draft.title,'임시저장된 전체 설정',d);else if(kind==='world'&&d.worldText?.trim())appendItem(draft.title,'임시저장된 세계관',d.worldText);else if(kind==='character')for(const c of d.characters||[]){if(c.name?.trim()||c.persona?.trim()||c.avatar||c.gender)appendItem(c.name?.trim()||'이름 없는 캐릭터','임시저장된 캐릭터',c)}}
 for(const asset of library.assets.filter(x=>x.kind===kind))appendItem(asset.name,'보관함',asset.data);
 for(const chat of (kind==='draft'?[]:data.chats.filter(c=>c.id!==current))){let items=kind==='character'?chat.characters:(chat.worldText.trim()?[chat.worldText]:[]);for(const item of items)appendItem(kind==='character'?item.name:chat.title,kind==='character'?chat.title:chat.worldText.slice(0,100),item)}
 if(!list.children.length){let empty=document.createElement('p');empty.className='muted';empty.textContent='불러올 수 있는 설정이 아직 없어요.';list.append(empty)}$('#import-dialog').showModal()}catch(e){$('#settings-status').textContent=e.message}}
function applyDraftSettings(v){$('#character-list').replaceChildren();let chars=v.characters||[];if(chars.length&&chars.every(c=>c.active===false))chars[0]={...chars[0],active:true};chars.forEach((c,i)=>makeCharacter(c,{collapsed:chars.length>=2&&i>0,forceActive:c.active!==false}));if(!$('#character-list').children.length)makeCharacter();$('#user-name').value=v.userName||'';setUserGender(v.userGender);if($('#user-age'))$('#user-age').value=v.userAge||'';$('#system-prompt').value=v.systemPrompt??defaultSystemPrompt;$('#world-enabled').checked=!!v.worldEnabled;$('#world-text').value=v.worldText||'';$('#world-wrap').classList.toggle('hidden',!v.worldEnabled);$('#summary').value=v.summary||'';for(const [id,key] of [['first-message','firstMessage'],['opening-scene','openingScene'],['relationship','relationship'],['pinned-memory','pinnedMemory']])$('#'+id).value=v[key]||'';syncCharacterMeta();syncConditionalFields();syncStylePresets();updateSettingsLength()}
$('#import-character').onclick=()=>showImports('character');$('#import-world').onclick=()=>showImports('world');$('#import-draft').onclick=()=>showImports('draft');
let assetPending=null;
function openAssetSave(kind,data,afterSave=null){if(kind==='character'&&(!data.name.trim()||!data.persona.trim())){$('#settings-status').textContent='보관하려면 캐릭터 이름과 설정을 입력해 주세요.';return}if(kind==='world'&&!data.trim()){$('#settings-status').textContent='보관할 세계관을 입력해 주세요.';return}assetPending={kind,data,afterSave};$('#asset-save-title').textContent=kind==='character'?'캐릭터 보관':'세계관 보관';$('#asset-save-name').value=kind==='character'?data.name.trim():'';$('#asset-save-error').textContent='';$('#asset-save-dialog').showModal();$('#asset-save-name').focus()}
$('#asset-save-close').onclick=$('#asset-save-cancel').onclick=()=>$('#asset-save-dialog').close();
$('#asset-save-form').onsubmit=async e=>{e.preventDefault();if(!assetPending)return;let button=e.currentTarget.querySelector('[type=submit]');button.disabled=true;try{let pending=assetPending;await api('/api/assets',{method:'POST',body:{kind:pending.kind,name:$('#asset-save-name').value,data:pending.data}});$('#asset-save-dialog').close();pending.afterSave?.();assetPending=null;$('#settings-status').textContent='보관했어요. 다른 대화에서 불러올 수 있어요.'}catch(err){$('#asset-save-error').textContent=err.message}finally{button.disabled=false}};
function requestWorldDelete(){if(!$('#world-text').value.trim()){$('#world-enabled').checked=false;$('#world-wrap').classList.add('hidden');updateSettingsLength();return}$('#world-delete-dialog').showModal()}
function confirmWorldDelete(){$('#world-text').value='';$('#world-enabled').checked=false;$('#world-wrap').classList.add('hidden');$('#world-delete-dialog').close();updateSettingsLength();$('#settings-status').textContent='설정 저장을 누르면 삭제가 반영돼요.'}
function closeWorldGenBox(){
 $('#world-gen-box')?.classList.add('hidden');
 $('#world-gen-toggle')?.setAttribute('aria-expanded','false');
 if($('#world-gen-status'))$('#world-gen-status').textContent='';
}
let worldGenBusy=false;
$('#world-gen-toggle')?.addEventListener('click',()=>{
 let box=$('#world-gen-box'),open=box.classList.toggle('hidden')===false;
 $('#world-gen-toggle').setAttribute('aria-expanded',String(open));
 if(open){
  $('#world-enabled').checked=true;
  $('#world-wrap').classList.remove('hidden');
  updateSettingsLength();
  $('#world-gen-status').textContent='';
  $('#world-gen-idea')?.focus();
 }
});
async function runWorldGeneration(){
 if(worldGenBusy)return;
 let idea=$('#world-gen-idea')?.value.trim()||'';
 if(!idea){$('#world-gen-status').textContent='원하는 배경이나 키워드를 간단히 적어 주세요.';$('#world-gen-idea')?.focus();return}
 worldGenBusy=true;
 let btn=$('#world-gen-run');
 if(btn){btn.disabled=true;btn.textContent='생성 중...'}
 $('#world-gen-status').textContent='AI가 세계관을 채우고 있어요...';
 try{
  let characters=getCharacters().map(c=>({name:c.name,gender:c.gender,age:c.age,persona:c.persona?.slice(0,400)||''})).filter(c=>c.name.trim()||c.persona.trim());
  let data=await api('/api/generate-world',{method:'POST',body:{idea,characters,existingWorld:$('#world-text').value.slice(0,1000)}});
  $('#world-enabled').checked=true;
  $('#world-wrap').classList.remove('hidden');
  $('#world-text').value=data.worldText||'';
  updateSettingsLength();
  $('#world-gen-status').textContent='세계관을 채웠어요! 자유롭게 다듬고 설정 저장을 눌러 주세요.';
  $('#settings-status').textContent='세계관을 생성했어요. 설정 저장을 누르면 반영돼요.';
 }catch(e){
  $('#world-gen-status').textContent=e.message||'세계관 생성에 실패했어요.';
 }finally{
  worldGenBusy=false;
  if(btn){btn.disabled=false;btn.textContent='생성하기'}
 }
}
$('#world-gen-run')?.addEventListener('click',runWorldGeneration);
$('#world-gen-idea')?.addEventListener('keydown',e=>{if(e.key==='Enter'&&!e.shiftKey&&!e.isComposing){e.preventDefault();runWorldGeneration()}});
$('#world-enabled').onchange=()=>{$('#world-wrap').classList.toggle('hidden',!$('#world-enabled').checked);if(!$('#world-enabled').checked)closeWorldGenBox();updateSettingsLength()};
$('#delete-world').onclick=requestWorldDelete;$('#save-world').onclick=()=>openAssetSave('world',$('#world-text').value);$('#world-delete-close').onclick=$('#world-delete-cancel').onclick=()=>$('#world-delete-dialog').close();$('#world-delete-confirm').onclick=confirmWorldDelete;$('#world-save-delete').onclick=()=>openAssetSave('world',$('#world-text').value,confirmWorldDelete);
function collectSettings(){let characters=getCharacters();return {characters,userName:$('#user-name').value,userGender:$('#user-gender [aria-checked="true"]').dataset.value,userAge:$('#user-age')?.value||'',systemPrompt:$('#system-prompt').value,worldEnabled:$('#world-enabled').checked,worldText:$('#world-text').value,summary:$('#summary').value,firstMessage:$('#first-message').value,openingScene:$('#opening-scene').value,relationship:characters.length>=2?$('#relationship').value:'',pinnedMemory:$('#pinned-memory').value}}
function hasDraftInput(v){return v.characters.length>1||v.characters.some(c=>c.name.trim()||c.persona.trim()||(c.relationship||'').trim()||(c.age||'').trim()||c.gender||c.avatar)||v.userName.trim()||v.userGender||(v.userAge||'').trim()||v.worldEnabled||v.worldText.trim()||v.summary.trim()||v.firstMessage.trim()||v.openingScene.trim()||v.relationship.trim()||v.pinnedMemory.trim()||v.characters.some(c=>c.active===false)||v.systemPrompt!==defaultSystemPrompt}
async function exitDraft(){let id=current;if(!draftSaved)await api('/api/chats/'+id+'/draft',{method:'DELETE'});$('#settings').close();current=null;currentIsDraft=false;currentHasMessages=false;currentSummaryUntil=0;currentParentChatId=null;currentPrivateCharacter='';chatHasMore=false;chatOldestId=null;loadingOlder=false;currentCharacters=[];setHeaderAvatar('','');clearMain('디어','최애와의 이야기를 시작해 보세요');$('#input').value='';resizeComposer();$('#input').disabled=true;syncComposerControls();await refresh()}
async function closeSettings(){if(!currentIsDraft){$('#settings').close();return}if([...$('#character-list').children].some(c=>c.imageProcessing)){$('#settings-status').textContent='이미지 변환이 끝날 때까지 기다려 주세요.';return}let values=collectSettings();if(draftSaved&&JSON.stringify(values)===draftBaseline){await exitDraft();return}if(!draftSaved&&!hasDraftInput(values)){try{await exitDraft()}catch(e){$('#settings-status').textContent=e.message}return}$('#draft-error').textContent='';$('#draft-dialog').showModal()}
window.addEventListener('beforeunload',e=>{if(currentIsDraft&&$('#settings').open&&JSON.stringify(collectSettings())!==draftBaseline&&hasDraftInput(collectSettings())){e.preventDefault();e.returnValue=''}});
$('#settings-close').onclick=closeSettings;$('#settings').addEventListener('cancel',e=>{e.preventDefault();closeSettings()});
$('#draft-continue').onclick=()=>$('#draft-dialog').close();$('#draft-dialog').addEventListener('cancel',e=>{e.preventDefault();$('#draft-dialog').close()});
$('#draft-discard').onclick=async()=>{try{$('#draft-discard').disabled=true;await exitDraft();$('#draft-dialog').close()}catch(e){$('#draft-error').textContent=e.message}finally{$('#draft-discard').disabled=false}};
$('#draft-save').onclick=async()=>{try{$('#draft-save').disabled=true;await api('/api/chats/'+current+'/draft',{method:'PUT',body:collectSettings()});draftSaved=true;await exitDraft();$('#draft-dialog').close()}catch(e){$('#draft-error').textContent=e.message}finally{$('#draft-save').disabled=false}};
$('#save-settings').onclick=async()=>{try{if([...$('#character-list').children].some(c=>c.imageProcessing))throw Error('이미지 변환이 끝날 때까지 기다려 주세요.');let payload=collectSettings(),characters=payload.characters;await api('/api/chats/'+current,{method:'PUT',body:payload});currentIsDraft=false;draftSaved=false;currentCharacters=characters;$('#input').disabled=false;let epoch=++viewEpoch,savedChat=await api('/api/chats/'+current+'?limit='+INITIAL_MSG_LIMIT);if(epoch!==viewEpoch)return;currentHasMessages=savedChat.messages.length>0;lastVersionCount=savedChat.lastVersionCount||0;currentSummaryUntil=savedChat.summaryUntil||0;currentParentChatId=savedChat.parentChatId||null;currentPrivateCharacter=savedChat.privateCharacter||'';chatHasMore=!!savedChat.hasMore;chatOldestId=savedChat.messages.length?savedChat.messages[0].id:null;loadingOlder=false;syncHeaderAvatar();renderSceneCast();let frag=document.createDocumentFragment();for(let m of savedChat.messages)message(m.role,m.content,m.id,m.speaker||'',frag);$('#messages').replaceChildren(frag);updateOlderIndicator();stickToBottom=true;syncActionHint();renderReplyActions();renderTurnPrompt();scrollToBottom(false);for(let row of document.querySelectorAll('.bubble-row:not(.user-row)'))refreshMessageAvatar(row,getStoryText(row.querySelector('.bubble')));$('#header-name').textContent=characters.map(c=>c.name.trim()).join(' · ');syncHeaderSub();syncConditionalFields();await refresh();if(chatHasMore)setTimeout(()=>loadOlderMessages(epoch,AUTO_PREFETCH_CHUNKS),80);syncComposerControls();$('#settings-status').textContent='';closeWorldGenBox();$('#settings').close();maybeShowCastTip()}catch(e){$('#settings-status').textContent=e.message}};
$('#cast-tip-ok').onclick=$('#cast-tip-close').onclick=()=>$('#cast-tip-dialog').close();
$('#rename-chat').onclick=()=>{if(!actionChat)return;$('#chat-actions-dialog').close();$('#chat-title-input').value=actionChat.title;$('#rename-error').textContent='';$('#rename-dialog').showModal();$('#chat-title-input').focus();$('#chat-title-input').select()};
$('#cancel-rename').onclick=$('#cancel-rename-x').onclick=()=>$('#rename-dialog').close();
$('#rename-form').onsubmit=async e=>{e.preventDefault();if(!actionChat)return;let title=$('#chat-title-input').value.trim();if(!title){$('#rename-error').textContent='제목을 입력해 주세요.';return}let save=e.currentTarget.querySelector('[type=submit]');save.disabled=true;try{await api('/api/chats/'+actionChat.id,{method:'PATCH',body:{title}});$('#rename-dialog').close();await refresh()}catch(err){$('#rename-error').textContent=err.message}finally{save.disabled=false}};
$('#delete-chat-action').onclick=()=>{if(!actionChat)return;$('#chat-actions-dialog').close();$('#delete-chat-title').textContent='“'+actionChat.title+'”';$('#delete-dialog').showModal()};
$('#confirm-delete').onclick=async()=>{if(!actionChat)return;let target=actionChat.id,button=$('#confirm-delete');button.disabled=true;try{await api('/api/chats/'+target,{method:'DELETE'});$('#delete-dialog').close();try{if(sessionStorage.getItem('dear_open_chat')===target)sessionStorage.removeItem('dear_open_chat')}catch{}if(current===target){detachStream();current=null;currentSummaryUntil=0;currentParentChatId=null;currentPrivateCharacter='';chatHasMore=false;chatOldestId=null;loadingOlder=false;currentCharacters=[];setHeaderAvatar('','');renderSceneCast();$('#header-name').textContent='디어';$('#header-sub').textContent='최애와의 이야기를 시작해 보세요';$('#messages').replaceChildren();$('#input').value='';resizeComposer();$('#input').disabled=true;syncComposerControls();$('#edit').disabled=true}$('#status').textContent='이야기를 삭제했어요.';await refresh()}catch(e){$('#delete-dialog').close();error(e)}finally{button.disabled=false}};
function clearMain(title,subtitle){$('#scene-cast')?.classList.add('hidden');$('#header-name').textContent=title;$('#header-sub').textContent=subtitle;$('#messages').replaceChildren();$('#status').textContent='';updateScrollBottomBtn()}
let editingMessageId=null,lastVersionCount=0,deletingMessage=null;
function openDeleteMessage(row,hasPrevUser){
 if(busy||!row?.dataset.messageId)return;
 deletingMessage={id:Number(row.dataset.messageId),role:row.dataset.role,hasPrevUser};
 $('#delete-message-error').textContent='';
 $('#delete-message-title').textContent=row.dataset.role==='user'?'메시지를 삭제할까요?':'답변을 삭제할까요?';
 $('#delete-message-desc').textContent=hasPrevUser?'이 답변만 지우거나 직전에 보낸 내 메시지까지 함께 지울 수 있어요.':'마지막 메시지를 대화에서 삭제해요.';
 let onlyBtn=$('#delete-message-only'),pairBtn=$('#delete-message-pair');
 onlyBtn.textContent=hasPrevUser?'답변만 삭제':'삭제';
 onlyBtn.className=hasPrevUser?'outline':'danger';
 pairBtn.classList.toggle('hidden',!hasPrevUser);
 $('#delete-message-dialog').showModal();
}
async function confirmDeleteMessage(includeUser){
 if(!deletingMessage||!current||busy)return;
 let onlyBtn=$('#delete-message-only'),pairBtn=$('#delete-message-pair');
 onlyBtn.disabled=true;pairBtn.disabled=true;
 try{
  let res=await api('/api/chats/'+current+'/message',{method:'DELETE',body:{id:deletingMessage.id,includeUser}});
  let removed=new Set((res.deletedIds||[]).map(String));
  for(const r of [...$('#messages').querySelectorAll('.bubble-row')]){
   if(removed.has(r.dataset.messageId))r.remove();
  }
  lastVersionCount=res.lastVersionCount||0;
  currentHasMessages=$('#messages').querySelectorAll('.bubble-row').length>0;
  if(!$('#messages').querySelector('.bubble-row[data-role="assistant"]'))$('#messages').querySelector('.chat-action-hint')?.remove();
  deletingMessage=null;
  $('#delete-message-dialog').close();
  renderReplyActions();renderTurnPrompt();syncConditionalFields();
  $('#status').textContent='메시지를 삭제했어요.';
 }catch(err){$('#delete-message-error').textContent=err.message}
 finally{onlyBtn.disabled=false;pairBtn.disabled=false}
}
$('#delete-message-close').onclick=$('#delete-message-cancel').onclick=()=>$('#delete-message-dialog').close();
$('#delete-message-only').onclick=()=>confirmDeleteMessage(false);
$('#delete-message-pair').onclick=()=>confirmDeleteMessage(true);
function renderReplyActions(){
 for(const el of document.querySelectorAll('.reply-actions'))el.remove();
 for(const el of document.querySelectorAll('.user-msg-actions .reply-delete'))el.remove();
 for(const btn of document.querySelectorAll('.user-msg-actions button,.ai-msg-actions button'))btn.disabled=busy;
 let rows=[...$('#messages').querySelectorAll('.bubble-row')],last=rows.at(-1),previous=rows.at(-2);
 for(const r of rows){
  if(r.dataset.role==='assistant'&&r!==last&&r.dataset.messageId&&!r.querySelector('.ai-msg-actions'))renderAiEditAction(r);
 }
 if(!last)return;
 if(last.dataset.role==='user'){
  if(!last.dataset.messageId||busy)return;
  if(!last.querySelector('.user-msg-actions'))renderUserEditAction(last);
  let bar=last.querySelector('.user-msg-actions');
  if(bar){
   let del=document.createElement('button');del.type='button';del.className='reply-delete';del.textContent='✕ 삭제';
   del.onclick=()=>openDeleteMessage(last,false);
   bar.append(del);
  }
  return;
 }
 if(last.dataset.role!=='assistant'||(!last.dataset.messageId&&!busy))return;
 last.querySelector('.ai-msg-actions')?.remove();
 let actions=document.createElement('div');actions.className='reply-actions';
 let more=document.createElement('button');more.type='button';more.textContent='＋ 이어쓰기';more.disabled=busy||!last.dataset.messageId;more.onclick=()=>continueReply(last);actions.append(more);
 if(last.dataset.messageId){
  if(previous){let redo=document.createElement('button');redo.type='button';redo.textContent='↻ 재생성';redo.disabled=busy;redo.onclick=()=>regenerateReply(last);actions.append(redo)}
  if(Number(last.dataset.messageId)>currentSummaryUntil){let edit=document.createElement('button');edit.type='button';edit.textContent='✎ 수정';edit.disabled=busy;edit.onclick=()=>openAiEdit(last);actions.append(edit)}
  if(lastVersionCount>0){let versions=document.createElement('button');versions.type='button';versions.textContent='☰ 이전 답변';versions.disabled=busy;versions.onclick=()=>showReplyVersions(last);actions.append(versions)}
  let del=document.createElement('button');del.type='button';del.className='reply-delete';del.textContent='✕ 삭제';del.disabled=busy;del.onclick=()=>openDeleteMessage(last,previous?.dataset.role==='user');
  actions.append(del);
 }
 last.append(actions);
}
$('#edit-ai-close').onclick=$('#edit-ai-cancel').onclick=()=>$('#edit-ai-dialog').close();
$('#edit-ai-form').onsubmit=async e=>{
 e.preventDefault();
 if(busy||!current||!editingAiMessageId)return;
 let content=$('#edit-ai-text').value.trim();
 if(!content){$('#edit-ai-error').textContent='내용을 입력해 주세요.';return}
 let saveBtn=e.currentTarget.querySelector('[type=submit]');saveBtn.disabled=true;$('#edit-ai-error').textContent='';
 try{
  await api('/api/chats/'+current+'/message',{method:'PATCH',body:{id:editingAiMessageId,content}});
  let row=[...$('#messages').querySelectorAll('.bubble-row[data-role="assistant"]')].find(r=>Number(r.dataset.messageId)===editingAiMessageId);
  if(row){
   let bubble=row.querySelector('.bubble');
   setStoryText(bubble,content);refreshMessageAvatar(row,content);
   let rows=[...$('#messages').querySelectorAll('.bubble-row')];
   if(rows.at(-1)===row)lastVersionCount=Math.max(1,lastVersionCount+1);
  }
  $('#edit-ai-dialog').close();
  renderReplyActions();
  $('#status').textContent='답변을 수정했어요. 다음 대화부터 반영돼요.';
 }catch(err){$('#edit-ai-error').textContent=err.message}finally{saveBtn.disabled=false}
};
function handleDroppedStream(chatId,epoch){
 if(current!==chatId||epoch!==viewEpoch)return false;
 needsResync=true;
 $('#status').textContent='연결을 다시 확인하고 있어요...';
 if(document.visibilityState==='visible'){
  setTimeout(()=>{if(needsResync&&current===chatId&&epoch===viewEpoch)openChat(chatId,true)},350);
 }
 return true;
}
function createStreamRenderer(bubble,asContinue=false,baseLen=0){
 let row=bubble.parentElement,buf=getStoryText(bubble),raf=0,dirty=false,gotVisible=asContinue?bubble.textContent.length>baseLen:bubble.textContent.trim().length>0;
 const paint=(statusText='')=>{
  raf=0;dirty=false;
  setStoryText(bubble,buf);refreshMessageAvatar(row,buf);
  gotVisible=asContinue?bubble.textContent.length>baseLen:bubble.textContent.trim().length>0;
  if(!gotVisible)setBubbleLoading(bubble,statusText,asContinue);
  else maybeAutoScroll();
 };
 return {
  get visible(){return gotVisible},
  set(full,statusText=''){buf=full;if(raf){cancelAnimationFrame(raf);raf=0}paint(statusText)},
  append(delta){buf+=delta;dirty=true;if(!raf)raf=requestAnimationFrame(()=>paint(''))},
  status(note){if(!gotVisible)setBubbleLoading(bubble,note||'',asContinue)},
  flush(){if(raf){cancelAnimationFrame(raf);raf=0}if(dirty)paint('')},
  cancel(){if(raf){cancelAnimationFrame(raf);raf=0}dirty=false}
 };
}
async function attachActiveJob(chatId,job,epoch){
 removeTurnPrompt();document.querySelector('.reply-actions')?.remove();
 if(job.speaker&&job.kind!=='regenerate')activateCharacterByName(job.speaker);
 let row=null,bubble=null,userRow=null,oldText=null,baseRenderedLen=0;
 if(job.kind==='send'){
  userRow=message('user',job.userText||'').parentElement;
  bubble=message('assistant',job.text||'',null,job.speaker||'');
  row=bubble.parentElement;
 }else if(job.kind==='interject'){
  bubble=message('assistant',job.text||'',null,job.speaker||'');
  row=bubble.parentElement;
 }else{
  let assistantRows=[...$('#messages').querySelectorAll('.bubble-row[data-role="assistant"]')];
  row=assistantRows.find(r=>Number(r.dataset.messageId)===job.targetMessageId)||assistantRows.at(-1);
  if(!row){bubble=message('assistant',job.text||'',null,job.speaker||'');row=bubble.parentElement}
  else{
   bubble=row.querySelector('.bubble');oldText=job.baseText||getStoryText(bubble);
   baseRenderedLen=job.kind==='continue'?bubble.textContent.length:0;
   setStoryText(bubble,job.kind==='continue'?oldText+'\n\n'+(job.text||''):(job.text||''));
   maybeAutoScroll();
  }
 }
 let ac=new AbortController();streamAbort=ac;setBusy(true);
 $('#status').textContent='';renderReplyActions();
 let isContinue=job.kind==='continue',renderer=createStreamRenderer(bubble,isContinue,baseRenderedLen);
 if(!renderer.visible)setBubbleLoading(bubble,job.status||'',isContinue);
 let finished=false,stopped=false,stoppedText='';
 try{
  let r=await fetch('/api/chats/'+chatId+'/stream',{signal:ac.signal});
  if(!r.ok){let v=await r.json().catch(()=>({error:'연결에 실패했어요.'}));let err=Error(v.error);err.serverError=true;throw err}
  let reader=r.body.getReader(),decoder=new TextDecoder(),buffer='',done=false,id=null,userMessageId=null,speaker='';
  while(true){
   let part=await reader.read();if(part.done)break;
   buffer+=decoder.decode(part.value,{stream:true});let events=buffer.split('\n\n');buffer=events.pop();
   for(let event of events){
    let type=event.match(/^event: (.+)$/m)?.[1],raw=event.match(/^data: (.+)$/m)?.[1];if(!raw)continue;
    let data=JSON.parse(raw);
    if(type==='snapshot'){
     job.baseText=data.baseText??job.baseText;
     if(data.speaker){job.speaker=data.speaker;row.dataset.speaker=data.speaker;if(job.kind!=='regenerate')activateCharacterByName(data.speaker)}
     let full=(isContinue?(job.baseText||oldText||'')+'\n\n':'')+(data.text||'');
     renderer.set(full,data.status||'');
    }else if(type==='delta'){
     renderer.append(data.text);
    }else if(type==='reset'){renderer.set(isContinue?(job.baseText||oldText||'')+'\n\n':'','다른 모델로 다시 시도하고 있어요···')}else if(type==='status'){renderer.status(data.text||'')}
    else if(type==='error'){renderer.cancel();let err=Error(data.text);err.serverError=true;throw err}
    else if(type==='stopped'){renderer.cancel();stopped=true;stoppedText=data.userText||job.userText||''}
    else if(type==='done'){renderer.flush();done=true;id=data.messageId;userMessageId=data.userMessageId??null;speaker=data.speaker||''}
    else if(type==='finished'){renderer.cancel();finished=true}
   }
  }
  renderer.flush();
  if(finished){
   if(streamAbort===ac)streamAbort=null;
   setBusy(false);
   if(current===chatId&&epoch===viewEpoch)openChat(chatId,true);
   return;
  }
  if(stopped){
   if(job.kind==='send'){row?.remove();userRow?.remove();if(stoppedText&&!$('#input').value){$('#input').value=stoppedText;resizeComposer()}}
   else if(job.kind==='interject'){row?.remove();renderTurnPrompt()}
   else if(oldText!=null&&bubble){setStoryText(bubble,oldText);refreshMessageAvatar(row,oldText)}
   $('#status').textContent='생성을 중지했어요.';
   await refresh();
   return;
  }
  if(!done)throw Error('응답이 중단됐어요.');
  currentHasMessages=true;row.dataset.messageId=String(id);if(speaker)row.dataset.speaker=speaker;
  if(userRow&&userMessageId!=null){userRow.dataset.messageId=String(userMessageId);renderUserEditAction(userRow)}
  lastVersionCount=job.kind==='continue'||job.kind==='regenerate'?Math.max(1,lastVersionCount+1):0;
  syncActionHint();$('#status').textContent='';await refresh();
 }catch(err){
  if(err.name==='AbortError'||epoch!==viewEpoch)return;
  if(!err.serverError&&handleDroppedStream(chatId,epoch))return;
  if(job.kind==='send'){row?.remove();userRow?.remove()}
  else if(job.kind==='interject'){row?.remove();renderTurnPrompt()}
  else if(oldText!=null&&bubble){setStoryText(bubble,oldText);refreshMessageAvatar(row,oldText)}
  error(err);await refresh();
 }finally{
  renderer.cancel();
  if(streamAbort===ac)streamAbort=null;
  if(epoch===viewEpoch&&!streamAbort&&!finished&&!needsResync){setBusy(false);renderReplyActions();renderTurnPrompt()}
 }
}
async function continueReply(row){if(busy)return;let chatId=current,epoch=viewEpoch,messageId=Number(row.dataset.messageId);if(!Number.isSafeInteger(messageId))return;removeTurnPrompt();if(row.dataset.speaker)activateCharacterByName(row.dataset.speaker);setBusy(true);let bubble=row.querySelector('.bubble'),old=getStoryText(bubble);renderReplyActions();setStoryText(bubble,old+'\n\n');let baseLen=bubble.textContent.length;setBubbleLoading(bubble,'',true);$('#status').textContent='';try{let res=await streamReply('continue',{messageId},bubble,{asContinue:true,baseLen});if(res.stopped){setStoryText(bubble,old);refreshMessageAvatar(row,old);$('#status').textContent='생성을 중지했어요.';return}row.dataset.messageId=String(res.id);if(res.speaker)row.dataset.speaker=res.speaker;lastVersionCount=Math.max(1,lastVersionCount+1);$('#status').textContent='';await refresh()}catch(err){if(err.name==='AbortError'||epoch!==viewEpoch)return;if(!err.serverError&&handleDroppedStream(chatId,epoch))return;setStoryText(bubble,old);refreshMessageAvatar(row,old);error(err)}finally{if(epoch===viewEpoch&&!streamAbort&&!needsResync){setBusy(false);renderReplyActions();renderTurnPrompt()}}}
async function interjectReply(){if(busy||!current||currentIsDraft)return;let chatId=current,epoch=viewEpoch;removeTurnPrompt();document.querySelector('.reply-actions')?.remove();setBusy(true);let activeKey=activeSpeakerKey();let bubble=message('assistant','',null,activeKey);setBubbleLoading(bubble,'');renderReplyActions();$('#status').textContent='';try{let res=await streamReply('interject',{},bubble);if(res.stopped){bubble.parentElement.remove();$('#status').textContent='생성을 중지했어요.';return}currentHasMessages=true;lastVersionCount=0;bubble.parentElement.dataset.messageId=String(res.id);if(res.speaker)bubble.parentElement.dataset.speaker=res.speaker;syncActionHint();$('#status').textContent='';await refresh()}catch(err){if(err.name==='AbortError'||epoch!==viewEpoch)return;if(!err.serverError&&handleDroppedStream(chatId,epoch))return;bubble.parentElement.remove();error(err);renderTurnPrompt()}finally{if(epoch===viewEpoch&&!streamAbort&&!needsResync){setBusy(false);renderReplyActions();renderTurnPrompt()}}}

$('#versions-close').onclick=()=>$('#versions-dialog').close();
async function showReplyVersions(row){try{let data=await api('/api/chats/'+current+'/versions');if(Number(row.dataset.messageId)!==data.messageId)throw Error('답변이 변경됐어요. 다시 열어 주세요.');let list=$('#versions-list');list.replaceChildren();$('#versions-error').textContent='';if(!data.versions.length){let empty=document.createElement('p');empty.className='muted';empty.textContent='이전에 저장된 답변이 없어요.';list.append(empty)}for(const [index,v] of data.versions.entries()){let button=document.createElement('button');button.type='button';button.className='import-entry';let title=document.createElement('strong');title.textContent='이전 답변 '+(index+1);let content=document.createElement('small');content.className='version-text';content.textContent=v.content;button.append(title,content);button.onclick=async()=>{button.disabled=true;try{await api('/api/chats/'+current+'/message',{method:'PATCH',body:{id:data.messageId,content:v.content}});setStoryText(row.querySelector('.bubble'),v.content);refreshMessageAvatar(row,v.content);$('#versions-dialog').close()}catch(e){$('#versions-error').textContent=e.message}finally{button.disabled=false}};list.append(button)}$('#versions-dialog').showModal()}catch(e){error(e)}}
$('#edit-message-close').onclick=$('#edit-message-cancel').onclick=()=>$('#edit-message-dialog').close();
$('#edit-message-form').onsubmit=async e=>{
 e.preventDefault();
 if(busy||!current)return;
 let text=$('#edit-message-text').value.trim();
 if(!text){$('#edit-message-error').textContent='메시지를 입력해 주세요.';return}
 let targetId=editingMessageId;
 let targetRow=[...$('#messages').querySelectorAll('.bubble-row[data-role="user"]')].find(x=>Number(x.dataset.messageId)===targetId);
 if(!targetRow){$('#edit-message-error').textContent='수정할 메시지를 찾을 수 없어요.';return}
 $('#edit-message-dialog').close();
 let chatId=current,epoch=viewEpoch;
 removeTurnPrompt();document.querySelector('.reply-actions')?.remove();
 while(targetRow.nextElementSibling)targetRow.nextElementSibling.remove();
 setUserText(targetRow.querySelector('.bubble'),text);
 setBusy(true);
 let activeKey=activeSpeakerKey(),bubble=message('assistant','',null,activeKey);
 setBubbleLoading(bubble,'');
 renderReplyActions();
 $('#status').textContent='';
 try{
  let res=await streamReply('edit-user',{messageId:targetId,text},bubble);
  if(res.stopped){bubble.parentElement.remove();$('#status').textContent='생성을 중지했어요.';await refresh();return}
  currentHasMessages=true;lastVersionCount=0;
  bubble.parentElement.dataset.messageId=String(res.id);
  if(res.speaker)bubble.parentElement.dataset.speaker=res.speaker;
  syncActionHint();$('#status').textContent='';await refresh();
 }catch(err){
  if(err.name==='AbortError'||epoch!==viewEpoch)return;
  if(!err.serverError&&handleDroppedStream(chatId,epoch))return;
  bubble.parentElement.remove();error(err);renderTurnPrompt();
 }finally{
  if(epoch===viewEpoch&&!streamAbort&&!needsResync){setBusy(false);renderReplyActions();renderTurnPrompt()}
 }
};
async function streamReply(path,payload,bubble,opts={}){let ac=new AbortController();streamAbort=ac;let asContinue=!!opts.asContinue,baseLen=opts.baseLen||0,baseText=asContinue?getStoryText(bubble):'',renderer=createStreamRenderer(bubble,asContinue,baseLen);try{let r=await fetch('/api/chats/'+current+'/'+path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload),signal:ac.signal});if(!r.ok){let v=await r.json();let err=Error(v.error);err.serverError=true;throw err}let reader=r.body.getReader(),decoder=new TextDecoder(),buffer='',done=false,stopped=false,stoppedText='',id=null,userMessageId=null,speaker='';while(true){let part=await reader.read();if(part.done)break;buffer+=decoder.decode(part.value,{stream:true});let events=buffer.split('\n\n');buffer=events.pop();for(let event of events){let type=event.match(/^event: (.+)$/m)?.[1],raw=event.match(/^data: (.+)$/m)?.[1];if(!raw)continue;let data=JSON.parse(raw);if(type==='delta'){renderer.append(data.text)}else if(type==='reset'){renderer.set(baseText,'다른 모델로 다시 시도하고 있어요···')}else if(type==='status'){renderer.status(data.text||'')}else if(type==='error'){renderer.cancel();let err=Error(data.text);err.serverError=true;throw err}else if(type==='stopped'){renderer.cancel();stopped=true;stoppedText=data.userText||''}else if(type==='done'){renderer.flush();done=true;id=data.messageId;userMessageId=data.userMessageId??null;speaker=data.speaker||''}}}renderer.flush();if(stopped)return {stopped:true,userText:stoppedText};if(!done)throw Error('응답이 중단됐어요. 다시 시도해 주세요.');return {id,userMessageId,speaker}}catch(err){if(err.name==='AbortError'&&ac.userStopped)return {stopped:true,userText:payload?.text||''};throw err}finally{renderer.cancel();if(streamAbort===ac)streamAbort=null}}
async function regenerateReply(row){if(busy)return;let chatId=current,epoch=viewEpoch;removeTurnPrompt();setBusy(true);let bubble=row.querySelector('.bubble'),old=getStoryText(bubble);setStoryText(bubble,'');setBubbleLoading(bubble,'');refreshMessageAvatar(row,'');renderReplyActions();$('#status').textContent='';try{let res=await streamReply('regenerate',{},bubble);if(res.stopped){setStoryText(bubble,old);refreshMessageAvatar(row,old);$('#status').textContent='생성을 중지했어요.';return}row.dataset.messageId=String(res.id);if(res.speaker)row.dataset.speaker=res.speaker;refreshMessageAvatar(row,getStoryText(bubble));lastVersionCount=Math.max(1,lastVersionCount+1);$('#status').textContent='';await refresh()}catch(err){if(err.name==='AbortError'||epoch!==viewEpoch)return;if(!err.serverError&&handleDroppedStream(chatId,epoch))return;setStoryText(bubble,old);refreshMessageAvatar(row,old);error(err)}finally{if(epoch===viewEpoch&&!streamAbort&&!needsResync){setBusy(false);renderReplyActions();renderTurnPrompt()}}}
$('#form').onsubmit=async e=>{e.preventDefault();let text=$('#input').value.trim();if(!text||!current||busy)return;let chatId=current,epoch=viewEpoch;removeTurnPrompt();setBusy(true);document.querySelector('.reply-actions')?.remove();$('#input').value='';resizeComposer();$('#status').textContent='';stickToBottom=true;let activeKey=activeSpeakerKey();let userRow=message('user',text).parentElement,bubble=message('assistant','',null,activeKey);setBubbleLoading(bubble,'');scrollToBottom(false);renderReplyActions();try{let res=await streamReply('send',{text},bubble);if(res.stopped){bubble.parentElement.remove();userRow.remove();if(!$('#input').value){$('#input').value=text;resizeComposer()}$('#status').textContent='생성을 중지했어요.';return}currentHasMessages=true;lastVersionCount=0;if(res.userMessageId!=null){userRow.dataset.messageId=String(res.userMessageId);renderUserEditAction(userRow)}bubble.parentElement.dataset.messageId=String(res.id);if(res.speaker)bubble.parentElement.dataset.speaker=res.speaker;syncActionHint();$('#status').textContent='';await refresh()}catch(err){if(err.name==='AbortError'||epoch!==viewEpoch)return;if(!err.serverError&&handleDroppedStream(chatId,epoch))return;bubble.parentElement.remove();if(!$('#input').value){userRow.remove();$('#input').value=text;resizeComposer()}else{userRow.title='전송 실패';setUserText(userRow.querySelector('.bubble'),text+'\n(전송 실패)')}error(err)}finally{if(epoch===viewEpoch&&!streamAbort&&!needsResync){setBusy(false);renderReplyActions();renderTurnPrompt();$('#input').focus()}}};
if($('#stop'))$('#stop').onclick=()=>{if(!busy||!streamAbort)return;$('#stop').disabled=true;streamAbort.userStopped=true;streamAbort.abort()};
$('#messages').addEventListener('scroll',()=>{let box=$('#messages');stickToBottom=distanceFromBottom()<48;updateScrollBottomBtn();if(box&&box.scrollTop<220&&chatHasMore&&!loadingOlder)loadOlderMessages(viewEpoch,0)},{passive:true});
$('#scroll-bottom-btn').onclick=()=>scrollToBottom(true);
document.addEventListener('visibilitychange',async()=>{if(document.visibilityState!=='visible'||!current||currentIsDraft)return;if(needsResync){openChat(current,true);return}if(!busy){try{let id=current,d=await api('/api/chats/'+id+'?limit=1');if(current!==id||busy)return;let lastRow=[...$('#messages').querySelectorAll('.bubble-row')].at(-1),latest=d.messages?.at(-1);let domId=lastRow?.dataset.messageId?Number(lastRow.dataset.messageId):null,domText=lastRow?getStoryText(lastRow.querySelector('.bubble')):'';if(d.activeJob||(latest?.id??null)!==domId||(latest?.content??'')!==domText)openChat(id,true)}catch{}}});
function resizeComposer(){let input=$('#input');input.style.height='auto';input.style.height=input.scrollHeight+'px'}
$('#input').addEventListener('input',()=>{resizeComposer();if($('#status').textContent==='생성을 중지했어요.')$('#status').textContent=''});window.addEventListener('resize',resizeComposer);
const resetMobileViewport=()=>{if(window.scrollY||window.scrollX)window.scrollTo(0,0)};
$('#input').addEventListener('blur',()=>setTimeout(resetMobileViewport,60));
if(window.visualViewport)window.visualViewport.addEventListener('resize',()=>{if(document.activeElement!==$('#input'))resetMobileViewport()});
$('#input').onkeydown=e=>{if(e.key==='Enter'&&!e.shiftKey&&!e.isComposing){e.preventDefault();$('#form').requestSubmit()}};
if('serviceWorker' in navigator)navigator.serviceWorker.register('/sw.js').catch(()=>{});
start().catch(e=>$('#login-status').textContent=e.message);
