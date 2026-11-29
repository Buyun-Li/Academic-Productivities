// Rewrite suggestions from a language model running on this computer through Ollama
// (https://ollama.com). Nothing leaves the computer. Optional: if Ollama is not running,
// the rest of Folio works as usual.
import { getSettings } from './config.js';
import { HttpError } from './projects.js';

export const MODES = {
  grammar: 'Fix grammar, spelling, and punctuation only. Change as little as possible.',
  concise: 'Make it more concise. Remove filler and redundancy while keeping every technical claim.',
  clear: 'Make it clearer and easier to read for an expert audience. Prefer active voice and shorter sentences.',
  formal: 'Make the tone suitable for a peer-reviewed journal article.',
  response: 'Rewrite as a polite, precise reply to a peer reviewer: thank them briefly, state what was changed, and where.',
};

function systemPrompt() {
  return [
    'You are a careful copy editor for academic papers written in LaTeX.',
    'Rules:',
    '- Keep every LaTeX command, environment, \\cite{...}, \\ref{...}, \\label{...}, and all math ($...$, \\[...\\]) exactly as written.',
    '- Keep comments that start with % exactly as written, including tags like %@R1.2.',
    '- Do not add new facts, results, or citations.',
    '- Reply with only the rewritten text: no preamble, no explanation, no quotes, no code fences.',
  ].join('\n');
}

async function ollama(pathname, body, timeoutMs = 180000) {
  const { ollamaUrl } = getSettings();
  const url = new URL(pathname, ollamaUrl.endsWith('/') ? ollamaUrl : `${ollamaUrl}/`);
  if (!['127.0.0.1', 'localhost', '::1', '[::1]'].includes(url.hostname)) {
    throw new HttpError(400, 'For privacy, the rewrite model must run on this computer (localhost).');
  }
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method: body ? 'POST' : 'GET',
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
      signal: ctrl.signal,
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      if (res.status === 404 && /model/i.test(text)) {
        throw new HttpError(400, `Ollama does not have the model "${getSettings().ollamaModel}". Open a terminal and run: ollama pull ${getSettings().ollamaModel}`);
      }
      throw new HttpError(502, `Ollama error ${res.status}: ${text.slice(0, 200)}`);
    }
    return await res.json();
  } catch (e) {
    if (e instanceof HttpError) throw e;
    if (e.name === 'AbortError') throw new HttpError(504, 'The rewrite model took too long. Try a shorter selection or a smaller model.');
    throw new HttpError(503, 'Ollama is not running. Install it from https://ollama.com, run "ollama pull llama3.1:8b" once, and try again.');
  } finally {
    clearTimeout(timer);
  }
}

export async function rewriteStatus() {
  try {
    const tags = await ollama('api/tags', null, 4000);
    const models = (tags.models || []).map((m) => m.name);
    const wanted = getSettings().ollamaModel;
    return { running: true, models, modelInstalled: models.some((m) => m === wanted || m.split(':')[0] === wanted) };
  } catch (e) {
    return { running: false, models: [], error: e.message };
  }
}

/** Strip wrappers that models sometimes add despite instructions. */
export function cleanModelOutput(text, original) {
  let out = String(text || '').trim();
  out = out.replace(/^```[a-zA-Z]*\n([\s\S]*?)\n```$/m, '$1').trim();
  out = out.replace(/^(here is|here's|sure[,!]?)[^\n]*:\s*\n/i, '').trim();
  if (/^".*"$/s.test(out) && !/^"/.test(original.trim())) out = out.slice(1, -1);
  // Keep the original's leading/trailing whitespace so the edit drops in cleanly.
  const lead = original.match(/^\s*/)[0];
  const trail = original.match(/\s*$/)[0];
  return lead + out + trail;
}

export async function rewrite(text, mode, instruction) {
  if (!text || !text.trim()) throw new HttpError(400, 'Select some text to rewrite first.');
  if (text.length > 12000) throw new HttpError(400, 'Select a shorter passage (up to about two pages).');
  const task = mode === 'custom' ? String(instruction || '').trim() : MODES[mode];
  if (!task) throw new HttpError(400, 'Choose what kind of rewrite you want.');
  const { ollamaModel } = getSettings();
  const r = await ollama('api/chat', {
    model: ollamaModel,
    stream: false,
    options: { temperature: 0.2 },
    messages: [
      { role: 'system', content: systemPrompt() },
      { role: 'user', content: `${task}\n\nText:\n${text}` },
    ],
  });
  const suggestion = cleanModelOutput(r.message?.content, text);
  return { suggestion, model: ollamaModel };
}
