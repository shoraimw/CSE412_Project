import { Type } from 'class-transformer';
import {
  ArrayMaxSize, ArrayMinSize, IsArray, IsIn, IsOptional, IsString, IsNumber,
  IsUUID, IsObject, Matches, MaxLength, ValidateNested, Min, Max,
} from 'class-validator';
import { CreateRideDto } from '../rides/rides.dto';

export class AssistantMessageDto {
  @IsIn(['user', 'assistant'])
  role!: 'user' | 'assistant';

  @IsString()
  @MaxLength(3000)
  content!: string;
}

export class AssistantCurrentLocationDto {
  @Type(() => Number)
  @IsNumber()
  @Min(-90)
  @Max(90)
  lat!: number;

  @Type(() => Number)
  @IsNumber()
  @Min(-180)
  @Max(180)
  lng!: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  @Max(10000)
  accuracy?: number;
}

export class AssistantChatDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(12)
  @ValidateNested({ each: true })
  @Type(() => AssistantMessageDto)
  messages!: AssistantMessageDto[];

  @IsOptional()
  @ValidateNested()
  @Type(() => AssistantCurrentLocationDto)
  currentLocation?: AssistantCurrentLocationDto;

  @IsOptional()
  @IsIn(['auto', 'bn', 'en', 'ar', 'zh', 'hi', 'ur', 'ja', 'ko', 'fr', 'es', 'de', 'ru', 'th', 'ms', 'tr', 'it', 'pt', 'id', 'ne'])
  replyLanguage?: string;
}


export class AssistantVoiceDto {
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(11)
  @ValidateNested({ each: true })
  @Type(() => AssistantMessageDto)
  messages?: AssistantMessageDto[];

  @IsString()
  @MaxLength(3600000)
  @Matches(/^[A-Za-z0-9+/]+={0,2}$/)
  audioBase64!: string;

  @IsOptional()
  @IsIn(['audio/webm', 'audio/webm;codecs=opus', 'audio/mp4', 'audio/ogg', 'audio/ogg;codecs=opus', 'audio/wav', 'audio/mpeg'])
  mediaType?: string;

  @IsOptional()
  @IsIn(['auto', 'bn', 'en', 'ar', 'zh', 'hi', 'ur', 'ja', 'ko', 'fr', 'es', 'de', 'ru', 'th', 'ms', 'tr', 'it', 'pt', 'id', 'ne'])
  language?: string;

  @IsOptional()
  @ValidateNested()
  @Type(() => AssistantCurrentLocationDto)
  currentLocation?: AssistantCurrentLocationDto;
}

export class AssistantSharedJoinDto {
  @IsUUID()
  rideId!: string;

  @IsString()
  @MaxLength(160)
  pickupAddress!: string;

  @IsString()
  @MaxLength(160)
  destinationAddress!: string;

  @IsIn(['car', 'bike', 'cng'])
  vehicleType!: 'car' | 'bike' | 'cng';
}

export class AssistantConfirmDto {
  @IsIn(['create_ride', 'create_multi_stop_ride', 'join_shared_ride'])
  actionType!: 'create_ride' | 'create_multi_stop_ride' | 'join_shared_ride';

  @IsOptional()
  @ValidateNested()
  @Type(() => CreateRideDto)
  ride?: CreateRideDto;

  @IsOptional()
  @ValidateNested()
  @Type(() => AssistantSharedJoinDto)
  sharedRide?: AssistantSharedJoinDto;

  @IsOptional()
  @IsObject()
  quote?: Record<string, unknown>;
}
