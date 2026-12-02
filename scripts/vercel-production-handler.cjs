require('reflect-metadata');

const { AsyncLocalStorage } = require('node:async_hooks');
const { NestFactory } = require('@nestjs/core');
const { ValidationPipe } = require('@nestjs/common');
const express = require('express');
const { AppModule } = require('./dist/app.module');
const { setDriveRuntimeConfig } = require('./dist/config/runtime-config');
const { getCorsOptions } = require('./dist/config/cors');

const aiRequestContext = new AsyncLocalStorage();
let appPromise;

function gatewayToken() {
  const token = process.env.AI_GATEWAY_API_KEY || aiRequestContext.getStore() || process.env.VERCEL_OIDC_TOKEN;
  if (!token) {
    throw new Error('Vercel AI Gateway authentication is missing. Enable Vercel OIDC for this project.');
  }
  return token;
}

async function readGatewayResponse(response, provider = 'AI Gateway') {
  const raw = await response.text();
  let payload = {};
  try {
    payload = raw ? JSON.parse(raw) : {};
  } catch {
    payload = { message: raw };
  }

  if (!response.ok) {
    const detail = payload?.error?.message || payload?.message || 'AI Gateway request failed.';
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

  return readGatewayResponse(response, 'Gemini API');
}

async function runGatewayChat(model, input) {
  const response = await fetch('https://ai-gateway.vercel.sh/v1/chat/completions', {
    method: 'POST',
    headers: {
      Authorization: 'Bearer ' + gatewayToken(),
      'Content-Type': 'application/json',
    },
    signal: AbortSignal.timeout(45000),
    body: JSON.stringify({
      model: String(model || 'zai/glm-4.7-flash'),
      messages: input.messages,
      ...(Array.isArray(input.tools) && input.tools.length ? { tools: input.tools } : {}),
      ...(input.tool_choice ? { tool_choice: input.tool_choice } : {}),
      ...(typeof input.parallel_tool_calls === 'boolean' ? { parallel_tool_calls: input.parallel_tool_calls } : {}),
      ...(Number.isFinite(Number(input.max_tokens)) ? { max_tokens: Number(input.max_tokens) } : {}),
      ...(Number.isFinite(Number(input.temperature)) ? { temperature: Number(input.temperature) } : {}),
      reasoning: { effort: 'none' },
      providerOptions: {
        gateway: {
          only: ['bedrock'],
          zeroDataRetention: true,
        },
      },
    }),
  });

  return readGatewayResponse(response);
}

async function runGatewayTranscription(input) {
  const response = await fetch('https://ai-gateway.vercel.sh/v4/ai/transcription-model', {
    method: 'POST',
    headers: {
      Authorization: 'Bearer ' + gatewayToken(),
      'ai-gateway-protocol-version': '0.0.1',
      'ai-transcription-model-specification-version': '4',
      'ai-model-id': 'openai/gpt-transcribe',
      'Content-Type': 'application/json',
    },
    signal: AbortSignal.timeout(50000),
    body: JSON.stringify({
      audio: String(input.audio || ''),
      mediaType: String(input.mediaType || 'audio/webm'),
    }),
  });

  const result = await readGatewayResponse(response);
  return {
    text: String(result.text || ''),
    language: result.language || 'auto',
    transcription_info: {
      language: result.language || 'auto',
      duration: result.durationInSeconds,
    },
  };
}

const vercelAiGateway = {
  run(model, input) {
    if (input?.task === 'transcribe' || String(model).toLowerCase().includes('whisper')) {
      return runGatewayTranscription(input || {});
    }
    if (process.env.GEMINI_API_KEY) {
      return runGeminiChat(input || {});
    }
    return runGatewayChat(model, input || {});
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
    ai: vercelAiGateway,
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
    const rawToken = req.headers['x-vercel-oidc-token'];
    const oidcToken = Array.isArray(rawToken) ? rawToken[0] : String(rawToken || '');
    return aiRequestContext.run(oidcToken, () => app(req, res));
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
