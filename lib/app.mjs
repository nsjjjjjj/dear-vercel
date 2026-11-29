import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import {
  MODERATION_OUTPUT_MSG,
  PUBLIC_SAFETY_SYSTEM_RULE,
  checkModerationInput,
  checkModerationOutput,
  validateSettingsModeration,
} from './moderation.mjs';
import { createLlmRouter, createThinkFilter } from './llm.mjs';

const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export const defaultSystemPrompt = '웹소설처럼 자연스럽고 생생하게 이어간다. 대사는 캐릭터 성격이 묻어나는 실제 한국어 구어체로 쓰고, 직전 말과 행동에 감정적으로 반응한다. 표정·시선·손짓·호흡과 공간의 공기는 소괄호 안에 3인칭 현재형 평서체로 2~3문장 정도 감각적으로 묘사한다. 설명하려 들지 말고 행동으로 감정을 보여주며, 번역투나 같은 표현·감정어 반복을 피한다. 장면이 살아 숨 쉬듯 자연스럽게 이어가고 사용자가 답할 여지를 남긴다.';

const CLOUD_BUDGET = {
  keepRecent: 12,
  bgPriorLimit: 7000,
  bgTotalLimit: 11500,
  syncPriorLimit: 10500,
  syncTotalLimit: 15000,
  maxRequestChars: 24000,
  singleOut: 950,
  groupOut: 1250,
};

const CSP_HEADER = "default-src 'self'; script-src 'self' https://accounts.google.com; frame-src https://accounts.google.com; connect-src 'self' https://accounts.google.com; style-src 'self' https://accounts.google.com https://fonts.googleapis.com https://cdn.jsdelivr.net; font-src 'self' https://fonts.gstatic.com https://cdn.jsdelivr.net; img-src 'self' data: blob: https://*.googleusercontent.com; base-uri 'none'; frame-ancestors 'none'";

function getCharacters(chat) {
  try {
    const parsed = JSON.parse(chat.characters || '[]');
    if (Array.isArray(parsed) && parsed.length) return parsed;
  } catch {}
  return chat.character_name || chat.persona
    ? [{ name: chat.character_name, persona: chat.persona, gender: '' }]
    : [{ name: '', persona: '', gender: '' }];
}

function inferSpeaker(text, characters) {
  const list = (characters || []).filter(c => c?.name?.trim());
  if (!list.length) return '';
  if (list.length === 1) return list[0].name.trim();
  const aliases = list.map(c => {
    const full = c.name.trim();
    const short = full.length >= 3 && /^[가-힣]+$/.test(full) ? full.slice(1) : '';
    return { full, short };
  });
  const shortCounts = {};
  for (const a of aliases) if (a.short) shortCounts[a.short] = (shortCounts[a.short] || 0) + 1;
  const namesFor = a => [a.full, ...(a.short && shortCounts[a.short] === 1 ? [a.short] : [])].filter(Boolean);
  const clean = (text || '').trimStart().replace(/^[(\[*"'“‘\s]+/, '');
  for (const a of aliases) {
    for (const n of namesFor(a)) {
      if ([n + ':', n + '：', n + ']', n + '은', n + '는', n + '이', n + '가', n + '의', n + '도', n + '만', n + ' '].some(p => clean.startsWith(p))) {
        return a.full;
      }
    }
  }
  const narr = [...(text || '').matchAll(/\(([^)]+)\)/g)].map(m => m[1]).join(' ');
  if (narr) {
    let best = '', bestPos = Infinity;
    for (const a of aliases) {
      for (const n of namesFor(a)) {
        const m = narr.match(new RegExp(n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?:은|는|이|가|의|도|만|\\s)'));
        if (m && m.index < bestPos) { bestPos = m.index; best = a.full; }
      }
    }
    if (best) return best;
  }
  return '';
}

function chatSettings(chat) {
  return {
    characterName: chat.character_name,
    persona: chat.persona,
    characters: getCharacters(chat),
    userName: chat.user_name || '',
    userGender: chat.user_gender || '',
    userAge: chat.user_age || '',
    systemPrompt: chat.system_prompt ?? defaultSystemPrompt,
    worldEnabled: !!chat.world_enabled,
    worldText: chat.world_text || '',
    summary: chat.summary || '',
    firstMessage: chat.first_message || '',
    openingScene: chat.opening_scene || '',
    relationship: chat.relationship || '',
    pinnedMemory: chat.pinned_memory || '',
  };
}

function validAvatar(v) {
  if (v == null || v === '') return true;
  if (typeof v !== 'string' || v.length > 120000 || !/^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/.test(v)) return false;
  const b = Buffer.from(v.slice(23), 'base64');
  return b.length >= 4 && b[0] === 0xff && b[1] === 0xd8 && b[b.length - 2] === 0xff && b[b.length - 1] === 0xd9;
}

function validDraft(v) {
  if (
    !v ||
    ['firstMessage', 'openingScene', 'relationship', 'pinnedMemory'].some(k => v[k] != null && (typeof v[k] !== 'string' || v[k].length > 3000)) ||
    !Array.isArray(v.characters) || v.characters.length < 1 || v.characters.length > 5 ||
    typeof v.userName !== 'string' || v.userName.length > 50 ||
    !['', '여성', '남성'].includes(v.userGender) ||
    (v.userAge != null && (typeof v.userAge !== 'string' || v.userAge.length > 30)) ||
    typeof v.worldEnabled !== 'boolean' ||
    typeof v.worldText !== 'string' || v.worldText.length > 4000 ||
    typeof v.systemPrompt !== 'string' || v.systemPrompt.length > 3000 ||
    typeof v.summary !== 'string' || v.summary.length > 3000
  ) return false;
  return v.characters.every(c => {
    if (
      !c || typeof c.name !== 'string' || c.name.length > 50 ||
      typeof c.persona !== 'string' || c.persona.length > 4000 ||
      !['', '여성', '남성'].includes(c.gender) ||
      (c.age != null && (typeof c.age !== 'string' || c.age.length > 30)) ||
      typeof c.avatar !== 'string' || !validAvatar(c.avatar) ||
      (c.active != null && typeof c.active !== 'boolean') ||
      (c.relationship != null && (typeof c.relationship !== 'string' || c.relationship.length > 2000))
    ) return false;
    if (c.templateRange != null && (!Number.isInteger(c.templateRange.start) || !Number.isInteger(c.templateRange.end) || c.templateRange.start < 0 || c.templateRange.end > c.persona.length || c.templateRange.start >= c.templateRange.end)) return false;
    return true;
  });
}

function staticChars(chat, expanded = null) {
  const chars = expanded || getCharacters(chat);
  return (
    chars.reduce((n, c) => n + (c.name || '').length + (c.persona || '').length + (c.relationship || '').length, 0) +
    (chat.world_enabled ? (chat.world_text || '').length : 0) +
    (chat.relationship || '').length +
    (chat.opening_scene || '').length +
    (chat.pinned_memory || '').length +
    (chat.summary || '').length
  );
}

function buildModelPrior(rows, multiChar = false, rawId = null) {
  const out = [];
  for (const m of rows) {
    let raw = m.content;
    let tagged = false;
    if (multiChar && m.role === 'assistant' && m.speaker && m.id !== rawId && !raw.trimStart().startsWith('[' + m.speaker + ']')) {
      raw = `[${m.speaker}]\n${raw}`;
      tagged = true;
    }
    const label = m.role === 'assistant' && m.speaker && !tagged ? `${m.speaker}: ${raw}` : raw;
    if (out.length && out.at(-1).role === m.role) {
      const prev = out.at(-1);
      if (!prev._tagged && prev.role === 'assistant' && prev._speaker) {
        prev.content = `${prev._speaker}: ${prev.content}`;
        prev._tagged = true;
      }
      prev.content += '\n\n' + label;
    } else {
      out.push({ role: m.role, content: raw, _speaker: m.speaker || '', _tagged: tagged });
    }
  }
  return out.map(({ role, content }) => ({ role, content }));
}

export function createApp({ db, env = process.env, waitUntil = null, rootDir = pkgRoot, streamTimeouts = { first: 15000, idle: 12000, total: 45000 } }) {
  const config = {
    authMode: 'google',
    clientId: env.GOOGLE_CLIENT_ID || '',
    adminEmail: (env.ADMIN_EMAIL || '').toLowerCase(),
    singleUserOnly: env.SINGLE_USER_ONLY === '1',
    origin: (env.APP_ORIGIN || '').replace(/\/+$/, ''),
    cookieName: env.SESSION_COOKIE_NAME || 'pub_session',
  };
  const extraOrigins = new Set([
    ...(config.origin ? [config.origin] : []),
    ...(env.APP_EXTRA_ORIGINS || '').split(',').map(x => x.trim().replace(/\/+$/, '')).filter(Boolean),
    ...(env.VERCEL_URL ? [`https://${env.VERCEL_URL}`] : []),
  ]);

  const llm = createLlmRouter(env);
  const fileCache = new Map();

  function getFile(relPath) {
    const full = path.join(rootDir, relPath);
    const hit = fileCache.get(full);
    if (hit) return hit;
    const raw = readFileSync(full);
    const ver = createHash('sha1').update(raw).digest('base64url').slice(0, 12);
    const entry = { raw, gzip: gzipSync(raw), ver, etag: '"' + ver + '"' };
    fileCache.set(full, entry);
    return entry;
  }

  function requestOrigin(req) {
    const proto = (req.headers['x-forwarded-proto'] || (config.origin.startsWith('https:') ? 'https' : 'http')).split(',')[0].trim();
    const host = (req.headers['x-forwarded-host'] || req.headers.host || 'localhost').split(',')[0].trim();
    return `${proto}://${host}`;
  }

  function isHttps(req) {
    return requestOrigin(req).startsWith('https:') || config.origin.startsWith('https:');
  }

  function checkOrigin(req) {
    const origin = req.headers.origin;
    if (!origin) return false;
    return extraOrigins.has(origin) || origin === requestOrigin(req);
  }

  function acceptsGzip(req) { return /\bgzip\b/i.test(req.headers['accept-encoding'] || ''); }
  function isAdmin(user) { return Boolean(user && config.adminEmail && user.email.toLowerCase() === config.adminEmail); }

  function cookieHeader(req, token, age) {
    return `${config.cookieName}=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${age}${isHttps(req) ? '; Secure' : ''}`;
  }

  function getSessionToken(req) {
    const prefix = config.cookieName + '=';
    const hit = (req.headers.cookie || '').split(';').map(v => v.trim()).find(v => v.startsWith(prefix));
    return hit ? hit.slice(prefix.length) : '';
  }

  async function session(req) {
    const token = getSessionToken(req);
    if (!token) return null;
    const user = await db.one(
      'SELECT users.* FROM sessions JOIN users ON users.id = sessions.user_id WHERE sessions.token = $1 AND sessions.expires > $2',
      [token, Date.now()]
    );
    if (user && config.singleUserOnly && config.adminEmail && user.email.toLowerCase() !== config.adminEmail) return null;
    return user;
  }

  function json(res, status, value) {
    let payload = Buffer.from(JSON.stringify(value));
    const headers = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
    if (payload.length > 1024 && res._gzip) {
      payload = gzipSync(payload);
      headers['Content-Encoding'] = 'gzip';
      headers.Vary = 'Accept-Encoding';
    }
    headers['Content-Length'] = payload.length;
    res.writeHead(status, headers);
    res.end(payload);
  }

  async function readJsonBody(req) {
    if (req.body !== undefined) {
      if (typeof req.body === 'string') return JSON.parse(req.body || '{}');
      if (Buffer.isBuffer(req.body)) return JSON.parse(req.body.toString('utf8') || '{}');
      if (typeof req.body === 'object' && req.body !== null) return req.body;
    }
    return new Promise((resolve, reject) => {
      let data = '';
      req.on('data', c => {
        data += c;
        if (data.length > 2000000) { reject(Error('요청이 너무 큽니다')); req.destroy(); }
      });
      req.on('end', () => {
        try { resolve(JSON.parse(data || '{}')); } catch { reject(Error('잘못된 요청')); }
      });
      req.on('error', reject);
    });
  }

  function sendSse(res, event, data) {
    if (!res.destroyed && !res.writableEnded) {
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    }
  }

  async function buildSystemPrompt(chat, allExpanded, summary, activeNames = '') {
    const hasAnyAge = !!chat.user_age || allExpanded.some(c => !!c.age);
    const ageRule = hasAnyAge
      ? ' 나이 반영: 설정된 캐릭터들과 사용자의 나이·나이 차이를 말투(존댓말·반말·호칭), 태도, 성숙도, 경험 차이에 자연스럽게 반영한다(단, 별도로 지정된 관계·말투 설정이 우선한다).'
      : '';
    const characterBlock = allExpanded
      .map((c, i) => {
        const meta = [c.gender ? `성별: ${c.gender}` : '', c.age ? `나이: ${c.age}` : ''].filter(Boolean).join(', ');
        return `캐릭터 ${i + 1}: ${c.name}${meta ? ` (${meta})` : ''}\n성격 및 설정:\n${c.persona}${c.relationship ? `\n사용자와의 관계:\n${c.relationship}` : ''}`;
      })
      .join('\n\n');

    const system = `${chat.system_prompt ?? defaultSystemPrompt}${chat.relationship ? `\n\n${allExpanded.length > 1 ? '캐릭터들 간의 관계' : '사용자와 캐릭터의 관계'}:\n${chat.relationship}` : ''}${chat.opening_scene ? `\n\n시작 상황:\n${chat.opening_scene}` : ''}${chat.pinned_memory ? `\n\n항상 기억할 고정 설정 (자동 요약보다 우선):\n${chat.pinned_memory}` : ''}\n\n대화 출력 규칙: 사용자와 한 차례씩 주고받는 롤플레이다. 현재 차례의 캐릭터 말·행동만 쓰고, 사용자의 대사를 반복하거나 사용자의 다음 대사, 행동, 감정, 속마음을 대신 쓰지 않는다. 대사는 평소 말투로 일반 텍스트에, 행동·표정·상황은 (소괄호) 안 3인칭 웹소설 문체와 현재형 평서체(예: “~한다”)로 두세 문장 정도 자연스럽게 섞어 쓴다. 출력에 **별표**를 쓰지 않는다. 단조로움과 표현 반복 금지: 직전 턴들에서 이미 쓴 신체 동작·비유·어미·문장 시작 패턴·상투적 클리셰(예: ‘입꼬리를 올린다’, ‘미간을 찌푸린다’, ‘고개를 끄덕인다’, ‘한숨을 내쉰다’, ‘살짝 웃는다’ 등)를 되풀이하지 않는다. 매 턴 ‘묘사→맞장구→질문’ 같은 똑같은 템플릿을 답습하지 말고, 때로는 대사부터 치고 들어가거나, 짧은 침묵·농담·돌발 행동·주변 소품이나 환경 변화·의외의 화제 전환 등으로 리듬과 감각을 다채롭게 변주한다. 사용자 이름이나 애칭에 부르는 조사(‘-아/-야’)를 붙인 호칭(예: ‘준아’, ‘민지야’)은 상대를 직접 부를 때만 쓰고, 문장 속 주어나 서술에서 ‘~아는/~아를/~아의’처럼 이름 원형으로 쓰지 않는다.\n\n장면 진행: 사용자의 *별표*나 **별표 두 개로 감싼 내용**(별표가 없어도 행동·상황 묘사 문장)은 실제 일어난 행동으로 받아들인다. 캐릭터 이름을 붙여 묘사한 행동은 이미 그 행동을 한 것으로 이어 쓰고 부정하지 않는다. 이미 확정된 승패·결과, 누가 어떤 행동을 했는지(행동 주체), 인물들의 현재 위치와 자세를 임의로 뒤집거나 서로 바꾸지 않는다. 각 캐릭터는 독립된 인물이며 미설정 성별·나이는 임의로 가정하지 않는다.${ageRule}\n\n${characterBlock}${chat.user_name ? `\n\n사용자 이름: ${chat.user_name}` : ''}${chat.user_gender ? `\n사용자 성별: ${chat.user_gender}` : ''}${chat.user_age ? `\n사용자 나이: ${chat.user_age}` : ''}${chat.world_enabled && chat.world_text ? `\n\n세계관 및 배경:\n${chat.world_text}` : ''}`;

    const fixedFormat = '고정 출력 형식: 대사는 일반 텍스트로 쓰고 단독 대화에서는 대사 앞에 "이름:" 같은 이름표·콜론을 붙이지 않는다. 행동·표정·상황은 (소괄호) 안에 3인칭 관찰자 시점의 현재형 해라체 평서문(예: “(민지가 웃는다.)”, “(고개를 돌린다.)”)으로만 쓰고, 소괄호 서술에는 절대 “~합니다”, “~입니다”, “~해요”, “~네요” 같은 존댓말·설명체를 쓰지 않는다. 캐릭터가 겉으로 말하지 못하는 감정·망설임·솔직한 본심이 있을 때는 대화 흐름에 맞춰 2~3턴에 한 번 정도 별도 줄에 반드시 [속마음: 짧은 속마음] 형식으로 자연스럽게 덧붙인다(소괄호 서술 안에 \'속으로 생각한다\' 식으로 풀지 말고, 매 턴 억지로 남발하지도 않는다). 별표 표기는 쓰지 않는다.';

    let sharedGroupMemory = '';
    if (chat.parent_chat_id) {
      const parent = await db.one('SELECT * FROM chats WHERE id = $1 AND user_id = $2 AND deleted_at IS NULL', [chat.parent_chat_id, chat.user_id]);
      if (parent) {
        const pChars = getCharacters(parent);
        const others = pChars.map(c => (c.name || '').trim()).filter(n => n && n !== (chat.private_character || activeNames));
        const pRecent = (await db.query('SELECT role,content,speaker FROM messages WHERE chat_id = $1 AND id > $2 ORDER BY id DESC LIMIT 5', [parent.id, parent.summary_until])).reverse();
        let snippet = '';
        const budgetLeft = 950;
        for (const pm of pRecent) {
          const who = pm.role === 'user' ? (parent.user_name || chat.user_name || '사용자') : (pm.speaker || parent.character_name || '캐릭터');
          const line = `${who}: ${pm.content.replace(/\s+/g, ' ').trim().slice(0, 200)}`;
          if (snippet.length + line.length > budgetLeft) break;
          snippet += (snippet ? '\n' : '') + line;
        }
        const parts = [`이 대화는 단체 대화방(${parent.title})에서 이어지는 ${activeNames}와 사용자의 1:1 개인 대화다. 아래 단체방의 사건·관계·감정을 자연스럽게 기억하고 이어가되, 이 개인 대화에서 나누는 내용은 다른 인물들(${others.join(', ') || '단체방의 다른 인물'})이 전혀 알지 못한다는 점을 인지한다.`];
        if (parent.relationship) parts.push(`단체방 인물 관계:\n${parent.relationship.slice(0, 350)}`);
        if (parent.summary) parts.push(`단체방 이전 요약:\n${parent.summary.slice(0, 600)}`);
        if (snippet) parts.push(`단체방 최근 대화:\n${snippet}`);
        sharedGroupMemory = '\n\n[함께 있는 단체 대화방의 기억 (참고용)]\n' + parts.join('\n\n');
      }
    }

    return system + sharedGroupMemory + (summary ? `\n\n이전 대화에서 정리한 기억 (틀릴 수 있으므로 현재 대화가 우선):\n${summary}` : '') + '\n\n' + fixedFormat + '\n\n' + PUBLIC_SAFETY_SYSTEM_RULE;
  }

  function scheduleBackgroundSummary(chatId) {
    const task = (async () => {
      const fresh = await db.one('SELECT * FROM chats WHERE id = $1 AND deleted_at IS NULL', [chatId]);
      if (!fresh) return;
      const prior = await db.query('SELECT * FROM messages WHERE chat_id = $1 AND id > $2 ORDER BY id', [chatId, fresh.summary_until]);
      const priorLen = prior.reduce((n, m) => n + m.content.length, 0);
      if (prior.length <= 4 || (priorLen <= CLOUD_BUDGET.bgPriorLimit && staticChars(fresh) + priorLen <= CLOUD_BUDGET.bgTotalLimit)) return;
      const keep = Math.min(CLOUD_BUDGET.keepRecent, Math.max(4, prior.length - 4));
      const older = [];
      let size = 0;
      for (const m of prior.slice(0, -keep)) {
        if (older.length && size + m.content.length > 3600) break;
        older.push(m);
        size += m.content.length;
      }
      if (!older.length) return;
      const latest = older.at(-1);
      const next = await llm.summarizeChunk(fresh.summary, older, AbortSignal.timeout(25000));
      if (!next) return;
      await db.run('UPDATE chats SET summary = $1, summary_until = $2 WHERE id = $3 AND summary_until = $4', [next, latest.id, chatId, fresh.summary_until]);
    })().catch(() => {});

    if (typeof waitUntil === 'function') {
      try { waitUntil(task); } catch {}
    }
  }

  async function streamChatTurn(req, res, chat, { text, regenerate, continuationId, interject }) {
    const abortAc = new AbortController();
    const deadline = Date.now() + streamTimeouts.total;
    const deadlineSignal = AbortSignal.timeout(streamTimeouts.total);
    const requestSignal = AbortSignal.any([abortAc.signal, deadlineSignal]);
    let modelAttempt = 0;
    const logAttempt = (model, elapsed) => console.log(`[chat-model] model=${model} elapsed_ms=${elapsed} attempt=${++modelAttempt}`);
    const onClose = () => { if (!res.writableEnded) abortAc.abort(); };
    req.on('close', onClose);
    res.on('close', onClose);

    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      'X-Accel-Buffering': 'no',
    });

    const heartbeat = setInterval(() => {
      if (!res.destroyed && !res.writableEnded) res.write(':\n\n');
    }, 10000);

    try {
      const characters = getCharacters(chat);
      const allExpanded = characters.map(c => ({
        ...c,
        persona: c.persona.replaceAll('{{user}}', chat.user_name || '사용자'),
        relationship: (c.relationship || '').replaceAll('{{user}}', chat.user_name || '사용자'),
      }));
      let all = await db.query('SELECT * FROM messages WHERE chat_id = $1 ORDER BY id', [chat.id]);
      let replacement = null;
      let lockedSpeaker = '';
      const insertAssistantOnly = interject;

      if (continuationId !== null) {
        const last = all.at(-1);
        if (!last || last.id !== continuationId || last.role !== 'assistant' || last.id <= chat.summary_until) {
          throw Error('마지막 답변을 확인한 뒤 다시 시도해 주세요.');
        }
        if (last.content.length >= 6000) throw Error('답변이 너무 길어요. 다음 메시지로 이어가 주세요.');
        replacement = { id: last.id, original: last.content, continuation: true };
        lockedSpeaker = last.speaker || inferSpeaker(last.content, characters);
        text = '직전 상황에서 제자리걸음하거나 같은 공방·말다툼을 반복하지 말고, 이야기를 한 단계 확실히 진전시켜 이어 써 주세요. 대립이나 갈등 중이라면 전환점이나 결과가 나도록 진행하고, 일상 장면이라면 새로운 행동·사건·감정 변화가 일어나게 쓰세요. 이미 쓴 내용이나 사용자 대사는 반복하지 말고 캐릭터의 말과 행동만 작성하세요.';
      } else if (regenerate) {
        const last = all.at(-1);
        const previous = all.at(-2);
        if (!last || last.role !== 'assistant' || !previous || !['user', 'assistant'].includes(previous.role) || last.id <= chat.summary_until) {
          throw Error('마지막 답변을 다시 생성할 수 없어요.');
        }
        lockedSpeaker = last.speaker || inferSpeaker(last.content, characters);
        if (previous.role === 'user') {
          replacement = { id: last.id, userId: previous.id };
          text = previous.content;
          all = all.slice(0, -2);
        } else {
          replacement = { id: last.id };
          interject = true;
          all = all.slice(0, -1);
        }
      } else if (interject) {
        if (!all.length) throw Error('이어갈 이전 대화가 없어요.');
        if (all.at(-1).role === 'user') {
          text = all.pop().content;
          interject = false;
        }
      }

      let activeChars = allExpanded.filter(c => c.active !== false);
      let inactiveChars = allExpanded.filter(c => c.active === false);
      if (lockedSpeaker) {
        const lockedNames = lockedSpeaker.split(',').map(s => s.trim()).filter(Boolean);
        const matchedIdx = allExpanded.map((c, i) => lockedNames.includes(c.name) ? i : -1).filter(i => i >= 0);
        if (matchedIdx.length) {
          const matchedSet = new Set(matchedIdx);
          activeChars = matchedIdx.map(i => allExpanded[i]);
          inactiveChars = allExpanded.filter((_, i) => !matchedSet.has(i));
          if (continuationId !== null && characters.some((c, i) => (c.active !== false) !== matchedSet.has(i))) {
            const synced = characters.map((c, i) => ({ ...c, active: matchedSet.has(i) }));
            await db.run('UPDATE chats SET characters = $1 WHERE id = $2', [JSON.stringify(synced), chat.id]);
          }
        }
      }

      const activeSpeaker = activeChars.map(c => c.name).join(', ') || allExpanded[0]?.name || '';
      let prior = all.filter(m => m.id > chat.summary_until);
      let summary = chat.summary || '';
      let summaryUntil = chat.summary_until || 0;
      const priorChars = () => prior.reduce((n, m) => n + m.content.length, 0);

      while (prior.length > 2 && (priorChars() > CLOUD_BUDGET.syncPriorLimit || staticChars({ ...chat, summary }, allExpanded) + priorChars() + text.length > CLOUD_BUDGET.syncTotalLimit)) {
        if (abortAc.signal.aborted) return;
        const older = [];
        let size = 0;
        const keep = prior.length > 5 ? Math.min(CLOUD_BUDGET.keepRecent, Math.max(4, prior.length - 4)) : 2;
        for (const m of prior.slice(0, -keep)) {
          if (older.length && size + m.content.length > 3200) break;
          older.push(m);
          size += m.content.length;
        }
        const latest = older.at(-1);
        sendSse(res, 'status', { text: '이야기를 정리하고 있어요···' });
        const next = await llm.summarizeChunk(summary, older, requestSignal);
        if (!next) throw Error('이전 대화 요약을 만들지 못했어요. 다시 시도해 주세요.');
        summary = next;
        summaryUntil = latest.id;
        await db.run('UPDATE chats SET summary = $1, summary_until = $2 WHERE id = $3', [summary, summaryUntil, chat.id]);
        prior = all.filter(m => m.id > summaryUntil);
      }
      if (abortAc.signal.aborted) return;

      const activeNames = activeChars.map(c => c.name).join(', ');
      const inactiveNames = inactiveChars.map(c => c.name).join(', ');
      const isGroup = activeChars.length >= 2;
      const lastMsg = all.at(-1);
      const prevSpeaker = lastMsg?.role === 'assistant' ? (lastMsg.speaker || inferSpeaker(lastMsg.content, characters)) : '';
      const groupBrief = '각 캐릭터가 말할 차례마다 첫 줄에 반드시 [캐릭터이름]만 단독으로 적고(예: [이름]\\n(서술)\\n대사), 각자 1~2문장씩 짧게 반응한 뒤(서로 1~2회 이내) 바로 사용자에게 차례를 넘긴다.';

      const turnContent = interject
        ? (lastMsg?.role === 'assistant' && prevSpeaker !== activeSpeaker
          ? `[방금 전 ${prevSpeaker || '앞선 캐릭터'}의 말과 행동]\n${lastMsg.content.trim().slice(-600)}\n\n[장면 지시: 사용자는 지켜보는 중. 사용자의 예전 말에 다시 답하지 말고 위 ${prevSpeaker || '앞선 캐릭터'}의 말·행동에 ${activeNames}이(가) 직접 반응하며 상황이 한 단계 진전·전환되게 이어간다(같은 공방 반복 금지). ${isGroup ? groupBrief : `${activeNames}만 말한다.`} 사용자${inactiveNames ? `·다른 캐릭터(${inactiveNames})` : ''}는 대신 쓰지 않는다.]`
          : `[장면 지시: 사용자 개입 없이 직전 흐름을 한 단계 진전·전환시키며(같은 공방 반복 금지) ${activeNames}이(가) 반응한다. ${isGroup ? groupBrief : ''} 사용자${inactiveNames ? `·다른 캐릭터(${inactiveNames})` : ''}는 대신 쓰지 않는다.]`)
        : (isGroup
          ? `[참여: ${activeNames}. ${groupBrief}${inactiveNames ? ` 다른 캐릭터(${inactiveNames}) 제외.` : ''}]\n\n`
          : (inactiveChars.length ? `[화자: ${activeNames}. 다른 캐릭터(${inactiveNames})는 대신 쓰지 않는다.]\n\n` : '')) + text;

      const recentAssistant = prior.filter(m => m.role === 'assistant').slice(-3);
      const recentSnippets = recentAssistant.map(m => (m.content || '').replace(/\s+/g, ' ').trim().slice(0, 26)).filter(Boolean);
      const varietyBeats = [
        '이번 턴은 직전 턴과 다른 문장 리듬으로 시작하고, 작은 행동 변화나 주변 디테일을 하나 새롭게 살린다.',
        '이번 턴은 뻔한 맞장구나 질문으로 끝내지 말고, 캐릭터만의 솔직한 반응·농담·새로운 제안 중 하나로 생동감을 준다.',
        '이번 턴은 대사와 묘사의 순서를 직전 턴과 다르게 섞고, 앞에서 이미 쓴 표정·몸짓·어휘를 피한다.',
        '이번 턴은 장면을 한 걸음 앞으로 밀어주는 구체적인 움직임이나 감정선의 미세한 변화를 담는다.',
      ];
      const varietyCue = recentAssistant.length >= 1
        ? `\n\n[다양성 유지: ${varietyBeats[prior.length % varietyBeats.length]}${recentSnippets.length ? ` 직전 표현(${recentSnippets.map(s => `“${s}…”`).join(', ')})과 비슷한 시작·패턴 반복 금지.` : ''}]`
        : '';

      const systemPrompt = await buildSystemPrompt(chat, allExpanded, summary, activeNames);
      const messages = [
        { role: 'system', content: systemPrompt },
        ...buildModelPrior(prior, characters.length >= 2, continuationId),
        { role: 'user', content: turnContent + varietyCue },
      ];
      if (JSON.stringify(messages).length > CLOUD_BUDGET.maxRequestChars) {
        throw Error('캐릭터 설정이나 최근 메시지가 너무 깁니다. 설정을 줄인 뒤 다시 시도해 주세요.');
      }

      const attemptedProviders = [];
      let answer = '';
      let moderated = false;

      for (let attempt = 0; attempt < llm.pools.chat.length && !answer.trim(); attempt++) {
      if (deadlineSignal.aborted) throw Error('답변 시간이 초과됐어요. 다시 시도해 주세요.');
      const { resp, provider, attemptStarted } = await llm.routedCompletion(messages, {
        role: 'chat',
        stream: true,
        temperature: 0.85,
        maxTokens: isGroup ? CLOUD_BUDGET.groupOut : CLOUD_BUDGET.singleOut,
        signal: requestSignal,
        onAttempt: logAttempt,
        excludeProviders: attemptedProviders,
      });
      attemptedProviders.push(provider.id);

      let held = '';
      const HOLD_LEN = 16;
      const emitSafe = (part) => {
        if (!part || moderated) return;
        answer += part;
        if (!checkModerationOutput(answer).safe) {
          moderated = true;
          return;
        }
        held += part;
        if (held.length > HOLD_LEN) {
          const flushable = held.slice(0, held.length - HOLD_LEN);
          held = held.slice(held.length - HOLD_LEN);
          sendSse(res, 'delta', { text: flushable });
        }
      };

      const thinkFilter = createThinkFilter(emitSafe);
      const reader = resp.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let timedOut = false;
      const firstDeadline = Date.now() + streamTimeouts.first;
      let lastChunkAt = Date.now();
      try {
      while (true) {
        const remaining = Math.min(deadline - Date.now(), lastChunkAt + streamTimeouts.idle - Date.now(), answer.trim() ? Infinity : firstDeadline - Date.now());
        if (remaining <= 0) { timedOut = true; break; }
        let timer;
        const result = await Promise.race([
          reader.read(),
          new Promise(resolve => { timer = setTimeout(() => resolve(null), remaining); }),
        ]).finally(() => clearTimeout(timer));
        if (!result) { timedOut = true; break; }
        const { value, done } = result;
        lastChunkAt = Date.now();
        if (done) break;
        if (moderated || abortAc.signal.aborted) {
          await reader.cancel().catch(() => {});
          break;
        }
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop();
        for (const line of lines) {
          if (!line.startsWith('data: ')) continue;
          const data = line.slice(6).trim();
          if (data === '[DONE]') continue;
          try {
            const parsed = JSON.parse(data);
            const choice = parsed.choices?.[0];
            if (choice?.finish_reason === 'content_filter' || choice?.finish_reason === 'SAFETY') {
              moderated = true;
              await reader.cancel().catch(() => {});
              break;
            }
            const part = choice?.delta?.content || '';
            if (part) thinkFilter.push(part);
          } catch {}
        }
        if (moderated) break;
      }

      } finally {
        logAttempt(provider.model, Date.now() - attemptStarted);
        if (timedOut || deadlineSignal.aborted) void reader.cancel().catch(() => {});
      }
      if (abortAc.signal.aborted) return;
      if (deadlineSignal.aborted || Date.now() >= deadline) throw Error('답변 시간이 초과됐어요. 다시 시도해 주세요.');
      if (timedOut) {
        if (answer) sendSse(res, 'reset', {});
        answer = '';
        continue;
      }
      if (!moderated) {
        thinkFilter.flush();
        if (!checkModerationOutput(answer).safe) moderated = true;
        else if (held) { sendSse(res, 'delta', { text: held }); held = ''; }
      }
      if (moderated) throw Object.assign(Error(MODERATION_OUTPUT_MSG), { moderated: true });
      }
      if (!answer.trim()) throw Error('AI가 답변을 생성하지 못했어요. 잠시 후 다시 시도해 주세요.');

      const now = Date.now();
      const saved = await db.transaction(async tx => {
        let messageId, userMessageId = null;
        if (replacement) {
          const last = await tx.one('SELECT id FROM messages WHERE chat_id = $1 ORDER BY id DESC LIMIT 1', [chat.id]);
          if (last?.id !== replacement.id) throw Error('대화가 변경돼 다시 생성할 수 없어요.');
          const old = await tx.one('SELECT content FROM messages WHERE id = $1 AND chat_id = $2', [replacement.id, chat.id]);
          if (replacement.continuation && old.content !== replacement.original) throw Error('답변이 변경돼 이어 쓸 수 없어요.');
          const updated = replacement.continuation ? old.content + '\n\n' + answer : answer;
          if (updated.length > 6000) throw Error('답변이 너무 길어요. 다음 메시지로 이어가 주세요.');
          if (old.content !== updated) {
            await tx.run('INSERT INTO message_versions(message_id,content,created) VALUES($1,$2,$3)', [replacement.id, old.content, now]);
          }
          if (replacement.continuation) {
            await tx.run("UPDATE messages SET content = $1, speaker = CASE WHEN speaker = '' THEN $2 ELSE speaker END WHERE id = $3 AND chat_id = $4", [updated, activeSpeaker, replacement.id, chat.id]);
          } else {
            await tx.run('UPDATE messages SET content = $1, speaker = $2 WHERE id = $3 AND chat_id = $4', [updated, activeSpeaker, replacement.id, chat.id]);
          }
          messageId = replacement.id;
        } else if (insertAssistantOnly) {
          const r = await tx.one('INSERT INTO messages(chat_id,role,content,created,speaker) VALUES($1,$2,$3,$4,$5) RETURNING id', [chat.id, 'assistant', answer, now, activeSpeaker]);
          messageId = r.id;
          await tx.run('UPDATE chats SET updated = $1 WHERE id = $2', [now, chat.id]);
        } else {
          const uRow = await tx.one('INSERT INTO messages(chat_id,role,content,created,speaker) VALUES($1,$2,$3,$4,$5) RETURNING id', [chat.id, 'user', text, now, '']);
          userMessageId = uRow.id;
          const aRow = await tx.one('INSERT INTO messages(chat_id,role,content,created,speaker) VALUES($1,$2,$3,$4,$5) RETURNING id', [chat.id, 'assistant', answer, now, activeSpeaker]);
          messageId = aRow.id;
          await tx.run('UPDATE chats SET updated = $1, title = CASE WHEN title = $2 AND title_manual = 0 THEN $3 ELSE title END WHERE id = $4', [now, '새 대화', text.slice(0, 28), chat.id]);
        }
        return { messageId, userMessageId };
      });

      sendSse(res, 'done', { messageId: saved.messageId, userMessageId: saved.userMessageId, speaker: activeSpeaker });
      const nextPriorLen = priorChars() + answer.length;
      if (prior.length + 2 > 4 && (nextPriorLen > CLOUD_BUDGET.bgPriorLimit || staticChars({ ...chat, summary }, allExpanded) + nextPriorLen > CLOUD_BUDGET.bgTotalLimit)) {
        scheduleBackgroundSummary(chat.id);
      }
    } catch (err) {
      if (!abortAc.signal.aborted) {
        sendSse(res, 'error', { text: deadlineSignal.aborted ? '답변 시간이 초과됐어요. 다시 시도해 주세요.' : err?.message || '요청 처리 중 오류가 발생했습니다.' });
      }
    } finally {
      clearInterval(heartbeat);
      req.off('close', onClose);
      res.off('close', onClose);
      if (!res.destroyed && !res.writableEnded) res.end();
    }
  }

  return async function handleRequest(req, res) {
    try {
      res._gzip = acceptsGzip(req);
      const baseOrigin = config.origin || requestOrigin(req);
      const url = new URL(req.url || '/', baseOrigin);
      const method = req.method || 'GET';

      if (method === 'GET' && url.pathname === '/api/health') {
        await db.one('SELECT 1 AS ok');
        return json(res, 200, { ok: true, edition: 'vercel-public', ts: Date.now() });
      }

      if (method === 'GET' && url.pathname === '/api/config') {
        return json(res, 200, { clientId: config.clientId, authMode: config.authMode, edition: 'vercel-public' });
      }

      if (method === 'POST' && url.pathname === '/api/login') {
        if (!checkOrigin(req)) return json(res, 403, { error: '잘못된 요청 출처' });
        if (!config.clientId) return json(res, 503, { error: '구글 로그인 설정이 필요합니다.' });
        const input = await readJsonBody(req);
        if (typeof input.credential !== 'string' || input.credential.length > 10000) {
          return json(res, 400, { error: '인증 정보가 올바르지 않습니다.' });
        }
        const info = await fetch('https://oauth2.googleapis.com/tokeninfo?id_token=' + encodeURIComponent(input.credential));
        const claim = await info.json();
        if (!info.ok || claim.aud !== config.clientId || !['accounts.google.com', 'https://accounts.google.com'].includes(claim.iss) || claim.email_verified !== 'true' || (!Number.isFinite(Number(claim.exp)) || Number(claim.exp) * 1000 <= Date.now()) || typeof claim.email !== 'string' || typeof claim.sub !== 'string' || !claim.sub) {
          return json(res, 401, { error: '구글 로그인을 확인하지 못했습니다.' });
        }
        if (config.singleUserOnly && config.adminEmail && claim.email.toLowerCase() !== config.adminEmail) {
          return json(res, 403, { error: '허용된 계정만 로그인할 수 있습니다.' });
        }
        await db.run(
          'INSERT INTO users(id,email,name) VALUES($1,$2,$3) ON CONFLICT(id) DO UPDATE SET email = EXCLUDED.email, name = EXCLUDED.name',
          [claim.sub, claim.email, claim.name || claim.email]
        );
        const token = randomBytes(32).toString('hex');
        await db.run('INSERT INTO sessions(token,user_id,expires) VALUES($1,$2,$3)', [token, claim.sub, Date.now() + 7 * 86400000]);
        res.setHeader('Set-Cookie', cookieHeader(req, token, 604800));
        return json(res, 200, { ok: true });
      }

      if (url.pathname.startsWith('/api/')) {
        const user = await session(req);
        if (!user) return json(res, 401, { error: '로그인이 필요합니다.' });
        if (method !== 'GET' && !checkOrigin(req)) return json(res, 403, { error: '잘못된 요청 출처' });

        if (url.pathname === '/api/me' && method === 'GET') {
          return json(res, 200, { name: user.name, email: user.email, authMode: config.authMode });
        }

        if (url.pathname === '/api/logout' && method === 'POST') {
          const token = getSessionToken(req);
          if (token) await db.run('DELETE FROM sessions WHERE token = $1', [token]);
          res.setHeader('Set-Cookie', cookieHeader(req, '', 0));
          return json(res, 200, { ok: true });
        }

        if (url.pathname === '/api/generate-world' && method === 'POST') {
          const v = await readJsonBody(req);
          const idea = typeof v?.idea === 'string' ? v.idea.trim() : '';
          if (!idea || idea.length > 300) return json(res, 400, { error: '세계관 아이디어는 1~300자로 입력해 주세요.' });
          const modIdea = checkModerationInput(idea);
          if (!modIdea.safe) return json(res, 400, { error: modIdea.reason });
          const existingWorld = typeof v?.existingWorld === 'string' ? v.existingWorld.slice(0, 1000) : '';
          const modExisting = checkModerationInput(existingWorld);
          if (!modExisting.safe) return json(res, 400, { error: modExisting.reason });
          const characters = Array.isArray(v?.characters) ? v.characters.slice(0, 5) : [];
          for (const c of characters) {
            const mc = checkModerationInput(`${c?.name || ''} ${c?.persona || ''}`);
            if (!mc.safe) return json(res, 400, { error: mc.reason });
          }
          try {
            const result = await llm.generateWorldSetting({ idea, characters, existingWorld });
            return json(res, 200, { worldText: result.worldText });
          } catch (err) {
            return json(res, err?.moderated ? 400 : 502, { error: err.message || '세계관 생성에 실패했어요.' });
          }
        }

        if (url.pathname === '/api/chats' && method === 'GET') {
          const rows = await db.query(
            'SELECT id,title,updated,characters,character_name,persona,is_draft,draft_json,parent_chat_id,private_character FROM chats WHERE user_id = $1 AND deleted_at IS NULL AND is_draft = 0 ORDER BY updated DESC',
            [user.id]
          );
          return json(res, 200, {
            chats: rows.map(c => {
              const chars = getCharacters(c).filter(x => x.name?.trim());
              return { id: c.id, title: c.title, updated: c.updated, isDraft: !!c.is_draft, draftSaved: !!c.draft_json, avatar: chars[0]?.avatar || '', generating: false, parentChatId: c.parent_chat_id || null, privateCharacter: c.private_character || '', characterCount: chars.length };
            }),
          });
        }

        if (url.pathname === '/api/assets' && method === 'GET') {
          const rows = await db.query('SELECT id,kind,name,data FROM saved_assets WHERE user_id = $1 ORDER BY created DESC', [user.id]);
          return json(res, 200, { assets: rows.map(x => ({ id: x.id, kind: x.kind, name: x.name, data: JSON.parse(x.data) })) });
        }

        if (url.pathname === '/api/assets' && method === 'POST') {
          const v = await readJsonBody(req);
          if (!v || !['character', 'world'].includes(v.kind) || typeof v.name !== 'string' || !v.name.trim() || v.name.trim().length > 80) {
            return json(res, 400, { error: '저장할 이름을 확인해 주세요.' });
          }
          const modName = checkModerationInput(v.name);
          if (!modName.safe) return json(res, 400, { error: modName.reason });
          let data;
          if (v.kind === 'world') {
            if (typeof v.data !== 'string' || !v.data.trim() || v.data.length > 4000) return json(res, 400, { error: '세계관 내용을 입력해 주세요.' });
            const modW = checkModerationInput(v.data);
            if (!modW.safe) return json(res, 400, { error: modW.reason });
            data = v.data;
          } else {
            const c = v.data;
            if (!c || typeof c.name !== 'string' || !c.name.trim() || typeof c.persona !== 'string' || !c.persona.trim() || !validDraft({ characters: [c], userName: '', userGender: '', userAge: '', worldEnabled: false, worldText: '', systemPrompt: '', summary: '' })) {
              return json(res, 400, { error: '캐릭터 이름과 설정을 확인해 주세요.' });
            }
            const modC = checkModerationInput(`${c.name} ${c.persona} ${c.relationship || ''}`);
            if (!modC.safe) return json(res, 400, { error: modC.reason });
            data = { name: c.name.trim(), persona: c.persona, gender: c.gender, age: (c.age || '').trim(), templateRange: c.templateRange || null, avatar: c.avatar || '', active: c.active !== false, relationship: c.relationship || '' };
          }
          const countRow = await db.one('SELECT COUNT(*) AS n FROM saved_assets WHERE user_id = $1', [user.id]);
          if (Number(countRow?.n || 0) >= 200) return json(res, 400, { error: '저장된 설정이 너무 많아요.' });
          const id = randomUUID();
          await db.run('INSERT INTO saved_assets(id,user_id,kind,name,data,created) VALUES($1,$2,$3,$4,$5,$6)', [id, user.id, v.kind, v.name.trim(), JSON.stringify(data), Date.now()]);
          return json(res, 200, { id });
        }

        if (url.pathname === '/api/imports' && method === 'GET') {
          const [chats, drafts] = await Promise.all([
            db.query('SELECT id,title,characters,character_name,persona,world_enabled,world_text FROM chats WHERE user_id = $1 AND deleted_at IS NULL AND is_draft = 0 ORDER BY updated DESC', [user.id]),
            db.query('SELECT id,title,draft_json FROM chats WHERE user_id = $1 AND deleted_at IS NULL AND is_draft = 1 AND draft_json IS NOT NULL ORDER BY updated DESC', [user.id]),
          ]);
          return json(res, 200, {
            chats: chats.map(c => ({ id: c.id, title: c.title, characters: getCharacters(c).filter(x => x.name?.trim() && x.persona?.trim()), worldText: c.world_enabled ? c.world_text : '' })),
            drafts: drafts.map(c => ({ id: c.id, title: c.title, settings: JSON.parse(c.draft_json) })),
          });
        }

        if (url.pathname === '/api/chats' && method === 'POST') {
          const id = randomUUID();
          await db.run('INSERT INTO chats(id,user_id,title,character_name,persona,updated,is_draft) VALUES($1,$2,$3,$4,$5,$6,1)', [id, user.id, '새 대화', '', '', Date.now()]);
          return json(res, 200, { id });
        }

        const match = url.pathname.match(/^\/api\/chats\/([a-f0-9-]+)(?:\/(send|draft|regenerate|continue|interject|edit-user|stream|message|messages|versions|cast|private|stop))?$/);
        if (match) {
          const chat = await db.one('SELECT * FROM chats WHERE id = $1 AND user_id = $2 AND deleted_at IS NULL', [match[1], user.id]);
          if (!chat) return json(res, 404, { error: '대화를 찾을 수 없습니다.' });

          if (match[2] === 'stop' && method === 'POST') {
            return json(res, 200, { ok: true, stopped: false });
          }

          if (match[2] === 'stream' && method === 'GET') {
            res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform', 'X-Accel-Buffering': 'no' });
            sendSse(res, 'finished', {});
            return res.end();
          }

          if (method === 'GET' && !match[2]) {
            const rawLimit = url.searchParams.get('limit');
            const limit = rawLimit != null ? Math.max(1, Math.min(100, Number.parseInt(rawLimit, 10) || 20)) : 0;
            let msgs, hasMore = false, totalMessages = 0;
            if (limit > 0) {
              const [rows, count] = await Promise.all([
                db.query('SELECT id,role,content,speaker FROM messages WHERE chat_id = $1 ORDER BY id DESC LIMIT $2', [chat.id, limit + 1]),
                db.one('SELECT COUNT(*) AS n FROM messages WHERE chat_id = $1', [chat.id]),
              ]);
              hasMore = rows.length > limit;
              msgs = (hasMore ? rows.slice(0, limit) : rows).reverse();
              totalMessages = Number(count?.n || 0);
            } else {
              msgs = await db.query('SELECT id,role,content,speaker FROM messages WHERE chat_id = $1 ORDER BY id', [chat.id]);
              totalMessages = msgs.length;
            }
            const lastMsg = msgs.at(-1);
            const lastVersionCount = lastMsg && lastMsg.role === 'assistant'
              ? Number((await db.one('SELECT COUNT(*) AS n FROM message_versions WHERE message_id = $1', [lastMsg.id]))?.n || 0)
              : 0;
            return json(res, 200, {
              messages: msgs, hasMore, totalMessages,
              summaryUntil: chat.summary_until, parentChatId: chat.parent_chat_id || null,
              privateCharacter: chat.private_character || '', lastVersionCount,
              ...chatSettings(chat), isDraft: !!chat.is_draft,
              draft: chat.draft_json ? JSON.parse(chat.draft_json) : null,
              activeJob: null,
            });
          }

          if (match[2] === 'private' && method === 'POST') {
            if (chat.is_draft || chat.parent_chat_id) return json(res, 400, { error: '단체 대화방에서만 개인채팅을 추가할 수 있어요.' });
            const chars = getCharacters(chat).filter(c => c.name?.trim() && c.persona?.trim());
            if (chars.length < 2) return json(res, 400, { error: '2명 이상 있는 대화방에서만 개인채팅을 만들 수 있어요.' });
            const v = await readJsonBody(req);
            const targetName = typeof v.characterName === 'string' ? v.characterName.trim() : '';
            const targetChar = chars.find(c => c.name.trim() === targetName);
            if (!targetChar) return json(res, 400, { error: '개인채팅할 캐릭터를 선택해 주세요.' });
            const existing = await db.one('SELECT id FROM chats WHERE user_id = $1 AND parent_chat_id = $2 AND private_character = $3 AND deleted_at IS NULL', [user.id, chat.id, targetChar.name.trim()]);
            if (existing) return json(res, 200, { id: existing.id, existed: true });
            const id = randomUUID();
            const solo = [{ ...targetChar, active: true }];
            const title = targetChar.name.trim() + ' (개인)';
            await db.run(
              'INSERT INTO chats(id,user_id,title,title_manual,character_name,persona,characters,user_name,user_gender,user_age,system_prompt,world_enabled,world_text,summary,summary_until,first_message,opening_scene,relationship,pinned_memory,updated,is_draft,parent_chat_id,private_character) VALUES($1,$2,$3,1,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,0,$14,$15,$16,$17,$18,0,$19,$20)',
              [id, user.id, title, targetChar.name.trim(), targetChar.persona, JSON.stringify(solo), chat.user_name || '', chat.user_gender || '', chat.user_age || '', chat.system_prompt ?? defaultSystemPrompt, chat.world_enabled ? 1 : 0, chat.world_text || '', '', '', '', targetChar.relationship || '', chat.pinned_memory || '', Date.now(), chat.id, targetChar.name.trim()]
            );
            return json(res, 200, { id, existed: false });
          }

          if (match[2] === 'messages' && method === 'GET') {
            const before = Number.parseInt(url.searchParams.get('before') || '', 10);
            const limit = Math.max(1, Math.min(100, Number.parseInt(url.searchParams.get('limit') || '30', 10) || 30));
            if (!Number.isSafeInteger(before) || before < 1) return json(res, 400, { error: '불러올 기준 메시지를 확인해 주세요.' });
            const rows = await db.query('SELECT id,role,content,speaker FROM messages WHERE chat_id = $1 AND id < $2 ORDER BY id DESC LIMIT $3', [chat.id, before, limit + 1]);
            const hasMore = rows.length > limit;
            return json(res, 200, { messages: (hasMore ? rows.slice(0, limit) : rows).reverse(), hasMore });
          }

          if (match[2] === 'cast' && method === 'PATCH') {
            if (chat.is_draft) return json(res, 400, { error: '설정을 먼저 저장해 주세요.' });
            const v = await readJsonBody(req);
            const chars = getCharacters(chat);
            if (!v || !Array.isArray(v.active) || v.active.length !== chars.length || v.active.some(x => typeof x !== 'boolean')) return json(res, 400, { error: '등장 캐릭터 설정을 확인해 주세요.' });
            if (!v.active.some(Boolean)) return json(res, 400, { error: '현재 장면에 등장할 캐릭터를 한 명 이상 선택해 주세요.' });
            const updated = chars.map((c, i) => ({ ...c, active: v.active[i] }));
            await db.run('UPDATE chats SET characters = $1 WHERE id = $2 AND user_id = $3 AND deleted_at IS NULL', [JSON.stringify(updated), chat.id, user.id]);
            return json(res, 200, { ok: true });
          }

          if (match[2] === 'versions' && method === 'GET') {
            const last = await db.one('SELECT id,role FROM messages WHERE chat_id = $1 ORDER BY id DESC LIMIT 1', [chat.id]);
            if (!last || last.role !== 'assistant' || last.id <= chat.summary_until) return json(res, 409, { error: '마지막 답변만 확인할 수 있어요.' });
            const versions = await db.query('SELECT id,content,created FROM message_versions WHERE message_id = $1 ORDER BY id DESC', [last.id]);
            return json(res, 200, { messageId: last.id, versions });
          }

          if (match[2] === 'message' && method === 'DELETE') {
            const v = await readJsonBody(req);
            if (!Number.isSafeInteger(v.id) || v.id < 1) return json(res, 400, { error: '삭제할 메시지를 확인해 주세요.' });
            const fresh = await db.one('SELECT * FROM chats WHERE id = $1 AND user_id = $2 AND deleted_at IS NULL', [chat.id, user.id]);
            const last = await db.one('SELECT id,role FROM messages WHERE chat_id = $1 ORDER BY id DESC LIMIT 1', [chat.id]);
            if (!fresh || !last || last.id !== v.id || last.id <= fresh.summary_until) return json(res, 409, { error: '마지막 메시지만 삭제할 수 있어요.' });
            const deletedIds = await db.transaction(async tx => {
              const removed = [];
              await tx.run('DELETE FROM message_versions WHERE message_id = $1', [last.id]);
              await tx.run('DELETE FROM messages WHERE id = $1 AND chat_id = $2', [last.id, chat.id]);
              removed.push(last.id);
              if (last.role === 'assistant' && v.includeUser) {
                const prev = await tx.one('SELECT id,role FROM messages WHERE chat_id = $1 ORDER BY id DESC LIMIT 1', [chat.id]);
                if (prev && prev.role === 'user' && prev.id > fresh.summary_until) {
                  await tx.run('DELETE FROM messages WHERE id = $1 AND chat_id = $2', [prev.id, chat.id]);
                  removed.push(prev.id);
                }
              }
              await tx.run('UPDATE chats SET updated = $1 WHERE id = $2', [Date.now(), chat.id]);
              return removed;
            });
            const newLast = await db.one('SELECT id,role FROM messages WHERE chat_id = $1 ORDER BY id DESC LIMIT 1', [chat.id]);
            const lastVersionCount = newLast && newLast.role === 'assistant'
              ? Number((await db.one('SELECT COUNT(*) AS n FROM message_versions WHERE message_id = $1', [newLast.id]))?.n || 0)
              : 0;
            return json(res, 200, { ok: true, deletedIds, lastVersionCount });
          }

          if (match[2] === 'message' && method === 'PATCH') {
            const v = await readJsonBody(req);
            if (!Number.isSafeInteger(v.id) || v.id < 1) return json(res, 400, { error: '수정할 답변을 확인해 주세요.' });
            if (typeof v.content !== 'string' || !v.content.trim() || v.content.length > 6000) return json(res, 400, { error: '답변을 1~6000자로 입력해 주세요.' });
            const modEdit = checkModerationInput(v.content);
            if (!modEdit.safe) return json(res, 400, { error: modEdit.reason });
            const fresh = await db.one('SELECT * FROM chats WHERE id = $1 AND user_id = $2 AND deleted_at IS NULL', [chat.id, user.id]);
            const target = await db.one('SELECT id,role,content FROM messages WHERE id = $1 AND chat_id = $2', [v.id, chat.id]);
            if (!fresh || !target || target.role !== 'assistant' || target.id <= fresh.summary_until) return json(res, 409, { error: '이미 요약된 예전 답변은 수정할 수 없어요.' });
            await db.transaction(async tx => {
              if (target.content !== v.content.trim()) {
                await tx.run('INSERT INTO message_versions(message_id,content,created) VALUES($1,$2,$3)', [target.id, target.content, Date.now()]);
              }
              await tx.run('UPDATE messages SET content = $1 WHERE id = $2 AND chat_id = $3', [v.content.trim(), target.id, chat.id]);
            });
            return json(res, 200, { ok: true, id: target.id });
          }

          if (match[2] === 'draft' && method === 'PUT') {
            const v = await readJsonBody(req);
            if (!chat.is_draft) return json(res, 404, { error: '임시 대화를 찾을 수 없습니다.' });
            if (!validDraft(v)) return json(res, 400, { error: '임시저장할 설정을 확인해 주세요.' });
            const modDraft = validateSettingsModeration(v);
            if (!modDraft.safe) return json(res, 400, { error: modDraft.reason });
            const title = v.characters.find(c => c.name.trim())?.name.trim() || '새 대화';
            await db.run('UPDATE chats SET draft_json = $1, title = CASE WHEN title_manual = 0 THEN $2 ELSE title END, updated = $3 WHERE id = $4 AND user_id = $5 AND is_draft = 1 AND deleted_at IS NULL', [JSON.stringify(v), title, Date.now(), chat.id, user.id]);
            return json(res, 200, { ok: true });
          }

          if (match[2] === 'draft' && method === 'DELETE') {
            const result = await db.run('DELETE FROM chats WHERE id = $1 AND user_id = $2 AND is_draft = 1 AND draft_json IS NULL AND deleted_at IS NULL AND NOT EXISTS (SELECT 1 FROM messages WHERE chat_id = chats.id)', [chat.id, user.id]);
            if (!result.rowCount) return json(res, 409, { error: '저장된 대화는 자동으로 삭제할 수 없어요.' });
            return json(res, 200, { ok: true });
          }

          if (method === 'PATCH' && !match[2]) {
            const v = await readJsonBody(req);
            if (typeof v.title !== 'string' || !v.title.trim() || v.title.trim().length > 100) return json(res, 400, { error: '대화방 이름은 1~100자로 입력해 주세요.' });
            const modTitle = checkModerationInput(v.title);
            if (!modTitle.safe) return json(res, 400, { error: modTitle.reason });
            const title = v.title.trim();
            await db.run('UPDATE chats SET title = $1, title_manual = 1 WHERE id = $2 AND user_id = $3', [title, chat.id, user.id]);
            return json(res, 200, { title });
          }

          if (method === 'DELETE' && !match[2]) {
            await db.run('UPDATE chats SET deleted_at = $1 WHERE id = $2 AND user_id = $3 AND deleted_at IS NULL', [Date.now(), chat.id, user.id]);
            return json(res, 200, { ok: true });
          }

          if (method === 'PUT' && !match[2]) {
            const v = await readJsonBody(req);
            const chars = v.characters;
            for (const key of ['firstMessage', 'openingScene', 'relationship', 'pinnedMemory']) {
              v[key] ??= chat[{ firstMessage: 'first_message', openingScene: 'opening_scene', relationship: 'relationship', pinnedMemory: 'pinned_memory' }[key]] || '';
            }
            v.userGender ??= '';
            v.userAge ??= chat.user_age || '';
            v.systemPrompt ??= chat.system_prompt ?? defaultSystemPrompt;
            if (!Array.isArray(chars) || chars.length < 1 || chars.length > 5 || chars.some(c => !c || typeof c.name !== 'string' || !c.name.trim() || c.name.length > 50 || typeof c.persona !== 'string' || !c.persona.trim() || c.persona.length > 4000 || !['', '여성', '남성'].includes(c.gender) || (c.age != null && (typeof c.age !== 'string' || c.age.length > 30)) || (c.active != null && typeof c.active !== 'boolean') || (c.relationship != null && (typeof c.relationship !== 'string' || c.relationship.length > 2000)))) {
              return json(res, 400, { error: '캐릭터마다 이름과 성격을 입력해 주세요. 최대 5명까지 설정할 수 있어요.' });
            }
            if (['firstMessage', 'openingScene', 'relationship', 'pinnedMemory'].some(k => typeof v[k] !== 'string' || v[k].length > 3000) || !['', '여성', '남성'].includes(v.userGender) || typeof v.userAge !== 'string' || v.userAge.length > 30 || typeof v.systemPrompt !== 'string' || v.systemPrompt.length > 3000 || typeof v.userName !== 'string' || v.userName.length > 50 || typeof v.worldEnabled !== 'boolean' || typeof v.worldText !== 'string' || v.worldText.length > 4000 || typeof v.summary !== 'string' || v.summary.length > 3000) {
              return json(res, 400, { error: '대화 설정을 확인해 주세요.' });
            }
            if (chars.some(c => c.templateRange != null && (!Number.isInteger(c.templateRange.start) || !Number.isInteger(c.templateRange.end) || c.templateRange.start < 0 || c.templateRange.end > c.persona.length || c.templateRange.start >= c.templateRange.end))) {
              return json(res, 400, { error: '템플릿 설정을 다시 확인해 주세요.' });
            }
            if (chars.some(c => !validAvatar(c.avatar))) return json(res, 400, { error: '사진을 저장할 수 없어요. 다른 이미지를 선택해 주세요.' });
            const modSettings = validateSettingsModeration(v);
            if (!modSettings.safe) return json(res, 400, { error: modSettings.reason });

            const normalized = chars.map(c => ({
              name: c.name.trim(), persona: c.persona, gender: c.gender, age: (c.age || '').trim(),
              templateRange: c.templateRange || null, avatar: c.avatar || '', active: c.active !== false, relationship: c.relationship || '',
            }));
            if (!normalized.some(c => c.active)) return json(res, 400, { error: '현재 장면에 등장할 캐릭터를 한 명 이상 선택해 주세요.' });
            const settingsLength = normalized.reduce((n, c) => n + c.name.length + c.persona.length + c.relationship.length + c.age.length, 0) + (v.worldEnabled ? v.worldText.length : 0) + v.userName.length + v.userAge.length + v.systemPrompt.length + v.relationship.length + v.openingScene.length + v.pinnedMemory.length;
            if (settingsLength > 8000) return json(res, 400, { error: '캐릭터와 세계관과 출력 지침을 합쳐 8,000자 이하로 줄여 주세요.' });

            await db.transaction(async tx => {
              await tx.run(
                'UPDATE chats SET character_name=$1,persona=$2,characters=$3,user_name=$4,user_gender=$5,user_age=$6,system_prompt=$7,world_enabled=$8,world_text=$9,summary=$10,first_message=$11,opening_scene=$12,relationship=$13,pinned_memory=$14,is_draft=0,draft_json=NULL WHERE id=$15',
                [normalized[0].name, normalized[0].persona, JSON.stringify(normalized), v.userName.trim(), v.userGender, v.userAge.trim(), v.systemPrompt, v.worldEnabled ? 1 : 0, v.worldText, v.summary, v.firstMessage, v.openingScene, v.relationship, v.pinnedMemory, chat.id]
              );
              if (chat.is_draft && !(await tx.one('SELECT id FROM messages WHERE chat_id = $1 LIMIT 1', [chat.id]))) {
                let scene = v.openingScene.trim();
                if (scene && !(scene.startsWith('(') && scene.endsWith(')'))) scene = '(' + scene + ')';
                const opening = [scene, v.firstMessage.trim()].filter(Boolean).join('\n\n');
                const openingSpeaker = (normalized.find(c => c.active !== false) || normalized[0])?.name || '';
                if (opening) {
                  await tx.run('INSERT INTO messages(chat_id,role,content,created,speaker) VALUES($1,$2,$3,$4,$5)', [chat.id, 'assistant', opening, Date.now(), openingSpeaker]);
                }
              }
            });
            return json(res, 200, { ok: true });
          }

          if (method === 'POST' && ['send', 'regenerate', 'continue', 'interject', 'edit-user'].includes(match[2])) {
            const regenerate = match[2] === 'regenerate';
            const continuing = match[2] === 'continue';
            let interjecting = match[2] === 'interject';
            const editingUser = match[2] === 'edit-user';
            const chars = getCharacters(chat);
            if (chars.some(c => !c.name.trim() || !c.persona.trim())) return json(res, 400, { error: '먼저 캐릭터 이름과 성격을 저장해 주세요.' });
            let { text, messageId } = await readJsonBody(req);
            if (regenerate || continuing || interjecting) text = '';
            if ((continuing || editingUser) && (!Number.isSafeInteger(messageId) || messageId < 1)) {
              return json(res, 400, { error: editingUser ? '수정할 메시지를 확인해 주세요.' : '이어 쓸 답변을 확인해 주세요.' });
            }
            if (!regenerate && !continuing && !interjecting) {
              if (typeof text !== 'string' || !text.trim() || text.length > 2500) return json(res, 400, { error: '메시지는 1~2500자여야 합니다.' });
              const modText = checkModerationInput(text);
              if (!modText.safe) return json(res, 400, { error: modText.reason });
            }

            if (editingUser) {
              const target = await db.one('SELECT * FROM messages WHERE id = $1 AND chat_id = $2', [messageId, chat.id]);
              if (!target || target.role !== 'user') return json(res, 404, { error: '수정할 내 메시지를 찾을 수 없어요.' });
              const pruned = await db.query('SELECT id,role,content,speaker,created FROM messages WHERE chat_id = $1 AND id >= $2 ORDER BY id', [chat.id, target.id]);
              await db.transaction(async tx => {
                await tx.run('INSERT INTO message_branches(chat_id,anchor_message_id,original_text,edited_text,messages_json,created) VALUES($1,$2,$3,$4,$5,$6)', [chat.id, target.id, target.content, text.trim(), JSON.stringify(pruned), Date.now()]);
                for (const m of pruned.slice(1)) await tx.run('DELETE FROM message_versions WHERE message_id = $1', [m.id]);
                await tx.run('DELETE FROM messages WHERE chat_id = $1 AND id > $2', [chat.id, target.id]);
                await tx.run('UPDATE messages SET content = $1 WHERE id = $2 AND chat_id = $3', [text.trim(), target.id, chat.id]);
                if (chat.summary_until >= target.id) await tx.run("UPDATE chats SET summary = '', summary_until = 0, updated = $1 WHERE id = $2", [Date.now(), chat.id]);
                else await tx.run('UPDATE chats SET updated = $1 WHERE id = $2', [Date.now(), chat.id]);
              });
              interjecting = true;
              text = '';
            }

            const latestChat = await db.one('SELECT * FROM chats WHERE id = $1 AND user_id = $2 AND deleted_at IS NULL', [chat.id, user.id]);
            if (!latestChat) return json(res, 404, { error: '대화를 찾을 수 없습니다.' });

            await streamChatTurn(req, res, latestChat, {
              text: (text || '').trim(),
              regenerate,
              continuationId: continuing ? messageId : null,
              interject: interjecting,
            });
            return;
          }
        }

        if (url.pathname.startsWith('/api/admin/')) {
          if (!isAdmin(user)) return json(res, 404, { error: '찾을 수 없습니다.' });
          if (url.pathname === '/api/admin/ui.js' && method === 'GET') {
            const e = getFile(path.join('private', 'admin.js'));
            const bytes = res._gzip ? e.gzip : e.raw;
            const h = { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-store, private', 'X-Content-Type-Options': 'nosniff', Vary: 'Cookie, Accept-Encoding', 'Content-Length': bytes.length };
            if (res._gzip) h['Content-Encoding'] = 'gzip';
            res.writeHead(200, h);
            return res.end(bytes);
          }
          if (url.pathname === '/api/admin/ui.css' && method === 'GET') {
            const e = getFile(path.join('private', 'panel.css'));
            const bytes = res._gzip ? e.gzip : e.raw;
            const h = { 'Content-Type': 'text/css; charset=utf-8', 'Cache-Control': 'no-store, private', 'X-Content-Type-Options': 'nosniff', Vary: 'Cookie, Accept-Encoding', 'Content-Length': bytes.length };
            if (res._gzip) h['Content-Encoding'] = 'gzip';
            res.writeHead(200, h);
            return res.end(bytes);
          }
          if (url.pathname === '/api/admin/users' && method === 'GET') {
            const [users, ownCount] = await Promise.all([
              db.query(
                'SELECT id,name,email,(SELECT COUNT(*) FROM chats WHERE chats.user_id = users.id AND (is_draft = 0 OR draft_json IS NOT NULL OR deleted_at IS NOT NULL)) AS "chatCount" FROM users WHERE id <> $1 ORDER BY name',
                [user.id]
              ),
              db.one('SELECT COUNT(*) AS n FROM chats WHERE user_id = $1 AND (is_draft = 0 OR draft_json IS NOT NULL OR deleted_at IS NOT NULL)', [user.id]),
            ]);
            const own = Number(ownCount?.n || 0);
            if (own) users.unshift({ id: user.id, name: user.name, email: user.email, chatCount: own, isSelf: true });
            return json(res, 200, { users });
          }
          const u = url.pathname.match(/^\/api\/admin\/users\/([^/]+)\/chats$/);
          if (u && method === 'GET') {
            const id = decodeURIComponent(u[1]);
            const target = await db.one('SELECT id,name,email FROM users WHERE id = $1', [id]);
            if (!target) return json(res, 404, { error: '계정을 찾을 수 없습니다.' });
            const chats = await db.query('SELECT id,title,character_name,updated,deleted_at,is_draft FROM chats WHERE user_id = $1 AND (is_draft = 0 OR draft_json IS NOT NULL OR deleted_at IS NOT NULL) ORDER BY updated DESC', [id]);
            return json(res, 200, { user: target, chats });
          }
          const a = url.pathname.match(/^\/api\/admin\/chats\/([a-f0-9-]+)$/);
          if (a && method === 'GET') {
            const c = await db.one('SELECT id,title,character_name,persona,characters,user_name,user_gender,user_age,system_prompt,world_enabled,world_text,summary,deleted_at,is_draft,draft_json FROM chats WHERE id = $1', [a[1]]);
            if (!c) return json(res, 404, { error: '대화를 찾을 수 없습니다.' });
            await db.run('INSERT INTO audit(admin_id,chat_id,created) VALUES($1,$2,$3)', [user.id, c.id, Date.now()]);
            let settings = chatSettings(c);
            if (c.is_draft && c.draft_json) {
              const draft = JSON.parse(c.draft_json);
              settings = { ...settings, ...draft, characterName: draft.characters[0]?.name || '', persona: draft.characters[0]?.persona || '' };
            }
            const [messages, rawBranches] = await Promise.all([
              db.query('SELECT id,role,content,speaker FROM messages WHERE chat_id = $1 ORDER BY id', [c.id]),
              db.query('SELECT id,anchor_message_id,original_text,edited_text,messages_json,created FROM message_branches WHERE chat_id = $1 ORDER BY created ASC', [c.id]),
            ]);
            const branches = rawBranches.map(b => ({ id: b.id, anchorMessageId: b.anchor_message_id, originalText: b.original_text, editedText: b.edited_text, created: b.created, messages: JSON.parse(b.messages_json) }));
            return json(res, 200, { chat: { ...c, ...settings }, messages, branches });
          }
          return json(res, 404, { error: '찾을 수 없습니다.' });
        }

        return json(res, 404, { error: '찾을 수 없습니다.' });
      }

      if ((method === 'GET' || method === 'HEAD') && url.pathname === '/') {
        const viewer = await session(req);
        const tpl = getFile(path.join('templates', 'index.html'));
        const cssV = getFile(path.join('public', 'style.css')).ver;
        const fmtV = getFile(path.join('public', 'story-format.js')).ver;
        const appV = getFile(path.join('public', 'app.js')).ver;
        const pubOrigin = config.origin || requestOrigin(req);
        let html = tpl.raw.toString('utf8')
          .replaceAll('__APP_ORIGIN__', pubOrigin)
          .replace('href="/style.css"', `href="/style.css?v=${cssV}"`)
          .replace('src="/story-format.js"', `src="/story-format.js?v=${fmtV}"`)
          .replace('src="/app.js"', `src="/app.js?v=${appV}"`);
        if (viewer) {
          html = html
            .replace('<div id="login" class="login">', '<div id="login" class="login hidden">')
            .replace('<div id="app" class="shell hidden">', '<div id="app" class="shell">');
        }
        if (isAdmin(viewer)) {
          html = html.replace('</head>', '<script src="/api/admin/ui.js" defer></script></head>');
        }
        let bytes = Buffer.from(html);
        const headers = {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store, private',
          Vary: 'Cookie, Accept-Encoding',
          'X-Content-Type-Options': 'nosniff',
          'Content-Security-Policy': CSP_HEADER,
        };
        if (res._gzip) { bytes = gzipSync(bytes); headers['Content-Encoding'] = 'gzip'; }
        headers['Content-Length'] = bytes.length;
        res.writeHead(200, headers);
        return res.end(method === 'HEAD' ? undefined : bytes);
      }

      // Fallback static serving for local test server (on Vercel, CDN serves /public/* directly)
      if ((method === 'GET' || method === 'HEAD') && ['/app.js', '/story-format.js', '/style.css', '/sw.js', '/manifest.webmanifest', '/og-image.jpg', '/apple-touch-icon.png', '/icon-192.png', '/icon-512.png', '/favicon.svg'].includes(url.pathname)) {
        const file = url.pathname.slice(1);
        const type = file.endsWith('.js') ? 'text/javascript; charset=utf-8' : file.endsWith('.css') ? 'text/css; charset=utf-8' : file.endsWith('.webmanifest') ? 'application/manifest+json; charset=utf-8' : file.endsWith('.jpg') ? 'image/jpeg' : file.endsWith('.png') ? 'image/png' : 'image/svg+xml';
        const entry = getFile(path.join('public', file));
        const bytes = entry.raw;
        const headers = { 'Content-Type': type, 'X-Content-Type-Options': 'nosniff', 'Content-Length': bytes.length };
        if (file.endsWith('.js') || file.endsWith('.css')) headers['Content-Security-Policy'] = CSP_HEADER;
        res.writeHead(200, headers);
        return res.end(method === 'HEAD' ? undefined : bytes);
      }

      return json(res, 404, { error: '찾을 수 없습니다.' });
    } catch (e) {
      if (!res.headersSent) json(res, 500, { error: '요청 처리 중 오류가 발생했습니다.' });
      else if (!res.destroyed && !res.writableEnded) res.end();
    }
  };
}
