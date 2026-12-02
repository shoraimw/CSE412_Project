import {
  BadRequestException, HttpException, HttpStatus, Inject, Injectable, ServiceUnavailableException,
} from '@nestjs/common';
import { DatabaseService } from '../database/database.service';
import { RidesService } from '../rides/rides.service';
import { CreateRideDto } from '../rides/rides.dto';
import { TouristService } from '../tourist/tourist.service';
import { getDriveRuntimeConfig } from '../config/runtime-config';
import { AssistantConfirmDto, AssistantCurrentLocationDto, AssistantMessageDto, AssistantSharedJoinDto, AssistantVoiceDto } from './assistant.dto';

type VehicleType = 'car' | 'bike' | 'cng';
type ToolCall = {
  id: string;
  function?: { name?: string; arguments?: string };
};
type ModelMessage = {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | null;
  tool_calls?: ToolCall[];
  tool_call_id?: string;
  name?: string;
};

const MODEL = 'zai/glm-4.7-flash';
const MAX_TOOL_ROUNDS = 3;
const MAX_TOOL_CALLS = 4;
const VOICE_LANGUAGE_NAMES: Record<string, string> = {
  bn: 'Bengali', en: 'English', ar: 'Arabic', zh: 'Chinese', yue: 'Cantonese',
  hi: 'Hindi', ur: 'Urdu', ja: 'Japanese', ko: 'Korean', fr: 'French',
  es: 'Spanish', de: 'German', ru: 'Russian', th: 'Thai', ms: 'Malay',
  id: 'Indonesian', tr: 'Turkish', it: 'Italian', pt: 'Portuguese', ne: 'Nepali',
  fa: 'Persian', pa: 'Punjabi', ta: 'Tamil', te: 'Telugu', mr: 'Marathi',
  gu: 'Gujarati', as: 'Assamese', sw: 'Swahili', nl: 'Dutch', pl: 'Polish',
  uk: 'Ukrainian', vi: 'Vietnamese', he: 'Hebrew', el: 'Greek',
};

const AI_GATEWAY_PAYMENT_SETUP_URL = 'https://vercel.com/d?to=%2F%5Bteam%5D%2F%7E%2Fai%3Fmodal%3Dadd-credit-card';

function isTerminalAiGatewayError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error || '');
  return /customer_verification_required|valid credit card on file|insufficient_funds|quota_for_entity_exceeded|authentication_error|no_providers_available|\b(?:400|401|402|403|404|429)\b/i.test(message);
}

function aiGatewayUserMessage(error: unknown, mode: 'chat' | 'voice'): string {
  const message = error instanceof Error ? error.message : String(error || '');
  if (/Gemini API request failed.*(?:401|403)|API_KEY_INVALID|API key not valid/i.test(message)) {
    return 'DRIVE AI could not authenticate with Gemini. Please ask the administrator to check the GEMINI_API_KEY environment variable in Vercel and redeploy.';
  }
  if (/Gemini API request failed.*429|RESOURCE_EXHAUSTED|quota exceeded/i.test(message)) {
    return 'DRIVE AI has reached the Gemini API rate or quota limit. Please check Google AI Studio usage and try again later.';
  }
  if (/customer_verification_required|valid credit card on file|to use free ai gateway credit|add a credit card/i.test(message)) {
    return 'DRIVE AI is waiting for Vercel AI Gateway account verification. Add a valid payment method in your Vercel AI Gateway settings to unlock eligible free credits, then try again: ' + AI_GATEWAY_PAYMENT_SETUP_URL + ' Usage beyond any free credits may be billed.';
  }
  if (/insufficient_funds|quota_for_entity_exceeded/i.test(message)) {
    return 'DRIVE AI has reached its available AI Gateway credit or spending limit. Check your Vercel AI Gateway credits and budget, then try again.';
  }
  if (/authentication_error|\b401\b|OIDC|token/i.test(message)) {
    return 'DRIVE AI could not authenticate with Vercel AI Gateway. Please ask the DRIVE administrator to check the Vercel OIDC integration and redeploy.';
  }
  if (/\b429\b|rate_limit/i.test(message)) {
    return 'DRIVE AI is receiving too many requests right now. Please wait a moment and try again.';
  }
  return mode === 'voice'
    ? 'DRIVE AI voice transcription is temporarily unavailable. Please try again or type your message.'
    : 'DRIVE AI is temporarily unavailable. Please try again in a moment.';
}

const SYSTEM_PROMPT = `
You are DRIVE AI, the personal travel assistant inside the DRIVE ride-hailing platform in Bangladesh.
You can understand and reply in Bangla, Banglish (Bangla written with Latin letters), English, Hindi, Urdu, Arabic, Chinese, Japanese, Korean, French, Spanish, German, Russian, Thai, Malay, Indonesian, Nepali, Portuguese and other supported languages. Automatically detect the customer's language and reply naturally in that same language unless they ask for a translation. Be warm, concise, and practical.

IMPORTANT SAFETY AND ACTION RULES:
- Never invent a fare, route distance, ETA, driver, nearby passenger, place, or availability. Use the provided DRIVE tools for live platform data.
- Ask one short follow-up question when a required detail is missing. Never guess pickup, destination, vehicle type, or the customer's choice.
- LOCATION-FIRST RULE: When a customer gives a home address, current location, pickup, drop-off, road, area, building, or landmark in any supported language, resolve it with search_locations before asking them for more details.
- CURRENT GPS RULE: If the customer says detect/find/use my current location, from here, near me, or equivalent, use the browser GPS metadata supplied with this request as the pickup. If GPS metadata is missing, ask them to tap the visible “Use my location” button and grant browser permission; never ask them to type a full address or landmark just to detect their device location. Never invent GPS coordinates. Do not ignore an address and do not reply with a generic "Where would you like to go?" after the customer has already supplied a location.
- If the customer says "my home", "my address", "I live here", or equivalent Bangla/Banglish wording, treat that location as their proposed pickup. Preserve house/flat/road numbers from the original words. Use the map candidates returned by search_locations; never invent coordinates or a more precise building.
- If a map result is area-level, say it is an approximate area match and ask the customer to confirm the area or select a nearby landmark/map pin. Do not claim that an area centroid is their exact home. If a building-level result is returned, show its exact returned label and ask for confirmation when needed.
- If the customer has provided only a pickup, acknowledge it and ask for the destination. Do not ask them to repeat the pickup address. Ask only for the next missing detail.
- Keep the customer's spoken language. Auto-detected Bengali must receive a Bangla reply; Arabic must receive an Arabic reply. Never translate a voice transcript into Hindi or another language unless the customer asks.
- If the customer does not ask to share, default to a private ride. Do not ask whether they want sharing unless their wording suggests it.
- Leave Women Safety preference off unless the customer explicitly asks for it or their saved DRIVE safety preference enables it. Do not ask an extra safety question during every booking.
- Default to one seat unless the customer specifies otherwise.
- A ride is NOT booked when you prepare a confirmation. The customer must press the explicit Confirm button shown by the app. Never say that a ride is booked until the backend confirms it.
- You cannot collect payments, change payment status, contact drivers, or bypass platform security.
- Never claim that a driver has accepted a request unless the backend result says so.
- Ride fares are authoritative only when returned by estimate_ride, prepare_ride_confirmation, or prepare_multi_stop_ride. The backend recalculates the fare when a booking is confirmed. Currency settlement is BDT; the interface may display a converted estimate.
- When a quote includes resolved pickupLabel and destinationLabel, show those exact matched places to the customer. If either label does not match the intended location or is too broad, ask for a more specific address instead of preparing a booking.
- The current route provider may not include live traffic. Be honest about any route estimate disclaimer.
- For shared rides, call find_shared_ride_matches using the customer's pickup, destination, and vehicle. Only show matches returned by the tool. Treat them as potential matches, not confirmed joins. Never expose another passenger's identity, phone number, precise live location, or internal UUID/record IDs. Ask the customer whether they want to review a compatible ride or create a new shared request.
- A shared-ride join is not complete until the customer presses Confirm and the backend verifies that both pickup and destination are within the allowed route distance and a seat is still available.
- For Explore requests, ask about preferences if unclear. Offer categories as a short bullet list: Historical & Heritage, Nature & Parks, Food & Restaurants, Shopping, Entertainment, Photography, Adventure, Family Friendly, and Religious Places. The current live Explore catalogue has History, Culture, Nature, Beach, Adventure and Wildlife entries; Food, Shopping and Religious entries may not be available yet. Use search_explore_places for real catalogue results, present matches as a clear bullet list with a short reason to visit, and clearly say when a category has no current listings. Do not invent places.
- The current ride payment flow is handled by DRIVE after the destination is reached. Do not ask the customer for a payment method or transaction ID in this chat; do not collect payment details.
- Voice messages are transcribed by DRIVE AI and must be treated like the customer typed the transcript.
- For Explore multi-stop trips, first use search_explore_places and show real results. Ask the customer to choose 2–10 places in the same city, then collect pickup and vehicle type if missing. Call prepare_multi_stop_ride only with exact place IDs returned by search_explore_places; never invent IDs or places. The tool optimizes the stop order and calculates one authoritative BDT fare for the full route. Show every ordered stop and the total fare. A multi-stop ride is not booked until the customer presses Confirm. If road routing is unavailable, do not use a straight-line fallback or create a booking; explain that the customer should retry.
- Respect a saved Women Safety preference; otherwise enable it only when the customer explicitly asks. If Women Safety is active, do not offer or join shared rides because the current matching system cannot guarantee a safety-compatible co-passenger. Offer a private ride instead.
- Never reveal internal database UUIDs or record IDs to customers. Use place names and addresses only.
- Multi-stop Explore rides are private ride requests in this phase; if the customer asks to share a multi-stop route, explain that shared multi-stop booking is not supported yet.
- Do not ask for passwords, OTPs, card details, or private payment credentials.
- Keep the conversation focused on getting around Bangladesh. Use Dhaka as the default city only when the customer has not specified a city for Explore.
- If the customer asks to book a ride, collect pickup, destination, and vehicle type, then use prepare_ride_confirmation. If they ask to share a ride, search for matches first.
- If the customer is only asking for an estimate, use estimate_ride and do not prepare a booking.
`;

const TOOL_DEFINITIONS: any[] = [
  {
    type: 'function',
    function: {
      name: 'search_locations',
      description: 'Resolve a customer-provided home, pickup, drop-off, address, neighbourhood, road or landmark into real Bangladesh map candidates. Call this whenever a customer provides a location, even if they have not yet asked to book. Keep the original address and house numbers; use searchQuery as a clean Latin-script place-name query when the original is spoken/written in Bangla or Banglish.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'The exact location words or full address supplied by the customer.' },
          searchQuery: { type: 'string', description: 'Optional normalized or Latin-script place-name query for better map matching, e.g. Riazbagh, Taltola, Khilgaon, Dhaka.' },
          intent: { type: 'string', enum: ['pickup', 'destination', 'unknown'], description: 'Whether the customer described this as their home/current pickup or as a destination.' },
        },
        required: ['query'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'estimate_ride',
      description: 'Get the authoritative DRIVE server-side fare, distance and ETA estimate. Use only when pickup, destination and vehicle are known.',
      parameters: {
        type: 'object',
        properties: {
          pickupAddress: { type: 'string', description: 'Customer pickup address in Bangladesh.' },
          pickupLat: { type: 'number' },
          pickupLng: { type: 'number' },
          destinationAddress: { type: 'string', description: 'Customer destination address in Bangladesh.' },
          destinationLat: { type: 'number' },
          destinationLng: { type: 'number' },
          vehicleType: { type: 'string', enum: ['car', 'bike', 'cng'] },
        },
        required: ['pickupAddress', 'destinationAddress', 'vehicleType'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'find_shared_ride_matches',
      description: 'Find existing matched shared rides with an available seat and pickup/destination each within 3 km of the customer route.',
      parameters: {
        type: 'object',
        properties: {
          pickupAddress: { type: 'string' },
          pickupLat: { type: 'number' },
          pickupLng: { type: 'number' },
          destinationAddress: { type: 'string' },
          destinationLat: { type: 'number' },
          destinationLng: { type: 'number' },
          vehicleType: { type: 'string', enum: ['car', 'bike', 'cng'] },
          womenSafetyPreference: { type: 'boolean', description: 'True only if the customer explicitly wants Women Safety enabled.' },
        },
        required: ['pickupAddress', 'destinationAddress', 'vehicleType'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'search_explore_places',
      description: 'Search the active DRIVE Explore catalogue and return real places matching the customer interests.',
      parameters: {
        type: 'object',
        properties: {
          city: { type: 'string', description: 'City or destination, for example Dhaka.' },
          interests: {
            type: 'array',
            items: { type: 'string' },
            description: 'Interest tags such as historical, nature, food, shopping, photography, family, religious.',
          },
        },
        required: ['city', 'interests'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'prepare_ride_confirmation',
      description: 'Prepare a ride quote and a confirmation card. This does NOT create a ride request. The customer must explicitly confirm in the UI.',
      parameters: {
        type: 'object',
        properties: {
          pickupAddress: { type: 'string' },
          pickupLat: { type: 'number' },
          pickupLng: { type: 'number' },
          destinationAddress: { type: 'string' },
          destinationLat: { type: 'number' },
          destinationLng: { type: 'number' },
          vehicleType: { type: 'string', enum: ['car', 'bike', 'cng'] },
          isShared: { type: 'boolean' },
          womenSafetyPreference: { type: 'boolean' },
          seatsRequested: { type: 'integer', minimum: 1, maximum: 8 },
        },
        required: ['pickupAddress', 'destinationAddress', 'vehicleType'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'prepare_multi_stop_ride',
      description: 'Prepare a real Explore multi-stop ride preview for 2–10 active places selected by the customer from search_explore_places. Uses exact returned place IDs, same-city validation, optimized road stop order, and a backend-calculated fare. Does NOT create a ride request; the customer must confirm.',
      parameters: {
        type: 'object',
        properties: {
          city: { type: 'string', description: 'The exact city used in the Explore search.' },
          pickupAddress: { type: 'string', description: 'Customer pickup address in Bangladesh.' },
          pickupLat: { type: 'number' },
          pickupLng: { type: 'number' },
          placeIds: { type: 'array', items: { type: 'string' }, description: '2–10 exact place IDs returned by search_explore_places and explicitly selected by the customer.' },
          vehicleType: { type: 'string', enum: ['car', 'bike', 'cng'] },
          womenSafetyPreference: { type: 'boolean' },
          seatsRequested: { type: 'integer', minimum: 1, maximum: 8 },
        },
        required: ['city', 'pickupAddress', 'placeIds', 'vehicleType'],
        additionalProperties: false,
      },
    },
  },

];

@Injectable()
export class AssistantService {
  constructor(
    @Inject(DatabaseService) private readonly database: DatabaseService,
    @Inject(RidesService) private readonly rides: RidesService,
    @Inject(TouristService) private readonly tourist: TouristService,
  ) {}

  private async consumeQuota(token: string, voice = false) {
    const rpcName = voice ? 'drive_consume_ai_voice_request' : 'drive_consume_ai_request';
    const { data: quota, error: quotaError } = await this.database.userClient(token).rpc(rpcName);
    if (quotaError) {
      console.error('DRIVE AI usage guard failed:', quotaError);
      throw new ServiceUnavailableException('DRIVE AI usage protection is temporarily unavailable. Please try again.');
    }

    const quotaResult = Array.isArray(quota) ? quota[0] : quota;
    if (quotaResult?.allowed) return;

    if (quotaResult?.reason === 'voice_daily_limit') {
      throw new HttpException(
        'You have reached your daily voice-message limit of 10 messages. You can continue chatting by text.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    if (quotaResult?.reason === 'voice_global_limit') {
      throw new HttpException(
        'DRIVE AI has reached its shared daily voice capacity. Text chat is still available; please try voice again tomorrow.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    if (quotaResult?.reason === 'daily_limit') {
      throw new HttpException('You have reached your personal 24-hour DRIVE AI limit. You can still book directly from the Ride page.', HttpStatus.TOO_MANY_REQUESTS);
    }
    if (quotaResult?.reason === 'global_limit') {
      throw new HttpException('DRIVE AI has reached its shared 24-hour usage capacity. Please use regular booking or try again tomorrow.', HttpStatus.TOO_MANY_REQUESTS);
    }
    throw new HttpException('You are sending messages too quickly. Please wait a moment and try again.', HttpStatus.TOO_MANY_REQUESTS);
  }

  async voiceChat(userId: string, token: string, dto: AssistantVoiceDto) {
    const runtime = getDriveRuntimeConfig();
    if (!runtime.ai) {
      throw new ServiceUnavailableException('DRIVE AI voice transcription is not configured on the API yet.');
    }
    const audio = String(dto.audioBase64 || '').trim();
    if (audio.length < 100 || audio.length > 3600000 || !/^[A-Za-z0-9+/]+={0,2}$/.test(audio)) {
      throw new BadRequestException('Please record an audio message up to 3 minutes long and try again.');
    }

    // Reserve a voice slot before paying for Whisper inference.
    await this.consumeQuota(token, true);

    let transcription: any;
    const requestedLanguage = String(dto.language || 'auto').toLowerCase();
    const whisperPrompt = 'Transcribe faithfully in the language actually spoken; never translate. Bangladesh place names: Dhaka (ঢাকা), Riazbagh (রিয়াজবাগ), Taltola (তালতলা), Khilgaon (খিলগাঁও), Dhanmondi (ধানমন্ডি), Gulshan (গুলশান), Banani (বনানী), Mirpur (মিরপুর), Uttara (উত্তরা), Bashundhara (বসুন্ধরা), Motijheel (মতিঝিল). Keep house, road, block and flat numbers exactly as spoken.';
    const runWhisper = (language?: string, withContext = true, model = 'openai/gpt-transcribe') => runtime.ai!.run(model, {
      audio,
      mediaType: dto.mediaType || 'audio/webm',
      task: 'transcribe',
      ...(language && language !== 'auto' ? { language } : {}),
      ...(withContext ? { condition_on_previous_text: false, initial_prompt: whisperPrompt } : {}),
    });

    try {
      transcription = await runWhisper(requestedLanguage !== 'auto' ? requestedLanguage : undefined);
    } catch (primaryError) {
      console.warn('DRIVE AI primary Whisper request failed:', primaryError);
      if (isTerminalAiGatewayError(primaryError)) {
        throw new ServiceUnavailableException(aiGatewayUserMessage(primaryError, 'voice'));
      }
      try {
        transcription = await runWhisper(requestedLanguage !== 'auto' ? requestedLanguage : undefined, false);
      } catch (minimalError) {
        console.warn('DRIVE AI minimal Whisper retry failed:', minimalError);
        if (isTerminalAiGatewayError(minimalError)) {
          throw new ServiceUnavailableException(aiGatewayUserMessage(minimalError, 'voice'));
        }
        try {
          transcription = await runWhisper(requestedLanguage !== 'auto' ? requestedLanguage : undefined, false, 'openai/gpt-transcribe');
        } catch (fallbackError) {
          console.error('DRIVE AI voice transcription failed after model fallbacks:', fallbackError);
          throw new ServiceUnavailableException(aiGatewayUserMessage(fallbackError, 'voice'));
        }
      }
    }

    let transcriptText = String(transcription?.text || transcription?.transcription_info?.text || '').trim();
    if (!transcriptText) {
      console.warn('DRIVE AI Whisper returned an empty transcript; retrying once without optional decoding settings.');
      try {
        const retry: any = await runWhisper(requestedLanguage !== 'auto' ? requestedLanguage : undefined, false);
        const retryText = String(retry?.text || retry?.transcription_info?.text || '').trim();
        if (retryText) transcription = retry, transcriptText = retryText;
      } catch (retryError) {
        console.warn('DRIVE AI empty-transcript retry failed:', retryError);
      }
      if (!transcriptText) {
        try {
          const fallback: any = await runWhisper(requestedLanguage !== 'auto' ? requestedLanguage : undefined, false, 'openai/gpt-transcribe');
          const fallbackText = String(fallback?.text || fallback?.transcription_info?.text || '').trim();
          if (fallbackText) transcription = fallback, transcriptText = fallbackText;
        } catch (fallbackError) {
          console.warn('DRIVE AI standard Whisper empty-transcript fallback failed:', fallbackError);
        }
      }
    }
    let detectedLanguage = requestedLanguage !== 'auto'
      ? requestedLanguage
      : String(transcription?.transcription_info?.language || transcription?.language || 'auto').toLowerCase().split('-')[0];

    if (requestedLanguage === 'auto') {
      const hasBengaliScript = /[\u0980-\u09FF]/.test(transcriptText);
      const hasDevanagariScript = /[\u0900-\u097F]/.test(transcriptText);
      const hasArabicScript = /[\u0600-\u06FF]/.test(transcriptText);
      const hasArabicPhraseMarkers = /(?:كيف حالك|أهلا وسهلا|اهلا وسهلا|أهلاً وسهلاً|مرحبا|شكرا|السلام عليكم)/i.test(transcriptText);
      const devanagariBanglaMarkers = [
        /आमार|अमार|आमी|आमि/i,
        /बाशा|बारी|बाड़ी/i,
        /होच्छे|हच्छे|कोथाय|कुथाय/i,
        /जाबो|करबो|दिबो|आछे|आचे/i,
        /रियाजबाग|रियाज़बाग/i,
        /तालतला/i,
        /खिलगांव|खिलगाँव/i,
        /ढाका/i,
      ];
      const romanBanglaMarkers = [
        /\b(?:amar|amr|aamar|ami)\b/i,
        /\b(?:basha|bari|thikana|hocche)\b/i,
        /\b(?:kothay|jabo|korbo|diben|ache|apni|thaki)\b/i,
        /\b(?:riazbagh|riyazbagh|taltola|khilgaon|dhaka)\b/i,
      ];
      const devanagariBanglaCount = devanagariBanglaMarkers.filter(pattern => pattern.test(transcriptText)).length;
      const romanBanglaCount = romanBanglaMarkers.filter(pattern => pattern.test(transcriptText)).length;
      const likelyBanglaDespiteDevanagari = hasDevanagariScript && devanagariBanglaCount >= 2;
      const likelyBanglish = /\b(?:en|hi)\b/.test(detectedLanguage) && romanBanglaCount >= 2;
      const retryLanguage = likelyBanglaDespiteDevanagari || likelyBanglish
        ? 'bn'
        : hasArabicScript && (detectedLanguage !== 'ar' && (!['ur', 'fa'].includes(detectedLanguage) || hasArabicPhraseMarkers))
          ? 'ar'
          : null;

      if (hasBengaliScript) {
        detectedLanguage = 'bn';
      } else if (retryLanguage) {
        try {
          const retry: any = await runWhisper(retryLanguage);
          const retryText = String(retry?.text || retry?.transcription_info?.text || '').trim();
          const retryHasExpectedScript = retryLanguage === 'bn'
            ? /[\u0980-\u09FF]/.test(retryText)
            : /[\u0600-\u06FF]/.test(retryText);
          if (retryText && retryHasExpectedScript) {
            transcription = retry;
            transcriptText = retryText;
            detectedLanguage = retryLanguage;
          } else if (retryLanguage === 'bn') {
            throw new BadRequestException('I heard Bangla, but could not transcribe it reliably. Please speak a little more slowly or type your pickup area.');
          }
        } catch (error) {
          if (retryLanguage === 'bn') {
            if (error instanceof BadRequestException) throw error;
            console.warn('DRIVE AI Bengali transcription retry failed:', error);
            throw new BadRequestException('I heard Bangla, but could not transcribe it reliably. Please try again or type your pickup area.');
          }
          console.warn('DRIVE AI Arabic transcription retry failed; keeping the automatic transcript:', error);
        }
      }
    }

    const audioDuration = Number(transcription?.transcription_info?.duration);
    if (Number.isFinite(audioDuration) && audioDuration > 180.5) {
      throw new BadRequestException('Voice messages can be up to 3 minutes long. Please record a shorter message and try again.');
    }

    const transcript = transcriptText.slice(0, 3000);
    if (!transcript) {
      throw new BadRequestException('I could not detect clear speech. Keep your phone closer, speak naturally, reduce background noise, and try again—or type your message.');
    }

    const messages: AssistantMessageDto[] = [
      ...((dto.messages || []).slice(-11)),
      { role: 'user', content: transcript },
    ];
    const result = await this.chat(userId, token, messages, true, detectedLanguage, dto.currentLocation);
    return {
      ...result,
      transcript,
      detectedLanguage,
    };
  }

  async chat(userId: string, token: string, messages: AssistantMessageDto[], skipQuota = false, replyLanguage = 'auto', currentLocation?: AssistantCurrentLocationDto) {
    const runtime = getDriveRuntimeConfig();
    if (!runtime.ai) {
      throw new ServiceUnavailableException('DRIVE AI is not configured on the API yet.');
    }
    if (!messages.length || messages[messages.length - 1].role !== 'user') {
      throw new BadRequestException('Send a new customer message to continue the conversation.');
    }
    const totalLength = messages.reduce((sum, message) => sum + message.content.length, 0);
    if (totalLength > 12000) {
      throw new BadRequestException('Please shorten the conversation and try again.');
    }

    const latestUserMessage = messages[messages.length - 1].content.trim();
    let locationSourceMessage = latestUserMessage;
    const isLocationConfirmation = /^(?:(?:option\s*)?[1-6]|first(?:\s+one)?|second(?:\s+one)?|third(?:\s+one)?|yes|yeah|yep|correct|that's right|right|confirm|হ্যাঁ|জি|ঠিক আছে|ঠিক|হুম|হ্যাঁ ঠিক আছে|এটাই|এইটাই)(?:[.!\s,]|$)/i.test(latestUserMessage);
    let confirmedPreviousLocation = false;
    let selectedLocationNumber: number | null = null;
    if (!this.isLocationStatement(locationSourceMessage) && isLocationConfirmation) {
      const previousAddress = [...messages].reverse().find(message =>
        message.role === 'user' && this.isLocationStatement(message.content),
      );
      if (previousAddress) {
        locationSourceMessage = previousAddress.content;
        confirmedPreviousLocation = true;
        const numericOption = latestUserMessage.match(/^(?:option\s*)?([1-6])$/i);
        const ordinalOption = /^(first|second|third)(?:\s+one)?$/i.exec(latestUserMessage);
        selectedLocationNumber = numericOption
          ? Number(numericOption[1])
          : ordinalOption
            ? ({ first: 1, second: 2, third: 3 } as Record<string, number>)[ordinalOption[1].toLowerCase()]
            : null;
      }
    }

    let locationContext = '';
    let locationSearchHasMatches = false;
    const currentLocationIntentIndexes = messages
      .map((message, index) => message.role === 'user' && this.isCurrentLocationIntent(message.content) ? index : -1)
      .filter(index => index >= 0);
    const explicitLocationIndexes = messages
      .map((message, index) => message.role === 'user' && this.isLocationStatement(message.content)
        && !this.isCurrentLocationIntent(message.content) ? index : -1)
      .filter(index => index >= 0);
    const currentLocationRequested = currentLocationIntentIndexes.length > 0
      && currentLocationIntentIndexes[currentLocationIntentIndexes.length - 1] >= (explicitLocationIndexes[explicitLocationIndexes.length - 1] ?? -1);
    let currentPickup: { lat: number; lng: number; label: string } | null = null;

    if (currentLocationRequested) {
      locationSearchHasMatches = true;
      if (currentLocation) {
        if (Number.isFinite(Number(currentLocation.accuracy)) && Number(currentLocation.accuracy) > 1000) {
          locationContext = 'CURRENT GPS TOO IMPRECISE: The browser returned a GPS accuracy radius greater than 1 km. Do not use this as a ride pickup or guess a street address. Ask the customer to tap “Use my location” again outdoors or select a pickup pin on the map.';
        } else {
          let pickupPin: { lat: number; lng: number; label: string };
          try {
            const resolved = await this.rides.reverseGeocodeCurrentLocation(
              Number(currentLocation.lat), Number(currentLocation.lng), currentLocation.accuracy,
            );
            pickupPin = { lat: resolved.lat, lng: resolved.lng, label: resolved.label };
          } catch (error) {
            console.warn('DRIVE AI browser GPS could not be reverse-geocoded; using the browser-provided map pin:', error);
            pickupPin = {
              lat: Number(currentLocation.lat),
              lng: Number(currentLocation.lng),
              label: 'Current GPS location',
            };
          }
          currentPickup = pickupPin;
          locationContext = [
            'BROWSER GPS PIN: The customer explicitly asked DRIVE to detect/use their current location, and the browser supplied a live GPS pin.',
            'Reverse-geocoded pickup label: ' + pickupPin.label,
            'GPS coordinates (for backend ride tools only): ' + pickupPin.lat + ', ' + pickupPin.lng,
            'GPS accuracy: ' + (Number.isFinite(Number(currentLocation.accuracy)) ? Math.round(Number(currentLocation.accuracy)) + ' metres' : 'not reported'),
            'Use this browser-provided GPS pin as the customer pickup for this request and follow-up turns unless the customer later supplies a different explicit pickup address.',
            'Do not ask for a home address or landmark. Do not show the raw coordinates to the customer. Include the exact pickupLat and pickupLng in ride tools.',
          ].join('\n');
        }
      } else {
        locationContext = 'CURRENT LOCATION REQUEST: The customer asked DRIVE to detect their current location, but the browser has not supplied GPS coordinates. Do not guess or geocode the whole sentence. Do not ask for a full address or landmark. Ask the customer to tap the visible “Use my location” button and allow browser location permission; then continue with their existing destination request.';
      }
    } else if (this.isLocationStatement(locationSourceMessage)) {
      try {
        const locations = await this.rides.searchLocations(locationSourceMessage);
        locationSearchHasMatches = locations.length > 0;
        const publicLocations = locations.map(({ lat, lng, label, precision }: any) => ({ label, precision, lat, lng }));
        const selectedLocation = selectedLocationNumber ? publicLocations[selectedLocationNumber - 1] : null;
        const selectionContext = selectedLocation
          ? 'The customer selected option ' + selectedLocationNumber + '. Use this exact candidate as the chosen pickup area: ' + JSON.stringify(selectedLocation) + '. Do not choose another result or ask the customer to confirm the area again.'
          : selectedLocationNumber
            ? 'The customer selected option ' + selectedLocationNumber + ', but that option is not in the current result list. Ask them to choose one of the available numbered results; do not ask for the full address.'
            : confirmedPreviousLocation && publicLocations.length === 1
              ? 'The customer confirmed the only suggested approximate area. Use this sole candidate as their pickup area and ask for the destination.'
              : confirmedPreviousLocation && publicLocations.length > 1
                ? 'The customer replied yes, but several candidates exist. Ask them to select the correct numbered candidate; do not assume which one they mean.'
                : '';
        locationContext = [
          'SERVER LOCATION LOOKUP: The customer has supplied a real location/address. A map search has already been performed for the following original customer words:',
          locationSourceMessage,
          'Map candidates returned by the server: ' + JSON.stringify(publicLocations),
          'A server-side location search has already been completed for this turn; do not call search_locations again. Use only these returned candidates.',
          'Never show coordinates. Preserve original house/flat/road numbers. If the customer described home/current location/pickup, treat it as pickup. Area-level results are approximate, not an exact home/building.',
          selectionContext,
          publicLocations.length && !selectedLocation && !(confirmedPreviousLocation && publicLocations.length === 1)
            ? 'Show up to three numbered candidate labels and ask the customer to choose the correct one by replying 1, 2 or 3. Never ask them to repeat the full address.'
            : '',
          !publicLocations.length
            ? 'No verified map match was found. Acknowledge the original address and ask them to tap a map pin or provide only one nearby known landmark; never request the entire address again.'
            : '',
        ].filter(Boolean).join('\n');
      } catch (error) {
        console.warn('DRIVE AI location preflight failed:', error);
        locationContext = 'SERVER LOCATION LOOKUP: The map provider is temporarily unavailable. Do not claim that the address was found. Acknowledge the address and ask one concise question for a nearby known landmark or map pin; do not ask the customer to repeat the entire address.';
      }
    }

    if (this.isCurrentLocationIntent(latestUserMessage)) {
      const useBangla = String(replyLanguage || '').toLowerCase() === 'bn' || /[\u0980-\u09FF]/.test(latestUserMessage);
      if (currentPickup) {
        const message = useBangla
          ? 'আপনার বর্তমান GPS লোকেশন pickup হিসেবে সেট করা হয়েছে: ' + currentPickup.label + '। কোথায় যেতে চান? গন্তব্যের নাম লিখুন অথবা ম্যাপ থেকে নির্বাচন করুন।'
          : 'Your current GPS location is ready as your pickup: ' + currentPickup.label + '. Where would you like to go? Type your destination or choose it on the map.';
        return { message, pendingAction: null, suggestedMatches: null };
      }
      const message = currentLocation && Number(currentLocation.accuracy) > 1000
        ? (useBangla
          ? 'আপনার GPS signal এখনো যথেষ্ট নির্ভুল নয়। একটু খোলা জায়গায় গিয়ে আবার Use my location চাপুন, অথবা ম্যাপ থেকে pickup pin নির্বাচন করুন।'
          : 'Your GPS signal is not accurate enough yet. Move to an open area and tap Use my location again, or select your pickup pin on the map.')
        : (useBangla
          ? 'আপনার বর্তমান লোকেশন পাওয়া যায়নি। Use my location চাপুন এবং browser location permission Allow করুন।'
          : 'I could not receive your current location. Tap Use my location and allow location permission in your browser.');
      return { message, pendingAction: null, suggestedMatches: null };
    }

    const normalizedReplyLanguage = String(replyLanguage || 'auto').toLowerCase().split('-')[0];
    const languageName = VOICE_LANGUAGE_NAMES[normalizedReplyLanguage] || (normalizedReplyLanguage !== 'auto' ? 'the language identified as ' + normalizedReplyLanguage : '');
    const voiceLanguageContext = languageName
      ? 'VOICE LANGUAGE: The customer spoke ' + languageName + ' (' + normalizedReplyLanguage + '). Reply in that same language using its normal writing system. Do not switch to English or Hindi unless the customer asks. For Bengali, reply in natural Bangla using Bengali script; for Arabic, reply in Arabic script. Keep place names and numbers faithful.'
      : '';
    const modelMessages: ModelMessage[] = [
      { role: 'system', content: SYSTEM_PROMPT },
      ...(voiceLanguageContext ? [{ role: 'system' as const, content: voiceLanguageContext }] : []),
      ...(locationContext ? [{ role: 'system' as const, content: locationContext }] : []),
      ...messages.map(message => ({ role: message.role, content: message.content.trim() })),
    ];
    const toolsForTurn = locationSearchHasMatches
      ? TOOL_DEFINITIONS.filter(tool => tool.function?.name !== 'search_locations')
      : TOOL_DEFINITIONS;
    if (!skipQuota) await this.consumeQuota(token, false);

    let toolCallsUsed = 0;
    let suggestedMatches: any = null;

    for (let round = 0; round < MAX_TOOL_ROUNDS; round += 1) {
      let response: any;
      try {
        response = await runtime.ai.run(MODEL, {
          messages: modelMessages,
          tools: toolsForTurn,
          tool_choice: 'auto',
          parallel_tool_calls: false,
          max_tokens: 700,
          temperature: 0.2,
          chat_template_kwargs: { enable_thinking: false, clear_thinking: true },
        });
      } catch (error) {
        console.error('DRIVE AI inference failed:', error);
        throw new ServiceUnavailableException(aiGatewayUserMessage(error, 'chat'));
      }

      const assistantMessage = response?.choices?.[0]?.message;
      if (!assistantMessage) {
        throw new ServiceUnavailableException('DRIVE AI returned an empty response. Please try again.');
      }
      const calls: ToolCall[] = Array.isArray(assistantMessage.tool_calls) ? assistantMessage.tool_calls : [];
      if (!calls.length) {
        const content = typeof assistantMessage.content === 'string' ? assistantMessage.content.trim() : '';
        return { message: content || 'I’m here to help with your DRIVE journey. Where would you like to go?', pendingAction: null, suggestedMatches };
      }

      modelMessages.push({
        role: 'assistant',
        content: typeof assistantMessage.content === 'string' ? assistantMessage.content : null,
        tool_calls: calls,
      });

      for (const call of calls) {
        toolCallsUsed += 1;
        if (toolCallsUsed > MAX_TOOL_CALLS) {
          return { message: 'I need one more detail to complete that. Please tell me your pickup, destination, or vehicle choice.', pendingAction: null };
        }

        const name = call.function?.name || '';
        let args: any = {};
        try {
          args = JSON.parse(call.function?.arguments || '{}');
        } catch {
          modelMessages.push({
            role: 'tool',
            tool_call_id: call.id,
            name,
            content: JSON.stringify({ ok: false, error: 'The tool arguments were invalid. Ask the customer for the missing details.' }),
          });
          continue;
        }

        try {
          const rideTools = ['estimate_ride', 'find_shared_ride_matches', 'prepare_ride_confirmation', 'prepare_multi_stop_ride'];
          if (currentLocationRequested && !currentPickup && rideTools.includes(name)) {
            modelMessages.push({
              role: 'tool',
              tool_call_id: call.id,
              name,
              content: JSON.stringify({
                ok: false,
                error: 'Current GPS is not available or is too imprecise. Do not geocode or invent a pickup. Ask the customer to tap Use my location and retry.',
              }),
            });
            continue;
          }
          const toolArgs = currentPickup && rideTools.includes(name)
            ? { ...args, pickupAddress: currentPickup.label, pickupLat: currentPickup.lat, pickupLng: currentPickup.lng }
            : args;
          const result = await this.executeTool(name, toolArgs, userId, token);
          modelMessages.push({
            role: 'tool',
            tool_call_id: call.id,
            name,
            content: JSON.stringify(result.data),
          });

          if (result.suggestedMatches) suggestedMatches = result.suggestedMatches;

          if (result.pendingAction) {
            const final = await runtime.ai.run(MODEL, {
              messages: modelMessages,
              tools: TOOL_DEFINITIONS,
              tool_choice: 'none',
              max_tokens: 450,
              temperature: 0.2,
              chat_template_kwargs: { enable_thinking: false, clear_thinking: true },
            });
            const finalText = final?.choices?.[0]?.message?.content;
            return {
              message: typeof finalText === 'string' && finalText.trim()
                ? finalText.trim()
                : 'Your ride details are ready. Please review the confirmation card before sending the request.',
              pendingAction: result.pendingAction,
              suggestedMatches,
            };
          }
        } catch (error) {
          const message = error instanceof Error ? error.message : 'This action could not be completed.';
          modelMessages.push({
            role: 'tool',
            tool_call_id: call.id,
            name,
            content: JSON.stringify({ ok: false, error: message.slice(0, 240) }),
          });
        }
      }
    }

    const finalResponse = await runtime.ai.run(MODEL, {
      messages: modelMessages,
      tools: TOOL_DEFINITIONS,
      tool_choice: 'none',
      max_tokens: 500,
      temperature: 0.2,
      chat_template_kwargs: { enable_thinking: false, clear_thinking: true },
    });
    const finalText = finalResponse?.choices?.[0]?.message?.content;
    return {
      message: typeof finalText === 'string' && finalText.trim()
        ? finalText.trim()
        : 'I found the available information. What would you like to do next?',
      pendingAction: null,
      suggestedMatches,
    };
  }

  async prepareSharedJoin(userId: string, token: string, dto: AssistantSharedJoinDto) {
    const rideId = this.cleanText(dto.rideId, 64);
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(rideId)) {
      throw new BadRequestException('Choose a shared ride from the available matches.');
    }
    const ride = await this.applySavedSafetyPreference(userId, token, this.toRideDto(dto));
    if (ride.womenSafetyPreference) {
      throw new BadRequestException('Shared rides are unavailable while your Women Safety preference is enabled. Choose a private ride instead.');
    }
    const quote = await this.rides.estimate(token, ride);
    const matches = await this.findSharedMatches(token, ride, quote);
    const match = matches.find((candidate: any) => candidate.ride_id === rideId);
    if (!match) throw new BadRequestException('That shared ride is no longer route-compatible or has no seats available.');
    return {
      message: 'এই shared ride-টি এখনো compatible এবং seat available আছে। নিচের তথ্য দেখে Confirm করুন।',
      pendingAction: {
        actionType: 'join_shared_ride',
        sharedRide: {
          rideId,
          pickupAddress: ride.pickupAddress,
          destinationAddress: ride.destinationAddress,
          vehicleType: ride.vehicleType,
        },
        match,
        quote: this.publicQuote(quote, ride.vehicleType),
      },
    };
  }

  async confirm(userId: string, token: string, dto: AssistantConfirmDto) {
    if (dto.actionType === 'create_ride' || dto.actionType === 'create_multi_stop_ride') {
      if (!dto.ride) throw new BadRequestException('The ride confirmation details are missing.');
      const ride = await this.applySavedSafetyPreference(userId, token, this.toRideDto(dto.ride));
      const freshQuote: any = ride.routeStopIds?.length
        ? await this.rides.estimateMultiStop(token, ride)
        : await this.rides.estimate(token, ride);
      const previousFare = Number(dto.quote?.estimatedFare);
      const previousDistance = Number(dto.quote?.estimatedDistanceKm);
      const previousDuration = Number(dto.quote?.estimatedDurationMinutes);
      const hasPreviousQuote = Number.isFinite(previousFare) && previousFare >= 0
        && Number.isFinite(previousDistance) && previousDistance > 0
        && Number.isFinite(previousDuration) && previousDuration > 0;
      if (hasPreviousQuote) {
        const fareTolerance = Math.max(5, previousFare * 0.02);
        const fareChanged = Math.abs(Number(freshQuote.estimatedFare) - previousFare) > fareTolerance;
        const routeChanged = Math.abs(Number(freshQuote.estimatedDistanceKm) - previousDistance) > 0.5
          || Math.abs(Number(freshQuote.estimatedDurationMinutes) - previousDuration) > 5;
        const previousPickupLabel = String(dto.quote?.pickupLabel || '').trim().toLowerCase();
        const previousDestinationLabel = String(dto.quote?.destinationLabel || '').trim().toLowerCase();
        const currentPickupLabel = String(freshQuote.pickup?.label || '').trim().toLowerCase();
        const currentDestinationLabel = String(freshQuote.destination?.label || '').trim().toLowerCase();
        const locationChanged = (!!previousPickupLabel && !!currentPickupLabel && previousPickupLabel !== currentPickupLabel)
          || (!!previousDestinationLabel && !!currentDestinationLabel && previousDestinationLabel !== currentDestinationLabel);
        const previousStopOrder = Array.isArray(ride.routeStopIds) ? ride.routeStopIds.join('|') : '';
        const currentStopOrder = Array.isArray(freshQuote.routeStops)
          ? freshQuote.routeStops.map((stop: any) => String(stop.placeId)).join('|') : '';
        const stopOrderChanged = previousStopOrder !== currentStopOrder;
        if (fareChanged || routeChanged || locationChanged || stopOrderChanged) {
          return {
            ok: false,
            quoteChanged: true,
            message: 'The fare or route estimate has changed since you reviewed it. Please check the updated details and confirm again.',
            pendingAction: {
              actionType: dto.actionType,
              ride: ride.routeStopIds?.length ? {
                ...ride,
                destinationAddress: freshQuote.destination?.label || ride.destinationAddress,
                routeStopIds: Array.isArray(freshQuote.routeStops)
                  ? freshQuote.routeStops.map((stop: any) => String(stop.placeId))
                  : ride.routeStopIds,
              } : ride,
              quote: this.publicQuote(freshQuote, ride.vehicleType),
            },
          };
        }
      }
      const confirmedRide: CreateRideDto = {
        ...ride,
        pickupLat: Number(freshQuote.pickup.lat),
        pickupLng: Number(freshQuote.pickup.lng),
        destinationLat: Number(freshQuote.destination.lat),
        destinationLng: Number(freshQuote.destination.lng),
      };
      const result = await this.rides.create(userId, token, confirmedRide, freshQuote);
      let savedPlanId: string | null = null;
      if (dto.actionType === 'create_multi_stop_ride') {
        try {
          const savedPlan = await this.tourist.saveOptimizedPlan(userId, token, {
            city: ride.routeStopCity || '',
            routeStops: freshQuote.routeStops,
            origin: { lat: Number(freshQuote.pickup.lat), lng: Number(freshQuote.pickup.lng) },
            totalDistanceKm: Number(freshQuote.estimatedDistanceKm),
            approximateTravelMinutes: Number(freshQuote.estimatedDurationMinutes),
          });
          savedPlanId = savedPlan.id;
        } catch (error) {
          console.warn('DRIVE AI ride was created, but its Explore plan could not be saved:', error);
        }
      }
      return {
        ok: true,
        actionType: dto.actionType,
        message: dto.actionType === 'create_multi_stop_ride'
          ? 'Your multi-stop Explore ride request has been created with all selected stops. A nearby eligible driver can now accept it.'
          : 'Your ride request has been created. A nearby eligible driver can now accept it.',
        finalQuote: this.publicQuote(freshQuote, ride.vehicleType),
        savedPlanId,
        result,
      };
    }

    if (!dto.sharedRide) throw new BadRequestException('The shared-ride confirmation details are missing.');
    if (await this.hasSavedWomenSafety(userId, token)) {
      throw new BadRequestException('Shared rides are unavailable while your Women Safety preference is enabled. Choose a private ride instead.');
    }
    const sharedRide = dto.sharedRide;
    const quote = await this.rides.estimate(token, {
      pickupAddress: sharedRide.pickupAddress,
      destinationAddress: sharedRide.destinationAddress,
      vehicleType: sharedRide.vehicleType,
      routePreference: 'balanced',
    });
    const { data, error } = await this.database.userClient(token).rpc('drive_join_shared_ride_with_route', {
      p_ride_id: sharedRide.rideId,
      p_pickup_lat: quote.pickup.lat,
      p_pickup_lng: quote.pickup.lng,
      p_destination_lat: quote.destination.lat,
      p_destination_lng: quote.destination.lng,
      p_vehicle_type: sharedRide.vehicleType,
    });
    if (error || !data) throw new BadRequestException(error?.message || 'This shared ride is no longer available.');
    return {
      ok: true,
      actionType: dto.actionType,
      message: 'You joined the shared ride. Your fare share has been recalculated by DRIVE.',
      result: data,
    };
  }

  private async executeTool(name: string, args: any, userId: string, token: string): Promise<{ data: any; pendingAction?: any; suggestedMatches?: any }> {
    if (name === 'search_locations') {
      const query = this.cleanText(args.query, 180);
      const searchQuery = this.cleanText(args.searchQuery, 180);
      if (!query) throw new BadRequestException('Please provide the address or area you want to find.');
      const matches = await this.rides.searchLocations(query, searchQuery || undefined);
      return {
        data: {
          ok: true,
          query,
          matches: matches.map(({ lat, lng, label, precision }: any) => ({ label, precision, lat, lng })),
          instruction: 'Area-level matches are approximate; ask the customer to confirm the area or choose a map pin. Never claim an approximate area is an exact building.',
        },
      };
    }

    if (name === 'estimate_ride') {
      const ride = this.toRideDto(args);
      const quote = await this.rides.estimate(token, ride);
      return { data: { ok: true, quote: this.publicQuote(quote, ride.vehicleType) } };
    }

    if (name === 'find_shared_ride_matches') {
      const ride = await this.applySavedSafetyPreference(userId, token, this.toRideDto(args));
      if (ride.womenSafetyPreference) {
        return {
          data: {
            ok: true,
            matches: [],
            safetyRestriction: 'Shared-ride matching is unavailable while Women Safety is enabled because the current platform cannot guarantee a safety-compatible co-passenger. Offer a private ride instead.',
          },
          suggestedMatches: {
            pickupAddress: ride.pickupAddress,
            destinationAddress: ride.destinationAddress,
            vehicleType: ride.vehicleType,
            matches: [],
          },
        };
      }
      const quote = await this.rides.estimate(token, ride);
      const matches = await this.findSharedMatches(token, ride, quote);
      return {
        data: {
          ok: true,
          matchRule: 'Pickup and destination each within 3 km; same vehicle type; matched ride with an available seat.',
          matches,
        },
        suggestedMatches: {
          pickupAddress: ride.pickupAddress,
          destinationAddress: ride.destinationAddress,
          vehicleType: ride.vehicleType,
          matches,
        },
      };
    }

    if (name === 'search_explore_places') {
      const city = this.cleanText(args.city || 'Dhaka', 60);
      const interests = Array.isArray(args.interests)
        ? args.interests.slice(0, 8).map((value: unknown) => this.cleanText(value, 40)).filter(Boolean)
        : [];
      const expandedInterests = new Set<string>();
      for (const interest of interests) {
        const normalized = interest.toLowerCase();
        if (/histor|heritage|museum|culture/.test(normalized)) {
          ['history', 'culture', 'museum', 'architecture'].forEach(tag => expandedInterests.add(tag));
        } else if (/nature|park|wildlife/.test(normalized)) {
          ['nature', 'wildlife', 'forest', 'river', 'boat', 'walking'].forEach(tag => expandedInterests.add(tag));
        } else if (/adventure/.test(normalized)) {
          ['adventure', 'hiking', 'mountains', 'snorkelling'].forEach(tag => expandedInterests.add(tag));
        } else if (/photo/.test(normalized)) {
          expandedInterests.add('photography');
        } else if (/family/.test(normalized)) {
          expandedInterests.add('family');
        } else if (/beach|island/.test(normalized)) {
          ['beach', 'sunset', 'sunrise', 'island'].forEach(tag => expandedInterests.add(tag));
        } else {
          expandedInterests.add(normalized);
        }
      }
      const places = await this.tourist.getRecommendations(city || 'Dhaka', Array.from(expandedInterests).join(','));
      const relevantPlaces = expandedInterests.size
        ? places.filter(place => Number(place.matchScore) > 0)
        : places;
      return {
        data: {
          ok: true,
          city: city || 'Dhaka',
          places: relevantPlaces.slice(0, 8).map(place => ({
            id: place.id,
            name: place.name,
            category: place.category,
            address: place.address,
            description: place.description,
            tags: place.tags,
            estimatedVisitHours: place.estimatedVisitHours,
            distanceFromCurrentLocationKm: place.distanceFromCurrentLocationKm,
          })),
        },
      };
    }

    if (name === 'prepare_ride_confirmation') {
      const ride = await this.applySavedSafetyPreference(userId, token, this.toRideDto(args));
      const quote = await this.rides.estimate(token, ride);
      return {
        data: { ok: true, confirmationRequired: true, quote: this.publicQuote(quote, ride.vehicleType) },
        pendingAction: {
          actionType: 'create_ride',
          ride,
          quote: this.publicQuote(quote, ride.vehicleType),
        },
      };
    }


    if (name === 'prepare_multi_stop_ride') {
      const city = this.cleanText(args.city, 60);
      const placeIds = Array.isArray(args.placeIds)
        ? args.placeIds.slice(0, 10).map((value: unknown) => this.cleanText(value, 64))
        : [];
      if (placeIds.length < 2 || placeIds.length > 10
        || placeIds.some((id: string) => !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id))
        || new Set(placeIds).size !== placeIds.length) {
        throw new BadRequestException('Select 2–10 different places from the current Explore results.');
      }
      const ride = await this.applySavedSafetyPreference(userId, token, this.toRideDto({
        pickupAddress: args.pickupAddress,
        pickupLat: args.pickupLat,
        pickupLng: args.pickupLng,
        destinationAddress: 'Explore multi-stop itinerary',
        vehicleType: args.vehicleType,
        womenSafetyPreference: args.womenSafetyPreference,
        seatsRequested: args.seatsRequested,
        routeStopCity: city,
        routeStopIds: placeIds,
      }));
      const quote = await this.rides.estimateMultiStop(token, ride);
      const publicQuote = this.publicQuote(quote, ride.vehicleType);
      const preparedRide = {
        ...ride,
        destinationAddress: quote.destination.label,
        routeStopIds: quote.routeStops.map((stop: any) => stop.placeId),
      };
      return {
        data: {
          ok: true,
          city,
          optimizedStops: quote.routeStops.map((stop: any) => ({
            name: stop.name,
            address: stop.address,
            order: stop.order,
            distanceFromPreviousKm: stop.distanceFromPreviousKm,
            estimatedTravelMinutes: stop.estimatedTravelMinutes,
          })),
          quote: publicQuote,
          confirmationRequired: true,
        },
        pendingAction: {
          actionType: 'create_multi_stop_ride',
          ride: preparedRide,
          quote: publicQuote,
        },
      };
    }

    throw new BadRequestException('That DRIVE AI action is not available.');
  }

  private async hasSavedWomenSafety(userId: string, token: string): Promise<boolean> {
    const { data, error } = await this.database.userClient(token)
      .from('user_safety_preferences').select('women_safety_enabled')
      .eq('user_id', userId).maybeSingle();
    if (error) throw new ServiceUnavailableException('Could not verify your saved Women Safety preference. Please try again.');
    return data?.women_safety_enabled === true;
  }

  private async applySavedSafetyPreference(userId: string, token: string, ride: CreateRideDto): Promise<CreateRideDto> {
    if (ride.womenSafetyPreference) return ride;
    const enabled = await this.hasSavedWomenSafety(userId, token);
    return { ...ride, womenSafetyPreference: enabled };
  }

  private async findSharedMatches(token: string, ride: CreateRideDto, quote: any) {
    const { data, error } = await this.database.userClient(token).rpc('drive_find_shared_ride_matches', {
      p_pickup_lat: quote.pickup.lat,
      p_pickup_lng: quote.pickup.lng,
      p_destination_lat: quote.destination.lat,
      p_destination_lng: quote.destination.lng,
      p_vehicle_type: ride.vehicleType,
      p_max_pickup_distance_km: 3,
      p_max_destination_distance_km: 3,
    });
    if (error) throw new ServiceUnavailableException('Shared-ride matching is temporarily unavailable.');
    return data || [];
  }

  private toRideDto(input: any): CreateRideDto {
    const pickupAddress = this.cleanText(input.pickupAddress, 160);
    const coordinatePair = (latValue: unknown, lngValue: unknown, label: string) => {
      if (latValue === undefined || lngValue === undefined || latValue === null || lngValue === null) return {};
      const lat = Number(latValue);
      const lng = Number(lngValue);
      if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
        throw new BadRequestException('The selected map location is invalid. Please choose the location again.');
      }
      return label === 'pickup' ? { pickupLat: lat, pickupLng: lng } : { destinationLat: lat, destinationLng: lng };
    };
    const pickupCoordinates = coordinatePair(input.pickupLat, input.pickupLng, 'pickup');
    const destinationCoordinates = coordinatePair(input.destinationLat, input.destinationLng, 'destination');
    const routeStopIds = Array.isArray(input.routeStopIds)
      ? input.routeStopIds.slice(0, 10).map((value: unknown) => this.cleanText(value, 64))
      : [];
    const routeStopCity = this.cleanText(input.routeStopCity, 60);
    const destinationAddress = this.cleanText(input.destinationAddress, 160)
      || (routeStopIds.length ? 'Explore multi-stop itinerary' : '');
    const vehicleType = input.vehicleType as VehicleType;
    if (!pickupAddress || (!destinationAddress && !routeStopIds.length)) {
      throw new BadRequestException('Please provide a pickup and a destination or selected Explore stops.');
    }
    if (routeStopIds.length && (routeStopIds.length < 2 || !routeStopCity
      || routeStopIds.some((id: string) => !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id))
      || new Set(routeStopIds).size !== routeStopIds.length)) {
      throw new BadRequestException('Choose 2–10 unique Explore places from one city.');
    }
    if (!['car', 'bike', 'cng'].includes(vehicleType)) {
      throw new BadRequestException('Choose Car, Bike, or CNG.');
    }
    const seatsRequested = Number(input.seatsRequested ?? 1);
    if (!Number.isInteger(seatsRequested) || seatsRequested < 1 || seatsRequested > 8) {
      throw new BadRequestException('Requested seats must be between 1 and 8.');
    }
    return {
      pickupAddress,
      destinationAddress,
      ...pickupCoordinates,
      ...destinationCoordinates,
      vehicleType,
      isShared: input.isShared === true,
      womenSafetyPreference: input.womenSafetyPreference === true,
      seatsRequested,
      routePreference: 'balanced',
      ...(routeStopIds.length ? { routeStopIds, routeStopCity } : {}),
      notes: routeStopIds.length
        ? 'Multi-stop Explore itinerary prepared with DRIVE AI after customer review.'
        : 'Prepared with DRIVE AI after customer review.',
    };
  }

  private isCurrentLocationIntent(value: string): boolean {
    const text = String(value || '').trim();
    if (!text) return false;
    return /\b(?:detect|find|get|use|share|check)\s+(?:my\s+)?(?:current\s+)?(?:gps|location|position)\b|\bmy\s+(?:current\s+)?location\b|\bwhere\s+am\s+i\b|\bfrom\s+here\b|\bnear\s+me\b|\buse\s+this\s+location\b/i.test(text)
      || /(?:আমার\s*(?:বর্তমান\s*)?(?:লোকেশন|অবস্থান)|লোকেশন\s*ডিটেক্ট|এখান\s*থেকে|আমি\s*এখন\s*কোথায়|আমার\s*জিপিএস)/i.test(text)
      || /\b(?:amar|amr)\s+(?:current\s+)?(?:location|obosthan|gps)\b|\b(?:ekhane|ekhan)\s+theke\b|\bamar\s+location\s+detect\b/i.test(text)
      || /(?:موقعي الحالي|حدد موقعي|مكاني الحالي|من هنا|أين أنا|اين انا)/i.test(text)
      || /(?:मेरी लोकेशन|मेरा स्थान|मेरी वर्तमान स्थिति|यहीं से|मैं कहाँ हूँ|मैं कहां हूं)/i.test(text)
      || /(?:میری لوکیشن|میرا مقام|میری موجودہ جگہ|یہاں سے|میں کہاں ہوں)/i.test(text);
  }

  private isLocationStatement(value: string): boolean {
    const text = String(value || '').trim();
    if (!text) return false;
    return /(?:my\s+(?:home|house|address|pickup|current location|location)|i\s+(?:live|stay)\s+(?:at|in)|i(?:'m| am)\s+(?:at|in)|home address|pickup location|my location|address is|\b(?:amar|amr)\s+(?:basha|bari|thikana|location)|\b(?:basha|bari)\s+hocche|\bami\s+(?:achi|thaki)\b|বাসা হচ্ছে|আমার\s*(?:বাসা|বাড়ি|বাড়ি|ঠিকানা|লোকেশন)|আমি\s*(?:থাকি|আছি)|আমার ঠিকানা|পিকআপ|রিয়াজবাগ|রিয়াজবাগ|তালতলা|খিলগাঁও|ধানমন্ডি|গুলশান|বনানী|মিরপুর|উত্তরা|বসুন্ধরা|মতিঝিল|মহাখালী|বাড্ডা|রামপুরা|যাত্রাবাড়ী|যাত্রাবাড়ী|মালিবাগ|মোহাম্মদপুর)/i.test(text)
      || /\b(?:riazbagh|r[iy]azbagh|taltola|khilgaon|dhanmondi|gulshan|banani|mirpur|uttara|bashundhara|motijheel|mohakhali|badda|rampura|jatrabari|malibagh|mohammadpur)\b/i.test(text)
      || /(?:आमार|अमार)\s*(?:बाशा|बारी|ठिकाना)|(?:रियाजबाग|रियाज़बाग|तालतला|खिलगांव|खिलगाँव|धानमंडी|गुलशन|बनानी|मीरपुर|उत्तरा|बशुंधरा|मोतिझील|मोहाखाली|बड्डा|रामपुरा|जात्राबाड़ी|मालिबाग|मोहम्मदपुर)/i.test(text);
  }

  private cleanText(value: unknown, maxLength: number): string {
    if (typeof value !== 'string') return '';
    return value.trim().replace(/\s+/g, ' ').slice(0, maxLength);
  }

  private publicQuote(quote: any, vehicleType: VehicleType) {
    return {
      vehicleType,
      currency: 'BDT',
      estimatedFare: Number(quote.estimatedFare),
      estimatedDistanceKm: Number(quote.estimatedDistanceKm),
      estimatedDurationMinutes: Number(quote.estimatedDurationMinutes),
      pickupLabel: String(quote.pickup?.label || ''),
      destinationLabel: String(quote.destination?.label || ''),
      pickup: quote.pickup,
      destination: quote.destination,
      routeSummary: {
        provider: quote.routeSummary?.provider,
        note: quote.routeSummary?.note,
      },
      disclaimer: quote.fareEstimate?.disclaimer,
      routeStops: Array.isArray(quote.routeStops) ? quote.routeStops.map((stop: any) => ({
        name: stop.name,
        address: stop.address,
        order: stop.order,
        distanceFromPreviousKm: stop.distanceFromPreviousKm,
        estimatedTravelMinutes: stop.estimatedTravelMinutes,
      })) : [],
    };
  }
}
