import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { DatabaseModule } from '../database/database.module';
import { RidesModule } from '../rides/rides.module';
import { TouristModule } from '../tourist/tourist.module';
import { AssistantController } from './assistant.controller';
import { AssistantService } from './assistant.service';

@Module({
  imports: [AuthModule, DatabaseModule, RidesModule, TouristModule],
  controllers: [AssistantController],
  providers: [AssistantService],
})
export class AssistantModule {}
