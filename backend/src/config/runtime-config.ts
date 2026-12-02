export interface DriveAiBinding {
  run(model: string, input: Record<string, unknown>): Promise<any>;
}

export interface DriveRuntimeConfig {
  supabaseUrl: string;
  supabaseAnonKey: string;
  supabaseServiceRoleKey: string;
  corsOrigin: string;
  appBaseUrl: string;
  driveFareFinalizationSecret: string;
  driveBkashNumber?: string;
  twilioAccountSid?: string;
  twilioAuthToken?: string;
  twilioFromNumber?: string;
  ai?: DriveAiBinding;
  nodeEnv: string;
}

let runtimeConfig: DriveRuntimeConfig | undefined;

export function setDriveRuntimeConfig(config: DriveRuntimeConfig): void {
  runtimeConfig = config;
}

export function getDriveRuntimeConfig(): DriveRuntimeConfig {
  return runtimeConfig ?? {
    supabaseUrl: process.env.SUPABASE_URL || '',
    supabaseAnonKey: process.env.SUPABASE_ANON_KEY || '',
    supabaseServiceRoleKey: process.env.SUPABASE_SERVICE_ROLE_KEY || '',
    corsOrigin: process.env.CORS_ORIGIN || '',
    appBaseUrl: process.env.DRIVE_PUBLIC_URL || 'https://drive-platform-rouge.vercel.app',
    driveFareFinalizationSecret: process.env.DRIVE_FARE_FINALIZATION_SECRET || '',
    driveBkashNumber: process.env.DRIVE_BKASH_NUMBER || '',
    twilioAccountSid: process.env.TWILIO_ACCOUNT_SID || '',
    twilioAuthToken: process.env.TWILIO_AUTH_TOKEN || '',
    twilioFromNumber: process.env.TWILIO_FROM_NUMBER || '',
    ai: undefined,
    nodeEnv: process.env.NODE_ENV || 'development',
  };
}
