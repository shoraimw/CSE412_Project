require('reflect-metadata');

const { NestFactory } = require('@nestjs/core');
const { ValidationPipe } = require('@nestjs/common');
const express = require('express');
const { AppModule } = require('./dist/app.module');
const { setDriveRuntimeConfig } = require('./dist/config/runtime-config');
const { getCorsOptions } = require('./dist/config/cors');

let appPromise;

async function readProviderResponse(response, provider = 'AI provider') {
  const raw = await response.text();
  let payload = {};
  try {
    payload = raw ? JSON.parse(raw) : {};
  } catch {
    payload = { message: raw };
  }

  if (!response.ok) {
    const detail = payload?.error?.message || payload?.message || provider + ' request failed.';
    throw new Error(provider + ' request failed (' + response.status + '): ' + String(detail).slice(0, 500));
  }
  return payload;
}

async function runGeminiChat(input) {
  const apiKey = String(process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey) throw new Error('GEMINI_API_KEY is not configured.');

  const response = await fetch('https://generativelanguage.googleapis.com/v1beta/openai/chat/completions', {
    method: 'POST',
    headers: {
      Authorization: 'Bearer ' + apiKey,
      'Content-Type': 'application/json',
    },
    signal: AbortSignal.timeout(45000),
    body: JSON.stringify({
      model: process.env.GEMINI_MODEL || 'gemini-3.6-flash',
      messages: input.messages,
      ...(Array.isArray(input.tools) && input.tools.length ? { tools: input.tools } : {}),
      ...(input.tool_choice ? { tool_choice: input.tool_choice } : {}),
      ...(typeof input.parallel_tool_calls === 'boolean' ? { parallel_tool_calls: input.parallel_tool_calls } : {}),
      ...(Number.isFinite(Number(input.max_tokens)) ? { max_tokens: Number(input.max_tokens) } : {}),
      ...(Number.isFinite(Number(input.temperature)) ? { temperature: Number(input.temperature) } : {}),
      reasoning_effort: 'low',
    }),
  });

  return readProviderResponse(response, 'Gemini API');
}

async function runGeminiTranscription(input) {
  const apiKey = String(process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey) throw new Error('GEMINI_API_KEY is not configured.');

  const audio = String(input.audio || '').trim();
  if (!audio) throw new Error('Gemini transcription received an empty audio recording.');

  const model = String(process.env.GEMINI_TRANSCRIBE_MODEL || 'gemini-3.6-flash').trim();
  const mediaType = String(input.mediaType || 'audio/webm').split(';')[0].trim().toLowerCase();
  const supportedTypes = new Set([
    'audio/webm', 'audio/wav', 'audio/x-wav', 'audio/mpeg', 'audio/mp3',
    'audio/mp4', 'audio/m4a', 'audio/ogg', 'audio/flac', 'audio/aac',
  ]);
  const mimeType = supportedTypes.has(mediaType) ? mediaType : 'audio/webm';
  const context = String(input.initial_prompt || '').trim();
  const language = String(input.language || '').trim();
  const prompt = [
    'Transcribe the attached speech accurately and verbatim.',
    'Return only the spoken words as plain text. Do not answer the speaker, summarize, translate, or add explanations.',
    'Keep the original spoken language. If the speaker uses Bangla, write natural Bengali script; if the speaker uses Banglish/English, preserve the spoken wording.',
    language && language !== 'auto' ? 'The expected spoken language is ' + language + '.' : 'Automatically detect the spoken language.',
    context ? 'Vocabulary and location-name context: ' + context : '',
  ].filter(Boolean).join(' ');

  const response = await fetch(
    'https://generativelanguage.googleapis.com/v1beta/models/' + encodeURIComponent(model) + ':generateContent',
    {
      method: 'POST',
      headers: {
        'x-goog-api-key': apiKey,
        'Content-Type': 'application/json',
      },
      signal: AbortSignal.timeout(50000),
      body: JSON.stringify({
        contents: [{
          role: 'user',
          parts: [
            { text: prompt },
            { inlineData: { mimeType, data: audio } },
          ],
        }],
        generationConfig: {
          temperature: 0,
          maxOutputTokens: 2048,
        },
      }),
    },
  );

  const result = await readProviderResponse(response, 'Gemini transcription');
  const transcript = (result.candidates?.[0]?.content?.parts || [])
    .map(part => typeof part.text === 'string' ? part.text : '')
    .filter(Boolean)
    .join(' ')
    .trim();

  if (!transcript) {
    const reason = result.candidates?.[0]?.finishReason || result.promptFeedback?.blockReason || 'empty model response';
    throw new Error('Gemini transcription returned no transcript (' + String(reason) + ').');
  }

  return {
    text: transcript,
    language: language || 'auto',
    transcription_info: { language: language || 'auto' },
  };
}

const geminiApi = {
  run(model, input) {
    if (!process.env.GEMINI_API_KEY) {
      throw new Error('GEMINI_API_KEY is not configured.');
    }
    if (input?.task === 'transcribe' || String(model).toLowerCase().includes('whisper')) {
      return runGeminiTranscription(input || {});
    }
    return runGeminiChat(input || {});
  },
};

async function bootstrap() {
  setDriveRuntimeConfig({
    supabaseUrl: process.env.SUPABASE_URL || '',
    supabaseAnonKey: process.env.SUPABASE_ANON_KEY || '',
    supabaseServiceRoleKey: process.env.SUPABASE_SERVICE_ROLE_KEY || '',
    corsOrigin: process.env.CORS_ORIGIN || 'https://drive-platform-rouge.vercel.app',
    appBaseUrl: process.env.DRIVE_PUBLIC_URL || 'https://drive-platform-rouge.vercel.app',
    driveFareFinalizationSecret: process.env.DRIVE_FARE_FINALIZATION_SECRET || '',
    driveBkashNumber: process.env.DRIVE_BKASH_NUMBER || '',
    ai: geminiApi,
    nodeEnv: 'production',
  });

  const app = await NestFactory.create(AppModule, {
    bodyParser: false,
    logger: ['error', 'warn'],
  });

  app.use(express.json({ limit: '4mb' }));
  app.use(express.urlencoded({ extended: true, limit: '4mb' }));
  app.setGlobalPrefix('api');
  app.enableCors(getCorsOptions());
  app.useGlobalPipes(new ValidationPipe({
    whitelist: true,
    forbidNonWhitelisted: true,
    transform: true,
    transformOptions: { enableImplicitConversion: true },
  }));

  await app.init();
  return app.getHttpAdapter().getInstance();
}

function restoreApiPath(req) {
  const url = new URL(req.url || '/', 'http://localhost');
  if (url.pathname !== '/api/drive' || !url.searchParams.has('__drive_path')) return;

  const apiPath = String(url.searchParams.get('__drive_path') || '').replace(/^\/+/, '');
  const query = new URLSearchParams(url.searchParams);
  query.delete('__drive_path');
  req.url = '/api/' + apiPath + (query.size ? '?' + query.toString() : '');
}

module.exports = async (req, res) => {
  try {
    restoreApiPath(req);
    res.setHeader('Cache-Control', 'no-store');

    appPromise ||= bootstrap().catch(error => {
      appPromise = undefined;
      throw error;
    });

    const app = await appPromise;
    return app(req, res);
  } catch (error) {
    console.error('DRIVE Vercel API initialization failed:', error?.message || 'Unknown error');
    if (!res.headersSent) {
      res.statusCode = 500;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      res.end(JSON.stringify({ message: 'DRIVE API initialization failed. Please try again shortly.' }));
    }
  }
};
