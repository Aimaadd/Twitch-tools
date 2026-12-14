const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const DEFAULT_TIMEOUT_MS = 60_000;
const MAX_PROMPT_LENGTH = 400;

const ASPECT_DIMENSIONS = {
  '1:1': { width: 1024, height: 1024, openai: '1024x1024', dalle3: '1024x1024' },
  '16:9': { width: 1280, height: 720, openai: '1536x1024', dalle3: '1792x1024' },
  '9:16': { width: 720, height: 1280, openai: '1024x1536', dalle3: '1024x1792' },
};

function extFromMimeOrMagic(mime, buf) {
  const m = String(mime || '').toLowerCase();
  if (m.includes('jpeg') || m.includes('jpg')) return '.jpg';
  if (m.includes('webp')) return '.webp';
  if (m.includes('gif')) return '.gif';
  if (m.includes('png')) return '.png';
  if (buf && buf.length >= 12) {
    if (buf[0] === 0xff && buf[1] === 0xd8) return '.jpg';
    if (buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') return '.webp';
    if (buf.subarray(0, 3).toString('ascii') === 'GIF') return '.gif';
  }
  return '.png';
}

function containsBlockedWord(prompt, blockedWords) {
  if (!Array.isArray(blockedWords) || !blockedWords.length) return false;
  const lower = prompt.toLowerCase();
  return blockedWords.some((raw) => {
    const word = String(raw || '').trim().toLowerCase();
    return word.length > 0 && lower.includes(word);
  });
}

function sanitizePrompt(raw) {
  return String(raw || '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_PROMPT_LENGTH);
}

class ImageGenerator {
  constructor({ mediaDir, fetchImpl = globalThis.fetch } = {}) {
    this.mediaDir = mediaDir;
    this.fetchImpl = fetchImpl;
  }

  async fetchWithTimeout(url, options = {}, timeoutMs = DEFAULT_TIMEOUT_MS) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      return await this.fetchImpl(url, { ...options, signal: controller.signal });
    } finally {
      clearTimeout(timer);
    }
  }

  saveBuffer(buf, mime) {
    fs.mkdirSync(this.mediaDir, { recursive: true });
    const ext = extFromMimeOrMagic(mime, buf);
    const file = `subimg_${Date.now()}_${crypto.randomBytes(4).toString('hex')}${ext}`;
    fs.writeFileSync(path.join(this.mediaDir, file), buf);
    return file;
  }

  release(file) {
    if (!file) return;
    const full = path.join(this.mediaDir, path.basename(String(file)));
    fs.rm(full, { force: true }, () => {});
  }

  async generate(rawPrompt, cfg = {}) {
    const prompt = sanitizePrompt(rawPrompt);
    if (!prompt) return { ok: false, error: 'empty_prompt' };
    if (containsBlockedWord(prompt, cfg.blockedWords)) {
      return { ok: false, error: 'blocked' };
    }

    const provider = String(cfg.provider || 'pollinations').toLowerCase();
    const aspectRatio = ASPECT_DIMENSIONS[cfg.aspectRatio] ? cfg.aspectRatio : '1:1';

    try {
      let result;
      switch (provider) {
        case 'openai':
          result = await this.generateOpenAI(prompt, cfg, aspectRatio);
          break;
        case 'gemini':
          result = await this.generateGemini(prompt, cfg, aspectRatio);
          break;
        case 'custom':
          result = await this.generateCustom(prompt, cfg, aspectRatio);
          break;
        case 'pollinations':
        default:
          result = await this.generatePollinations(prompt, cfg, aspectRatio);
          break;
      }

      if (!result.ok) return result;
      if (!result.buffer || result.buffer.length < 128) {
        return { ok: false, error: 'invalid_image' };
      }
      const file = this.saveBuffer(result.buffer, result.mime);
      return { ok: true, file, prompt };
    } catch (err) {
      if (err?.name === 'AbortError') return { ok: false, error: 'timeout' };
      return { ok: false, error: 'failed', detail: String(err?.message || err).slice(0, 200) };
    }
  }

  async generatePollinations(prompt, cfg, aspectRatio) {
    const dims = ASPECT_DIMENSIONS[aspectRatio];
    const model = String(cfg.model || 'flux').trim() || 'flux';
    const apiKey = String(cfg.apiKey || '').trim();
    const seed = crypto.randomInt(1, 2_147_483_647);
    const params = new URLSearchParams({
      model,
      width: String(dims.width),
      height: String(dims.height),
      nologo: 'true',
      safe: 'true',
      seed: String(seed),
    });

    const headers = {};
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

    const encoded = encodeURIComponent(prompt);
    let res = await this.fetchWithTimeout(`https://gen.pollinations.ai/image/${encoded}?${params}`, { headers });

    // Fallback to legacy public endpoint when no key is configured and gen.pollinations.ai requires auth.
    if (!apiKey && (res.status === 401 || res.status === 403)) {
      res = await this.fetchWithTimeout(`https://image.pollinations.ai/prompt/${encoded}?${params}`);
    }

    if (!res.ok) {
      if (res.status === 401 || res.status === 403) return { ok: false, error: 'auth' };
      if (res.status === 429) return { ok: false, error: 'rate_limit' };
      const detail = (await res.text().catch(() => '')).slice(0, 200);
      return { ok: false, error: 'failed', detail: detail || `HTTP ${res.status}` };
    }

    const mime = res.headers.get('content-type') || 'image/jpeg';
    if (!mime.toLowerCase().startsWith('image/')) {
      return { ok: false, error: 'invalid_image', detail: `Unexpected content-type: ${mime}` };
    }
    const buffer = Buffer.from(await res.arrayBuffer());
    return { ok: true, buffer, mime };
  }

  async generateOpenAI(prompt, cfg, aspectRatio) {
    const apiKey = String(cfg.apiKey || '').trim();
    if (!apiKey) return { ok: false, error: 'missing_api_key' };

    const model = String(cfg.model || 'gpt-image-1').trim() || 'gpt-image-1';
    const dims = ASPECT_DIMENSIONS[aspectRatio];
    const isDalle3 = model.startsWith('dall-e');
    const body = {
      model,
      prompt,
      n: 1,
      size: isDalle3 ? dims.dalle3 : dims.openai,
    };
    if (isDalle3) body.response_format = 'b64_json';

    const res = await this.fetchWithTimeout('https://api.openai.com/v1/images/generations', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify(body),
    });

    const data = await res.json().catch(() => null);
    if (!res.ok) {
      const code = data?.error?.code || '';
      const msg = data?.error?.message || `HTTP ${res.status}`;
      if (res.status === 401 || res.status === 403) return { ok: false, error: 'auth', detail: msg };
      if (res.status === 429) return { ok: false, error: 'rate_limit', detail: msg };
      if (/content_policy|moderation|safety/i.test(`${code} ${msg}`)) {
        return { ok: false, error: 'blocked', detail: msg };
      }
      return { ok: false, error: 'failed', detail: msg.slice(0, 200) };
    }

    return this.extractOpenAIImage(data);
  }

  async extractOpenAIImage(data) {
    const item = data?.data?.[0];
    if (item?.b64_json) {
      return { ok: true, buffer: Buffer.from(item.b64_json, 'base64'), mime: 'image/png' };
    }
    if (item?.url) {
      const imgRes = await this.fetchWithTimeout(item.url);
      if (!imgRes.ok) return { ok: false, error: 'failed', detail: `HTTP ${imgRes.status}` };
      return {
        ok: true,
        buffer: Buffer.from(await imgRes.arrayBuffer()),
        mime: imgRes.headers.get('content-type') || 'image/png',
      };
    }
    if (typeof data?.image === 'string') {
      return { ok: true, buffer: Buffer.from(data.image, 'base64'), mime: 'image/png' };
    }
    return { ok: false, error: 'invalid_image' };
  }

  async generateGemini(prompt, cfg, aspectRatio) {
    const apiKey = String(cfg.apiKey || '').trim();
    if (!apiKey) return { ok: false, error: 'missing_api_key' };

    const model = String(cfg.model || 'gemini-2.5-flash-image').trim() || 'gemini-2.5-flash-image';
    const isImagen = model.toLowerCase().startsWith('imagen-');
    const url = isImagen
      ? `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:predict`
      : `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;

    const payload = isImagen
      ? {
          instances: [{ prompt }],
          parameters: { sampleCount: 1, aspectRatio },
        }
      : {
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: {
            responseModalities: ['IMAGE'],
            imageConfig: { aspectRatio },
          },
        };

    const res = await this.fetchWithTimeout(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey,
      },
      body: JSON.stringify(payload),
    });

    const data = await res.json().catch(() => null);
    if (!res.ok) {
      const msg = data?.error?.message || `HTTP ${res.status}`;
      if (res.status === 401 || res.status === 403) return { ok: false, error: 'auth', detail: msg };
      if (res.status === 429) return { ok: false, error: 'rate_limit', detail: msg };
      if (/safety|blocked|prohibited/i.test(msg)) return { ok: false, error: 'blocked', detail: msg };
      return { ok: false, error: 'failed', detail: msg.slice(0, 200) };
    }

    if (isImagen) {
      const pred = data?.predictions?.[0];
      if (!pred?.bytesBase64Encoded) return { ok: false, error: 'blocked' };
      return {
        ok: true,
        buffer: Buffer.from(pred.bytesBase64Encoded, 'base64'),
        mime: pred.mimeType || 'image/png',
      };
    }

    const candidate = data?.candidates?.[0];
    if (/SAFETY|PROHIBITED|BLOCKLIST|IMAGE_SAFETY/i.test(candidate?.finishReason || '')) {
      return { ok: false, error: 'blocked' };
    }
    const part = candidate?.content?.parts?.find((p) => p?.inlineData?.data);
    if (!part) return { ok: false, error: 'blocked' };
    return {
      ok: true,
      buffer: Buffer.from(part.inlineData.data, 'base64'),
      mime: part.inlineData.mimeType || 'image/png',
    };
  }

  async generateCustom(prompt, cfg, aspectRatio) {
    const endpoint = String(cfg.customEndpoint || '').trim();
    if (!/^https?:\/\//i.test(endpoint)) {
      return { ok: false, error: 'invalid_endpoint' };
    }

    const headers = { 'Content-Type': 'application/json' };
    const apiKey = String(cfg.apiKey || '').trim();
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

    const dims = ASPECT_DIMENSIONS[aspectRatio];
    const body = {
      prompt,
      model: String(cfg.model || '').trim() || undefined,
      n: 1,
      size: dims.openai,
      width: dims.width,
      height: dims.height,
    };

    const res = await this.fetchWithTimeout(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
    });

    if (!res.ok) {
      if (res.status === 401 || res.status === 403) return { ok: false, error: 'auth' };
      if (res.status === 429) return { ok: false, error: 'rate_limit' };
      const detail = (await res.text().catch(() => '')).slice(0, 200);
      return { ok: false, error: 'failed', detail: detail || `HTTP ${res.status}` };
    }

    const mime = res.headers.get('content-type') || '';
    if (mime.toLowerCase().startsWith('image/')) {
      return { ok: true, buffer: Buffer.from(await res.arrayBuffer()), mime };
    }

    const data = await res.json().catch(() => null);
    return this.extractOpenAIImage(data);
  }
}

module.exports = { ImageGenerator, containsBlockedWord, sanitizePrompt };
