// This file is served only after the server verifies the administrator session.
(()=>{
 let panelOpen=false,panelEpoch=0,panelDetail=null,panelCharacters=[];
 let link=document.createElement('link');link.rel='stylesheet';link.href='/api/admin/ui.css';document.head.append(link);
 let toggleBtn=document.createElement('button');toggleBtn.id='panel-toggle';toggleBtn.type='button';toggleBtn.className='sidebutton';toggleBtn.textContent='관리자';
 document.querySelector('#app .sidebar-bottom')?.prepend(toggleBtn);

 let shell=document.createElement('div');shell.id='panel-shell';shell.className='shell hidden';
 shell.innerHTML='<aside class="sidebar" id="panel-sidebar"><div class="section-label"><span>관리자</span> <span>USERS</span></div><nav id="panel-users" class="chats"></nav><div class="sidebar-bottom"><button id="panel-back" type="button" class="sidebutton">내 이야기로 돌아가기</button></div></aside><button id="panel-backdrop" class="sidebar-backdrop" type="button" aria-label="메뉴 닫기" hidden></button><main class="main"><header><button id="panel-menu" class="icon-button mobile" type="button" aria-label="메뉴" aria-expanded="false">☰</button><div class="chat-heading"><span class="tiny-avatar" id="panel-avatar"></span><div><strong id="panel-name">관리자</strong><small id="panel-sub">사용자를 선택해 대화를 확인하세요</small></div></div><button id="panel-info-open" class="outline hidden" type="button">설정 보기</button></header><section id="panel-messages" class="messages"></section><button id="panel-scroll-bottom" class="scroll-bottom-btn panel-scroll-bottom hidden" type="button" aria-label="맨 아래로 이동">↓ 맨 아래로</button><div class="panel-readonly">읽기 전용 모드 · 관리자 보기</div></main>';
 let brandClone=document.querySelector('#app .brand')?.cloneNode(true);
 if(brandClone)shell.querySelector('#panel-sidebar').prepend(brandClone);
 document.body.append(shell);

 let dialog=document.createElement('dialog');dialog.id='panel-info';
 dialog.innerHTML='<div class="modal"><div class="modal-header"><h2>스토리 설정</h2><button class="close" id="panel-info-close" type="button" aria-label="닫기">×</button></div><p class="muted">사용자 설정 · 읽기 전용</p><div id="panel-info-content" class="panel-transcript"></div></div>';
 document.body.append(dialog);

 const p$=s=>shell.querySelector(s);
 function updatePanelScrollBtn(){
  let box=p$('#panel-messages'),btn=p$('#panel-scroll-bottom');if(!box||!btn)return;
  let dist=box.scrollHeight-box.scrollTop-box.clientHeight;
  btn.classList.toggle('hidden',!(panelOpen&&panelDetail&&dist>180));
 }
 p$('#panel-messages').addEventListener('scroll',updatePanelScrollBtn,{passive:true});
 p$('#panel-scroll-bottom').onclick=()=>{let box=p$('#panel-messages');if(box)box.scrollTo({top:box.scrollHeight,behavior:'smooth'})};
 function closePanelSidebar(){p$('#panel-sidebar').classList.remove('open');p$('#panel-backdrop').hidden=true;p$('#panel-menu').setAttribute('aria-expanded','false')}
 p$('#panel-menu').onclick=()=>{let open=p$('#panel-sidebar').classList.toggle('open');p$('#panel-backdrop').hidden=!open;p$('#panel-menu').setAttribute('aria-expanded',String(open))};
 p$('#panel-backdrop').onclick=closePanelSidebar;

 function setPanelHeaderAvatar(url,name,useInitial=false,toneIndex=0){
  let old=p$('#panel-avatar');old.replaceChildren();old.classList.remove('avatar-group');delete old.dataset.tone;
  let initial=useInitial?firstInitial(name):'';
  if(url){let img=document.createElement('img');img.src=url;img.alt=(name||'캐릭터')+' 사진';old.append(img)}
  else if(initial){old.dataset.tone=String(toneIndex%5);let txt=document.createElement('span');txt.className='avatar-initial';txt.textContent=initial;old.append(txt)}
  else old.append(defaultAvatarNode());
 }
 function panelSpeakerAvatar(chars,cls='tiny-avatar'){
  let list=(chars||[]).filter(Boolean),multi=panelCharacters.length>=2;
  if(list.length<=1){let c=list[0]||panelCharacters[0]||{};let idx=Math.max(0,panelCharacters.indexOf(c));return avatarElement(c.avatar||'',c.name||'',cls,multi,idx)}
  let el=document.createElement('span');el.className=cls+' avatar-group';
  for(const c of list.slice(0,2)){let idx=Math.max(0,panelCharacters.indexOf(c));el.append(avatarElement(c.avatar||'',c.name||'','avatar-group-item',true,idx))}
  return el;
 }
 function panelChooseSpeakers(text,speaker=''){
  if(speaker&&speaker.includes(',')){
   let names=speaker.split(',').map(s=>s.trim()).filter(Boolean);
   let matched=names.map(n=>panelCharacters.find(c=>c.name&&c.name.trim()===n)).filter(Boolean);
   if(matched.length>=2)return matched;
  }
  if(speaker){let exact=panelCharacters.find(c=>c.name&&c.name.trim()===speaker.trim());if(exact)return [exact]}
  let aliases=panelCharacters.map(c=>{let full=(c.name||'').trim(),short=full.length>=3&&/^[가-힣]+$/.test(full)?full.slice(1):'';return {c,full,short}});
  let shortCounts={};for(const a of aliases)if(a.short)shortCounts[a.short]=(shortCounts[a.short]||0)+1;
  let namesFor=a=>[a.full,...(a.short&&shortCounts[a.short]===1?[a.short]:[])].filter(Boolean);
  let clean=(text||'').trimStart().replace(/^[(\[*"'“‘\s]+/,'');
  for(const a of aliases){for(const n of namesFor(a)){if([n+':',n+'：',n+']',n+'은',n+'는',n+'이',n+'가',n+'의',n+'도',n+'만',n+' '].some(p=>clean.startsWith(p)))return [a.c]}}
  return [panelCharacters[0]||{}];
 }
 function renderPanelMessage(role,text,id,speaker,container){
  let row=document.createElement('div');row.className='bubble-row '+(role==='user'?'user-row':'');row.dataset.role=role;
  if(id!=null)row.dataset.messageId=String(id);
  let bubble=document.createElement('div');bubble.className='bubble '+(role==='user'?'user-story':'story-response');
  if(role==='user'){
   row.append(bubble);setUserText(bubble,text);
  }else{
   let chars=panelChooseSpeakers(text,speaker);
   let sp=speaker||chars.map(c=>c.name).filter(Boolean).join(', ')||'';
   row.dataset.speaker=sp;
   let av=panelSpeakerAvatar(chars,'tiny-avatar');
   row.append(av,bubble);
   let str=String(text??'');
   let isGroup=sp.includes(',')&&panelCharacters.length>=2;
   let segs=panelCharacters.length>=1&&str.trim()?moaSplitSpeakerSegments(str,panelCharacters):null;
   if(isGroup&&segs&&segs.length>=2){
    row.classList.add('is-segmented');
    for(const seg of segs){
     let turn=document.createElement('div');turn.className='story-turn';
     turn.append(panelSpeakerAvatar(seg.speaker?[seg.speaker]:chars,'tiny-avatar'));
     let body=document.createElement('div');body.className='story-turn-body';
     appendStoryParts(body,seg.parts);turn.append(body);bubble.append(turn);
    }
   }else{
    if(isGroup&&segs&&segs.length===1&&segs[0].speaker)av.replaceWith(panelSpeakerAvatar([segs[0].speaker],'tiny-avatar'));
    appendStoryParts(bubble,segs&&segs.length?segs.flatMap(s=>s.parts):moaParseStory(str));
   }
  }
  container.append(row);
 }
 function clearPanelMain(title,subtitle){
  p$('#panel-name').textContent=title;p$('#panel-sub').textContent=subtitle;
  p$('#panel-messages').replaceChildren();
  p$('#panel-scroll-bottom')?.classList.add('hidden');
 }
 function formatPanelSettings(c){
  let chars=c.characters.map(x=>`이름: ${x.name}\n성별: ${x.gender||'미설정'}${x.age?`\n나이: ${x.age}`:''}${x.relationship?`\n나와의 관계: ${x.relationship}`:''}\n캐릭터 설정: ${x.persona}`).join('\n\n');
  return chars+`\n\n내 이름: ${c.userName||'미설정'}\n내 성별: ${c.userGender||'미설정'}${c.userAge?`\n내 나이: ${c.userAge}`:''}${c.relationship?`\n인물 간 관계: ${c.relationship}`:''}\n서술 스타일: ${c.systemPrompt}\n세계관: ${c.worldEnabled?c.worldText:'미설정'}\n기억 노트: ${c.summary||'없음'}`;
 }
 function formatBranchTime(ts){try{return new Date(ts).toLocaleString('ko-KR',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'})}catch{return ''}}
 function renderAdminBranches(anchorId,byAnchor,renderedIds,container,excludeBranchId=null){
  let list=(byAnchor.get(anchorId)||[]).filter(b=>b.id!==excludeBranchId&&!renderedIds.has(b.id));
  if(!list.length)return;
  let bar=document.createElement('div');bar.className='panel-branch-bar';
  let host=document.createElement('div');
  list.forEach((b,idx)=>{
   renderedIds.add(b.id);
   let btn=document.createElement('button');btn.type='button';btn.className='panel-branch-btn';btn.setAttribute('aria-expanded','false');
   let preview=(b.originalText||'').replace(/\s+/g,' ').trim();
   if(preview.length>22)preview=preview.slice(0,22)+'…';
   btn.textContent=`⑂ 분기 ${idx+1} · “${preview}” (${b.messages.length}개)`;
   let thread=document.createElement('div');thread.className='panel-branch-thread hidden';
   let built=false;
   btn.onclick=()=>{
    let open=thread.classList.toggle('hidden');
    btn.setAttribute('aria-expanded',String(!open));
    if(!open&&!built){
     built=true;
     let meta=document.createElement('div');meta.className='panel-branch-meta';
     let heading=document.createElement('span');heading.textContent=`수정 전 분기 ${idx+1} · 사라진 대화 ${b.messages.length}개`;
     let time=document.createElement('small');time.textContent=formatBranchTime(b.created);
     meta.append(heading,time);thread.append(meta);
     for(const bm of b.messages){
      renderPanelMessage(bm.role,bm.content,bm.id,bm.speaker||'',thread);
      renderAdminBranches(bm.id,byAnchor,renderedIds,thread,b.id);
     }
    }
   };
   bar.append(btn);host.append(thread);
  });
  container.append(bar,host);
 }
 async function showPanelChat(c,u,button){
  try{
   let epoch=++panelEpoch,v=await api('/api/admin/chats/'+c.id);
   if(!panelOpen||epoch!==panelEpoch)return;
   panelDetail=v.chat;panelCharacters=v.chat.characters||[];
   setPanelHeaderAvatar(panelCharacters[0]?.avatar||'',panelCharacters[0]?.name,panelCharacters.length>=2,0);
   clearPanelMain(panelCharacters.map(x=>x.name).filter(Boolean).join(' · ')||c.title,`${u.email} · ${c.deleted_at?'삭제된 이야기 · ':c.is_draft?'임시저장 · ':''}읽기 전용`);
   let byAnchor=new Map();for(const b of (v.branches||[])){if(!byAnchor.has(b.anchorMessageId))byAnchor.set(b.anchorMessageId,[]);byAnchor.get(b.anchorMessageId).push(b)}
   let renderedIds=new Set(),box=p$('#panel-messages'),reachableAnchors=new Set([...v.messages.map(m=>m.id),...(v.branches||[]).flatMap(b=>b.messages.map(m=>m.id))]);
   for(let m of v.messages){renderPanelMessage(m.role,m.content,m.id,m.speaker||'',box);renderAdminBranches(m.id,byAnchor,renderedIds,box)}
   let orphans=(v.branches||[]).filter(b=>!renderedIds.has(b.id)&&!reachableAnchors.has(b.anchorMessageId));
   if(orphans.length){
    let sec=document.createElement('div');sec.className='panel-branch-orphan';
    let p=document.createElement('p');p.textContent=`이전 수정 분기 (${orphans.length}개)`;sec.append(p);
    for(const ob of orphans)renderAdminBranches(ob.anchorMessageId,byAnchor,renderedIds,sec);
    box.append(sec);
   }
   if(!v.messages.length&&!(v.branches||[]).length){let p=document.createElement('p');p.className='sidebar-empty';p.textContent='아직 주고받은 메시지가 없어요.';box.append(p)}
   p$('#panel-info-open').classList.remove('hidden');
   for(let node of shell.querySelectorAll('.panel-item-btn'))node.classList.remove('active');
   button.classList.add('active');closePanelSidebar();updatePanelScrollBtn();
  }catch(e){if(panelOpen)clearPanelMain('대화를 불러오지 못했어요',e.message)}
 }
 async function showPanelUsers(){
  let epoch=++panelEpoch,list=p$('#panel-users');list.replaceChildren();
  let loading=document.createElement('p');loading.className='sidebar-empty';loading.textContent='사용자 목록을 불러오는 중이에요.';list.append(loading);
  try{
   let data=await api('/api/admin/users');
   if(!panelOpen||epoch!==panelEpoch)return;
   list.replaceChildren();
   if(!data.users.length){loading.textContent='표시할 사용자 계정이 없습니다.';list.append(loading);return}
   for(let u of data.users){
    let group=document.createElement('section');
    let button=document.createElement('button');button.type='button';button.className='panel-group-btn';button.setAttribute('aria-expanded','false');
    let label=u.isSelf?`${u.email} (내 계정)`:u.email;
    let title=document.createElement('span');title.textContent='▸ '+label;
    let count=document.createElement('span');count.className='panel-caption';count.textContent=`${u.name} · 이야기 ${u.chatCount}개`;
    button.append(title,count);
    let rooms=document.createElement('div');rooms.className='panel-sublist';rooms.hidden=true;
    button.onclick=async()=>{
     if(!rooms.hidden){rooms.hidden=true;title.textContent='▸ '+label;button.setAttribute('aria-expanded','false');return}
     try{
      let d=await api('/api/admin/users/'+encodeURIComponent(u.id)+'/chats');
      if(!panelOpen)return;
      rooms.replaceChildren();
      if(!d.chats.length){let empty=document.createElement('div');empty.className='sidebar-empty';empty.textContent='이야기가 없습니다.';rooms.append(empty)}
      for(let c of d.chats){
       let room=document.createElement('button');room.type='button';room.className='panel-item-btn';
       room.textContent=`${c.character_name||'캐릭터 미설정'} · ${c.title}${c.deleted_at?' · 삭제됨':c.is_draft?' · 임시저장':''}`;
       if(c.deleted_at)room.classList.add('is-archived');
       room.onclick=()=>showPanelChat(c,u,room);
       rooms.append(room);
      }
      rooms.hidden=false;title.textContent='▾ '+label;button.setAttribute('aria-expanded','true');
     }catch(e){rooms.textContent=e.message;rooms.hidden=false}
    };
    group.append(button,rooms);list.append(group);
   }
  }catch(e){if(panelOpen){list.replaceChildren();loading.textContent=e.message;list.append(loading)}}
 }

 toggleBtn.onclick=async()=>{
  closeSidebar();
  panelOpen=true;panelDetail=null;panelCharacters=[];
  $('#app').classList.add('hidden');shell.classList.remove('hidden');
  p$('#panel-info-open').classList.add('hidden');
  setPanelHeaderAvatar('','',false,0);
  clearPanelMain('관리자','사용자를 선택해 대화를 확인하세요');
  await showPanelUsers();
 };
 p$('#panel-back').onclick=()=>{
  panelOpen=false;panelEpoch++;closePanelSidebar();
  shell.classList.add('hidden');$('#app').classList.remove('hidden');
 };
 p$('#panel-info-open').onclick=()=>{if(!panelOpen||!panelDetail)return;dialog.querySelector('#panel-info-content').textContent=formatPanelSettings(panelDetail);dialog.showModal()};
 dialog.querySelector('#panel-info-close').onclick=()=>dialog.close();
})();
