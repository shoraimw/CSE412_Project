import { Type } from 'class-transformer';
import {
  ArrayMaxSize, ArrayMinSize, IsArray, IsIn, IsOptional, IsString,
  IsUUID, IsObject, MaxLength, ValidateNested,
} from 'class-validator';
import { CreateRideDto } from '../rides/rides.dto';

export class AssistantMessageDto {
  @IsIn(['user', 'assistant'])
  role!: 'user' | 'assistant';

  @IsString()
  @MaxLength(3000)
  content!: string;
}

export class AssistantChatDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(12)
  @ValidateNested({ each: true })
  @Type(() => AssistantMessageDto)
  messages!: AssistantMessageDto[];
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
