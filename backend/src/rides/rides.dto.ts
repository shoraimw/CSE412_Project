import {Type} from 'class-transformer';
import {ArrayMaxSize,ArrayMinSize,ArrayUnique,IsArray,IsBoolean,IsIn,IsNumber,IsOptional,IsString,IsUUID,Max,MaxLength,Min,ValidateNested} from 'class-validator';
export class RideLocationDto{@Type(()=>Number)@IsNumber()@Min(-90)@Max(90)lat!:number;@Type(()=>Number)@IsNumber()@Min(-180)@Max(180)lng!:number;@IsOptional()@Type(()=>Number)@IsNumber()@Min(0)@Max(360)heading?:number;@IsOptional()@Type(()=>Number)@IsNumber()@Min(0)@Max(300)speedKph?:number;}
export class CreateRideDto{
 @IsString()@MaxLength(160)pickupAddress!:string;
 @IsString()@MaxLength(160)destinationAddress!:string;
 @IsIn(['car','bike','cng'])vehicleType!:'car'|'bike'|'cng';
 @IsOptional()@IsBoolean()isShared?:boolean;
 @IsOptional()@IsBoolean()womenSafetyPreference?:boolean;
 @IsOptional()@ValidateNested()@Type(()=>RideLocationDto)safetyInitialLocation?:RideLocationDto;
 @IsOptional()@Type(()=>Number)@IsNumber()@Min(1)@Max(8)seatsRequested?:number;
 @IsOptional()@IsString()@MaxLength(500)notes?:string;
 @IsOptional()@Type(()=>Number)@IsNumber()@Min(-90)@Max(90)pickupLat?:number;
 @IsOptional()@Type(()=>Number)@IsNumber()@Min(-180)@Max(180)pickupLng?:number;
 @IsOptional()@Type(()=>Number)@IsNumber()@Min(-90)@Max(90)destinationLat?:number;
 @IsOptional()@Type(()=>Number)@IsNumber()@Min(-180)@Max(180)destinationLng?:number;
 @IsOptional()@IsIn(['fastest','shortest','balanced'])routePreference?:'fastest'|'shortest'|'balanced';
 @IsOptional()@IsString()@MaxLength(60)routeStopCity?:string;
 @IsOptional()@IsArray()@ArrayMinSize(2)@ArrayMaxSize(10)@ArrayUnique()@IsUUID('4',{each:true})routeStopIds?:string[];
 @IsOptional()@IsArray()@ArrayMinSize(2)@ArrayMaxSize(100)@ValidateNested({each:true})@Type(()=>RideLocationDto)safetyPlannedRoute?:RideLocationDto[];
}
export class RideStatusDto{@IsIn(['driver_arriving','in_progress','completed','cancelled'])status!:string;}

export class RideMessageDto {
 @IsString() @MaxLength(2000) body!: string;
}
export class RideCancellationDto {
 @IsString() @MaxLength(500) reason!: string;
 @IsOptional() @IsBoolean() emergency?: boolean;
 @IsOptional() @ValidateNested() @Type(()=>RideLocationDto) location?: RideLocationDto;
}
export class RideCancellationResponseDto {
 @IsBoolean() approve!: boolean;
 @IsOptional() @IsString() @MaxLength(500) note?: string;
}
