/* Preserve the original text separately; classify only for display. */
globalThis.moaParseStory=function(text){
 text=String(text??'');let parts=[],plain='',i=0;
 const hasQuotes=/["“「]/.test(text.replace(/\[속마음\s*[:：][\s\S]*?(?:\]|$)/g,''));
 function push(kind,value){for(let part of value.split(/\n\s*\n/)){part=part.trim();if(part)parts.push({kind,text:part})}}
 function flush(){if(plain){let kind=hasQuotes&&/(?:다|였다|했다|했다는|된다|있다)[.!…]?\s*$/.test(plain.trim())?'narration':'dialogue';push(kind,plain);plain=''}}
 function stripThought(value){let inner=value.trim();if((inner.startsWith('‘')&&inner.endsWith('’'))||(inner.startsWith("'")&&inner.endsWith("'"))||(inner.startsWith('“')&&inner.endsWith('”'))||(inner.startsWith('"')&&inner.endsWith('"')))return inner.slice(1,-1);return inner}
 function pushNarration(value){let match=value.match(/^\s*속마음\s*[:：]\s*([\s\S]*)$/);if(match)push('thought',stripThought(match[1]));else push('narration',value)}
 while(i<text.length){
  let ch=text[i],quoteEnd=ch==='"'?'"':ch==='“'?'”':ch==='「'?'」':null;
  const thought=text.slice(i).match(/^\[속마음\s*[:：]\s*/);
  if(thought){flush();let start=i+thought[0].length,j=text.indexOf(']',start);let inner=stripThought(text.slice(start,j<0?text.length:j));push('thought',inner);i=j<0?text.length:j+1;continue}
  if(ch==='('){flush();let paraBreak=text.indexOf('\n\n',i+1),limit=paraBreak<0?text.length:paraBreak,depth=1,j=i+1;while(j<limit&&depth){if(text[j]==='(')depth++;else if(text[j]===')')depth--;j++}pushNarration(text.slice(i+1,depth?j:j-1));i=j;continue}
  if(text.startsWith('**',i)){flush();let paraBreak=text.indexOf('\n\n',i+2),j=text.indexOf('**',i+2);if(j<0||(paraBreak>=0&&j>paraBreak)){let end=paraBreak<0?text.length:paraBreak;pushNarration(text.slice(i+2,end));i=end}else{pushNarration(text.slice(i+2,j));i=j+2}continue}
  if(quoteEnd){flush();let paraBreak=text.indexOf('\n\n',i+1),j=text.indexOf(quoteEnd,i+1);if(j<0||(paraBreak>=0&&j>paraBreak)){let end=paraBreak<0?text.length:paraBreak;push('dialogue',text.slice(i+1,end));i=end}else{push('dialogue',text.slice(i+1,j));i=j+1}continue}
  plain+=ch;i++;
 }
 flush();return parts;
};
globalThis.moaParseUserMessage=function(text){
 text=String(text??'');let parts=[],plain='',i=0;
 function flush(){let v=plain.trim();if(v)parts.push({kind:'dialogue',text:v});plain=''}
 while(i<text.length){
  if(text.startsWith('**',i)){
   let j=text.indexOf('**',i+2);
   if(j>i+2){let inner=text.slice(i+2,j).trim();if(inner){flush();parts.push({kind:'action',text:inner});i=j+2;continue}}
  }else if(text[i]==='*'){
   let j=text.indexOf('*',i+1);
   if(j>i+1){let inner=text.slice(i+1,j).trim();if(inner){flush();parts.push({kind:'action',text:inner});i=j+1;continue}}
  }
  plain+=text[i];i++;
 }
 flush();
 return parts.length?parts:(text.trim()?[{kind:'dialogue',text:text.trim()}]:[]);
};
globalThis.moaSplitSpeakerSegments=function(text,characters){
 const list=(characters||[]).filter(c=>c&&c.name&&c.name.trim());
 let raw=String(text??'');
 if(!raw.trim()||!list.length)return [];
 const esc=s=>s.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
 const aliases=list.map(c=>{let full=c.name.trim(),short=full.length>=3&&/^[가-힣]+$/.test(full)?full.slice(1):'';return {c,full,short}});
 const shortCounts={};for(const a of aliases)if(a.short)shortCounts[a.short]=(shortCounts[a.short]||0)+1;
 const nameEntries=[];
 for(const a of aliases){
  nameEntries.push({c:a.c,n:a.full});
  if(a.short&&shortCounts[a.short]===1)nameEntries.push({c:a.c,n:a.short});
 }
 nameEntries.sort((a,b)=>b.n.length-a.n.length);
 // Normalize inline/bolded speaker tags like "**[이름]**" or "안녕! [이름]" onto their own lines so they are always parsed and stripped cleanly.
 const bracketNames=nameEntries.map(e=>esc(e.n)).join('|');
 if(bracketNames){
  raw=raw.replace(new RegExp('\\*\\*\\s*\\[\\s*('+bracketNames+')\\s*\\]\\s*\\*\\*','g'),'\n[$1]\n');
  raw=raw.replace(new RegExp('([^\\n])\\s*(\\[\\s*(?:'+bracketNames+')\\s*\\])','g'),'$1\n\n$2\n');
 }
 // Hide incomplete trailing speaker marker like "[박민" while streaming so it never flickers.
 let tailBracket=raw.match(/(?:^|\n)\[([^\]\n]*)$/);
 if(tailBracket){
  let partial=tailBracket[1].trim();
  if(!partial||nameEntries.some(e=>e.n.startsWith(partial))){
   raw=raw.slice(0,raw.length-tailBracket[0].length+(tailBracket[0].startsWith('\n')?1:0));
  }
 }
 const parts=globalThis.moaParseStory(raw);
 if(!parts.length)return [];
 function matchLabelPrefix(str){
  let s=str.trim();
  for(const e of nameEntries){
   let re=new RegExp('^(?:\\[\\s*'+esc(e.n)+'\\s*\\]\\s*[:：]?|'+esc(e.n)+'\\s*[:：])\\s*([\\s\\S]*)$');
   let m=s.match(re);
   if(m)return {c:e.c,rest:m[1].trim()};
  }
  return null;
 }
 function matchNarrationSpeaker(str){
  // Prioritize grammatical subject particles (은/는/이/가) over possessives (의).
  // When multiple subjects appear (e.g. "(A가 달려들자 B가 피한다)"), the LAST subject is the main-clause actor about to speak.
  for(const suffix of ['(?:은|는|이|가)','(?:의|도|만|\\s|[:：])']){
   let best=null,bestPos=-1;
   for(const e of nameEntries){
    let re=new RegExp(esc(e.n)+suffix,'g');
    for(const m of str.matchAll(re)){
     if(m.index>bestPos){bestPos=m.index;best=e.c}
    }
   }
   if(best)return best;
  }
  return null;
 }
 let expanded=[];
 for(const p of parts){
  if(p.kind==='dialogue'&&p.text.includes('\n')){
   for(const line of p.text.split('\n')){
    let t=line.trim();
    if(!t)continue;
    if(matchLabelPrefix(t)){expanded.push({kind:'dialogue',text:t});}
    else if(expanded.length&&expanded.at(-1).kind==='dialogue'&&!matchLabelPrefix(expanded.at(-1).text)){expanded.at(-1).text+='\n'+t;}
    else{expanded.push({kind:'dialogue',text:t});}
   }
  }else expanded.push({kind:p.kind,text:p.text});
 }
 let segments=[],lockedByTag=false;
 for(const rawPart of expanded){
  let part={kind:rawPart.kind,text:rawPart.text},detected=null,drop=false;
  if(part.kind==='dialogue'){
   let lbl=matchLabelPrefix(part.text);
   if(lbl){detected=lbl.c;lockedByTag=true;if(lbl.rest)part.text=lbl.rest;else drop=true}
   else lockedByTag=false;
  }else if(part.kind==='narration'){
   let lbl=matchLabelPrefix(part.text);
   if(lbl){detected=lbl.c;lockedByTag=true;if(lbl.rest)part.text=lbl.rest;else drop=true}
   else if(!lockedByTag)detected=matchNarrationSpeaker(part.text);
  }
  if(detected){
   if(!segments.length)segments.push({speaker:detected,parts:[]});
   else if(segments.at(-1).speaker===null)segments.at(-1).speaker=detected;
   else if(segments.at(-1).speaker!==detected)segments.push({speaker:detected,parts:[]});
  }else if(!segments.length){
   segments.push({speaker:null,parts:[]});
  }
  if(!drop){
   segments.at(-1).parts.push(part);
   if(part.kind==='dialogue'&&!matchLabelPrefix(rawPart.text))lockedByTag=false;
  }
 }
 return segments.filter((s,i)=>s.parts.length>0||i===segments.length-1);
};
