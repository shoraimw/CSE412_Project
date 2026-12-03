require('reflect-metadata');

const { NestFactory } = require('@nestjs/core');
const { ValidationPipe } = require('@nestjs/common');
const express = require('express');
const { AppModule } = require('./dist/app.module');
const { setDriveRuntimeConfig } = require('./dist/config/runtime-config');
const { getCorsOptions } = require('./dist/config/cors');

let appPromise;

async function getGatewayToken() {
  const apiKey = String(process.env.AI_GATEWAY_API_KEY || '').trim();
  if (apiKey) return apiKey;

  try {
    const { getVercelOidcToken } = await import('@vercel/oidc');
    const token = String(await getVercelOidcToken()).trim();
    if (token) return token;
  } catch (error) {
    const detail = String(error?.message || 'Vercel OIDC token is unavailable').slice(0, 250);
    throw new Error('Vercel AI Gateway authentication is not configured. Enable Vercel OIDC or set AI_GATEWAY_API_KEY. ' + detail);
  }

  throw new Error('Vercel AI Gateway authentication is not configured. Enable Vercel OIDC or set AI_GATEWAY_API_KEY.');
}

async function readProviderResponse(response, provider = 'Vercel AI Gateway') {
  const raw = await response.text();
  let payload = {};
  try {
    payload = raw ? JSON.parse(raw) : {};
  } catch {
    payload = { message: raw };
  }

  if (!response.ok) {
    const detail = payload?.error?.message
      || payload?.message
      || payload?.error?.type
      || provider + ' request failed.';
    throw new Error(provider + ' request failed (' + response.status + '): ' + String(detail).slice(0, 500));
  }
  return payload;
}

async function runGatewayChat(model, input) {
  const response = await fetch('https://ai-gateway.vercel.sh/v1/chat/completions', {
    method: 'POST',
    headers: {
      Authorization: 'Bearer ' + await getGatewayToken(),
      'Content-Type': 'application/json',
    },
    signal: AbortSignal.timeout(10000),
    body: JSON.stringify({
      model: String(process.env.DRIVE_AI_CHAT_MODEL || model || 'zai/glm-4.7-flash').trim(),
      messages: Array.isArray(input.messages) ? input.messages : [],
      ...(Array.isArray(input.tools) && input.tools.length ? { tools: input.tools } : {}),
      ...(input.tool_choice ? { tool_choice: input.tool_choice } : {}),
      ...(Number.isFinite(Number(input.max_tokens)) ? { max_tokens: Number(input.max_tokens) } : {}),
      ...(Number.isFinite(Number(input.temperature)) ? { temperature: Number(input.temperature) } : {}),
      reasoning: { effort: 'low' },
      providerOptions: {
        gateway: {
          only: ['bedrock'],
        },
      },
      stream: false,
    }),
  });

  return readProviderResponse(response, 'Vercel AI Gateway');
}

async function runGatewayTranscription(model, input) {
  const audio = String(input.audio || '').trim();
  if (!audio) throw new Error('AI Gateway transcription received an empty audio recording.');

  const rawMediaType = String(input.mediaType || 'audio/webm').split(';')[0].trim().toLowerCase();
  const mediaTypeAliases = {
    'audio/x-wav': 'audio/wav',
    'audio/mp3': 'audio/mpeg',
    'audio/m4a': 'audio/mp4',
  };
  const mediaType = mediaTypeAliases[rawMediaType] || rawMediaType;
  const supportedTypes = new Set([
    'audio/webm',
    'audio/wav',
    'audio/mpeg',
    'audio/mp4',
    'audio/ogg',
    'audio/flac',
  ]);
  if (!supportedTypes.has(mediaType)) {
    throw new Error('Unsupported voice recording format: ' + mediaType + '. Please use WebM or MP4 audio.');
  }

  const response = await fetch('https://ai-gateway.vercel.sh/v4/ai/transcription-model', {
    method: 'POST',
    headers: {
      Authorization: 'Bearer ' + await getGatewayToken(),
      'ai-gateway-protocol-version': '0.0.1',
      'ai-transcription-model-specification-version': '4',
      'ai-model-id': String(process.env.DRIVE_AI_TRANSCRIBE_MODEL || model || 'openai/gpt-transcribe').trim(),
      'Content-Type': 'application/json',
    },
    signal: AbortSignal.timeout(22000),
    body: JSON.stringify({ audio, mediaType }),
  });

  const result = await readProviderResponse(response, 'Vercel AI Gateway transcription');
  const transcript = String(result.text || '').trim();
  if (!transcript) throw new Error('Vercel AI Gateway transcription returned no transcript.');

  const language = String(result.language || input.language || 'auto').toLowerCase().split('-')[0];
  const duration = Number(result.durationInSeconds);
  return {
    text: transcript,
    language,
    transcription_info: {
      language,
      ...(Number.isFinite(duration) ? { duration } : {}),
    },
  };
}

const gatewayApi = {
  run(model, input) {
    const payload = input || {};
    if (payload.task === 'transcribe' || /transcrib|whisper/i.test(String(model || ''))) {
      return runGatewayTranscription(model, payload);
    }
    return runGatewayChat(model, payload);
  },
};

async function bootstrap() {
  setDriveRuntimeConfig({
    supabaseUrl: process.env.SUPABASE_URL || '',
    supabaseAnonKey: process.env.SUPABASE_ANON_KEY || '',
    supabaseServiceRoleKey: process.env.SUPABASE_SERVICE_ROLE_KEY || '',
    corsOrigin: process.env.CORS_ORIGIN || 'https://drive-ewu.vercel.app',
    appBaseUrl: process.env.DRIVE_PUBLIC_URL || 'https://drive-ewu.vercel.app',
    driveFareFinalizationSecret: process.env.DRIVE_FARE_FINALIZATION_SECRET || '',
    driveBkashNumber: process.env.DRIVE_BKASH_NUMBER || '',
    twilioAccountSid: process.env.TWILIO_ACCOUNT_SID || '',
    twilioAuthToken: process.env.TWILIO_AUTH_TOKEN || '',
    twilioFromNumber: process.env.TWILIO_FROM_NUMBER || '',
    ai: gatewayApi,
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
