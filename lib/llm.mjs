import { MODERATION_OUTPUT_MSG, PUBLIC_SAFETY_SYSTEM_RULE, checkModerationOutput } from './moderation.mjs';

const parseList = (raw, fallback = []) => {
  const list = String(raw || '').split(',').map(s => s.trim()).filter(Boolean);
  return list.length ? list : fallback;
};

function supportsGeminiReasoningEffort(model) {
  return /^gemini-3(?:\.[56])?-flash(?:-preview)?$/i.test(model);
}

export function stripThinkTags(text) {
  return String(text || '')
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/<thought>[\s\S]*?<\/thought>/gi, '')
    .trim();
}

export function createThinkFilter(onDelta) {
  let state = 'start', buf = '';
  const openTag = '<think>', closeTag = '</think>';
  const openAlt = '<thought>', closeAlt = '</thought>';
  let activeClose = closeTag;
  const emit = t => { if (t) onDelta(t); };
  const trimStartEmit = t => {
    const s = t.replace(/^\s+/, '');
    if (s) { state = 'done'; emit(s); }
  };
  return {
    push(chunk) {
      if (!chunk) return;
      if (state === 'done') { emit(chunk); return; }
      buf += chunk;
      if (state === 'start') {
        const trimmed = buf.trimStart();
        if (!trimmed) return;
        const matchOpen = trimmed.startsWith(openTag) ? openTag : trimmed.startsWith(openAlt) ? openAlt : '';
        if (matchOpen) {
          activeClose = matchOpen === openTag ? closeTag : closeAlt;
          state = 'thinking';
          buf = trimmed.slice(matchOpen.length);
        } else if (openTag.startsWith(trimmed) || openAlt.startsWith(trimmed)) {
          return;
        } else {
          state = 'done';
          emit(buf);
          buf = '';
          return;
        }
      }
      if (state === 'thinking') {
        const end = buf.indexOf(activeClose);
        if (end >= 0) {
          const rest = buf.slice(end + activeClose.length);
          buf = '';
          state = 'after';
          trimStartEmit(rest);
        } else if (buf.length > 20) {
          buf = buf.slice(-16);
        }
      } else if (state === 'after') {
        const rest = buf;
        buf = '';
        trimStartEmit(rest);
      }
    },
    flush() {
      if (state === 'start' && buf) emit(buf);
      else if (state === 'after' && buf.trim()) emit(buf.trimStart());
      buf = '';
      state = 'done';
    },
  };
}

export function createLlmRouter(env = process.env) {
  const cfg = {
    origin: env.APP_ORIGIN || 'https://dear.vercel.app',
    routeStrategy: env.ROUTE_STRATEGY || 'priority',
    geminiApiKey: env.GEMINI_API_KEY || '',
    geminiApiBase: (env.GEMINI_API_BASE || 'https://generativelanguage.googleapis.com/v1beta/openai').replace(/\/+$/, ''),
    geminiChatModels: parseList(env.GEMINI_CHAT_MODELS, [
      'gemma-4-31b-it',
      'gemma-4-26b-a4b-it',
      'gemini-3.1-flash-lite-preview',
      'gemini-3.5-flash-lite',
      'gemini-3-flash-preview',
      'gemini-3.6-flash',
    ]),
    geminiHelperModels: parseList(env.GEMINI_HELPER_MODELS, [
      'gemini-3.1-flash-lite-preview',
      'gemini-3.5-flash-lite',
      'gemini-3-flash-preview',
      'gemini-3.6-flash',
    ]),
    groqApiKey: env.GROQ_API_KEY || '',
    groqApiBase: (env.GROQ_API_BASE || 'https://api.groq.com/openai/v1').replace(/\/+$/, ''),
    groqChatModels: parseList(env.GROQ_CHAT_MODELS, ['llama-3.3-70b-versatile']),
    groqHelperModels: parseList(env.GROQ_HELPER_MODELS, ['llama-3.1-8b-instant']),
    openrouterApiKey: env.OPENROUTER_API_KEY || '',
    openrouterApiBase: (env.OPENROUTER_API_BASE || 'https://openrouter.ai/api/v1').replace(/\/+$/, ''),
    openrouterChatModels: parseList(env.OPENROUTER_CHAT_MODELS, []),
    openrouterHelperModels: parseList(env.OPENROUTER_HELPER_MODELS, []),
  };

  function buildPool(role) {
    const entries = [];
    const add = e => { if (!entries.some(x => x.id === e.id)) entries.push(e); };
    if (cfg.geminiApiKey) {
      const models = role === 'helper' ? cfg.geminiHelperModels : cfg.geminiChatModels;
      for (const model of models) {
        add({
          id: `gemini:${model}`,
          kind: 'gemini',
          base: cfg.geminiApiBase,
          apiKey: cfg.geminiApiKey,
          model,
          supportsReasoningEffort: supportsGeminiReasoningEffort(model),
        });
      }
    }
    if (cfg.groqApiKey) {
      const models = role === 'helper' ? cfg.groqHelperModels : cfg.groqChatModels;
      for (const model of models) {
        add({ id: `groq:${model}`, kind: 'openai', base: cfg.groqApiBase, apiKey: cfg.groqApiKey, model, supportsReasoningEffort: false });
      }
    }
    if (cfg.openrouterApiKey) {
      const models = role === 'helper' ? cfg.openrouterHelperModels : cfg.openrouterChatModels;
      for (const model of models) {
        add({ id: `openrouter:${model}`, kind: 'openai', base: cfg.openrouterApiBase, apiKey: cfg.openrouterApiKey, model, supportsReasoningEffort: false });
      }
    }
    return entries;
  }

  const pools = { chat: buildPool('chat'), helper: buildPool('helper') };
  const cooldowns = new Map();
  const rrCursor = { chat: 0, helper: 0 };

  function getOrderedCandidates(role) {
    const cloud = pools[role] || [];
    if (!cloud.length) return [];
    const now = Date.now();
    let list = cloud;
    if (cfg.routeStrategy === 'round-robin') {
      const start = rrCursor[role] % cloud.length;
      rrCursor[role] = (rrCursor[role] + 1) % cloud.length;
      list = [...cloud.slice(start), ...cloud.slice(0, start)];
    } else if (role === 'chat') {
      const gemma = cloud.filter(p => /^gemma-/i.test(p.model));
      const others = cloud.filter(p => !/^gemma-/i.test(p.model));
      if (gemma.length >= 2) {
        const start = rrCursor[role] % gemma.length;
        rrCursor[role] = (rrCursor[role] + 1) % gemma.length;
        list = [...gemma.slice(start), ...gemma.slice(0, start), ...others];
      }
    }
    const ready = list.filter(p => (cooldowns.get(p.id) || 0) <= now);
    const cooling = list
      .filter(p => (cooldowns.get(p.id) || 0) > now)
      .sort((a, b) => (cooldowns.get(a.id) || 0) - (cooldowns.get(b.id) || 0));
    return [...ready, ...cooling];
  }

  function parseRetryAfterMs(headerVal, defaultMs) {
    if (!headerVal) return defaultMs;
    const secs = Number(headerVal);
    if (Number.isFinite(secs) && secs > 0) return Math.max(10000, Math.min(120000, secs * 1000));
    return defaultMs;
  }

  function isSafetyBlockPayload(text) {
    return /PROHIBITED_CONTENT|SAFETY|content_filter|blocked\s+by\s+safety|harm_category/i.test(text || '');
  }

  async function routedCompletion(messages, opts = {}) {
    const {
      role = 'chat',
      stream = false,
      temperature = 0.85,
      maxTokens = 950,
      signal = null,
      excludeProviders = [],
    } = opts;
    const candidates = getOrderedCandidates(role).filter(provider => !excludeProviders.includes(provider.id));
    if (!candidates.length) throw Error('사용 가능한 AI 모델이 설정되지 않았어요. 관리자에게 문의해 주세요.');

    let lastError = null;
    for (const provider of candidates) {
      if (signal?.aborted) throw Object.assign(Error('요청이 중단되었어요.'), { name: 'AbortError' });
      const headers = { 'Content-Type': 'application/json' };
      if (provider.apiKey) headers.Authorization = 'Bearer ' + provider.apiKey;
      if (provider.id.startsWith('openrouter:')) {
        headers['HTTP-Referer'] = cfg.origin;
        headers['X-Title'] = 'Dear Public';
      }
      const isGemmaCloud = /^gemma-/i.test(provider.model);
      const payload = {
        model: provider.model,
        messages,
        stream,
        temperature: role === 'chat' ? Math.max(temperature, 0.92) : temperature,
        top_p: role === 'chat' ? 0.94 : 0.92,
        max_tokens: isGemmaCloud ? maxTokens + 750 : maxTokens,
      };
      if (provider.kind === 'gemini' && provider.supportsReasoningEffort) {
        payload.reasoning_effort = 'minimal';
      }

      const timeoutController = new AbortController();
      const timer = setTimeout(() => timeoutController.abort(), 18000);
      const combinedSignal = signal ? AbortSignal.any([signal, timeoutController.signal]) : timeoutController.signal;
      try {
        const resp = await fetch(`${provider.base}/chat/completions`, {
          method: 'POST',
          headers,
          body: JSON.stringify(payload),
          signal: combinedSignal,
        });
        clearTimeout(timer);
        if (resp.ok) return { resp, provider };

        const errText = await resp.text().catch(() => '');
        if (resp.status === 400 && isSafetyBlockPayload(errText)) {
          const err = Error(MODERATION_OUTPUT_MSG);
          err.moderated = true;
          throw err;
        }
        if (resp.status === 429) {
          cooldowns.set(provider.id, Date.now() + parseRetryAfterMs(resp.headers.get('retry-after'), 45000));
          lastError = Error('요청이 몰려 잠시 대기 중이에요. 잠시 후 다시 시도해 주세요.');
          continue;
        }
        if ([500, 502, 503, 504].includes(resp.status)) {
          cooldowns.set(provider.id, Date.now() + 20000);
          lastError = Error('AI 서버가 일시적으로 혼잡해요. 잠시 후 다시 시도해 주세요.');
          continue;
        }
        if ([401, 403, 404].includes(resp.status)) {
          cooldowns.set(provider.id, Date.now() + 300000);
          lastError = Error('외부 AI 모델 연결에 문제가 발생했어요.');
          continue;
        }
        cooldowns.set(provider.id, Date.now() + 30000);
        lastError = Error('AI 응답을 가져오지 못했어요.');
      } catch (err) {
        clearTimeout(timer);
        if (err?.moderated) throw err;
        if (signal?.aborted) throw err;
        cooldowns.set(provider.id, Date.now() + 20000);
        lastError = Error('AI 서버에 연결할 수 없어요. 잠시 후 다시 시도해 주세요.');
      }
    }
    throw lastError || Error('AI 서버에 연결할 수 없어요. 잠시 후 다시 시도해 주세요.');
  }

  const incrementalSummaryPrompt = '아래 대화 구간에서 새로 일어난 핵심 사건, 등장인물별 관계·감정 변화, 행동 주체, 확정된 승패·결과, 현재 장소·상태, 약속만 2~4개의 짧은 한국어 불릿(-)으로 간결하게 정리하세요. 없는 내용은 지어내지 말고, 모든 표현은 건전하고 중립적으로 작성하세요.';
  const summarySystemPrompt = '대화 기억을 핵심만 빠짐없이 짧은 불릿 항목 한국어로 정리하세요. 등장인물별 관계·감정 변화, 행동 주체, 확정된 승패·결과·사건, 현재 장소·위치·상태, 약속과 핵심 설정을 간결하게 보존하고 모르는 내용은 지어내지 마세요. 모든 표현은 건전하고 중립적으로 작성하세요.';

  async function summarizeChunk(existingSummary, older, signal = null) {
    const transcript = older.map(m => `${m.role === 'assistant' && m.speaker ? m.speaker : m.role}: ${m.content}`).join('\n');
    const base = (existingSummary || '').trim();
    if (base.length <= 2100) {
      const { resp } = await routedCompletion(
        [{ role: 'system', content: incrementalSummaryPrompt }, { role: 'user', content: `새로 정리할 대화:\n${transcript}` }],
        { role: 'helper', stream: false, temperature: 0.3, maxTokens: 450, signal }
      );
      const value = await resp.json();
      const delta = stripThinkTags(value.choices?.[0]?.message?.content);
      if (!delta || !checkModerationOutput(delta).safe) return '';
      return (base ? base + '\n' + delta : delta).slice(0, 3000);
    }
    const { resp } = await routedCompletion(
      [{ role: 'system', content: summarySystemPrompt }, { role: 'user', content: `기존 기억:\n${base}\n\n새로 정리할 대화:\n${transcript}` }],
      { role: 'helper', stream: false, temperature: 0.3, maxTokens: 650, signal }
    );
    const value = await resp.json();
    const next = stripThinkTags(value.choices?.[0]?.message?.content);
    if (!next || !checkModerationOutput(next).safe) return '';
    return next.slice(0, 3000);
  }

  const worldGenSystemPrompt = [
    '당신은 한국어 캐릭터 롤플레이 앱의 세계관 작가다.',
    '사용자가 적어준 짧은 키워드나 아이디어를 바탕으로, 바로 롤플레이에 활용할 수 있는 매력적이고 입체적인 세계관 설정을 한국어로 작성한다.',
    '작성 규칙:',
    '- 분량: 공백 포함 450~850자 내외(최대 1200자). 너무 장황하거나 목록만 나열하지 말고 자연스러운 문단 3~4개로 구성한다.',
    '- 포함 요소: ① 시대·배경과 공간의 분위기, ② 이 세계만의 핵심 규칙·특징이나 일상, ③ 주요 장소와 이야기가 굴러갈 갈등·흥미 요소.',
    '- 마크다운 기호(#, **, ``` 등)와 메타 설명("여기 세계관입니다:" 등) 없이 바로 세계관 본문만 출력한다.',
    '- 입력된 캐릭터 정보가 있다면 세계관에 자연스럽게 어울리게 분위기를 맞추되, 캐릭터의 성격 설정 자체를 덮어쓰지 않는다.',
    PUBLIC_SAFETY_SYSTEM_RULE,
  ].join('\n');

  async function generateWorldSetting({ idea, characters = [], existingWorld = '' }, signal = null) {
    const charLines = Array.isArray(characters)
      ? characters
        .slice(0, 5)
        .filter(c => c && (c.name || c.persona))
        .map(c => `- ${String(c.name || '미정').slice(0, 40)}${c.age ? ` (${String(c.age).slice(0, 20)})` : ''}: ${String(c.persona || '').replace(/\s+/g, ' ').trim().slice(0, 180)}`)
        .join('\n')
      : '';
    const userPrompt = [
      `사용자 아이디어: ${idea.trim()}`,
      charLines ? `참고할 등장 캐릭터:\n${charLines}` : '',
      existingWorld?.trim() ? `기존 세계관 초안(참고용, 아이디어를 우선 반영):\n${existingWorld.trim().slice(0, 600)}` : '',
      '위 아이디어를 바탕으로 생생하고 건전한 세계관 설정을 바로 쓸 수 있는 본문만 작성해 주세요.',
    ].filter(Boolean).join('\n\n');

    const { resp, provider } = await routedCompletion(
      [{ role: 'system', content: worldGenSystemPrompt }, { role: 'user', content: userPrompt }],
      { role: 'helper', stream: false, temperature: 0.85, maxTokens: 1100, signal }
    );
    const value = await resp.json();
    const choice = value.choices?.[0];
    if (choice?.finish_reason === 'content_filter') {
      const err = Error(MODERATION_OUTPUT_MSG);
      err.moderated = true;
      throw err;
    }
    const worldText = stripThinkTags(choice?.message?.content).replace(/\*\*/g, '').slice(0, 3800);
    if (!worldText) throw Error('세계관을 생성하지 못했어요. 아이디어를 조금 더 구체적으로 적어 주세요.');
    if (!checkModerationOutput(worldText).safe) {
      const err = Error(MODERATION_OUTPUT_MSG);
      err.moderated = true;
      throw err;
    }
    return { worldText, provider: provider.id };
  }

  return { pools, routedCompletion, summarizeChunk, generateWorldSetting };
}
