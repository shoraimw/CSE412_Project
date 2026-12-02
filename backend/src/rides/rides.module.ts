import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { FareModule } from '../fare/fare.module';
import { RoutesModule } from '../routes/routes.module';
import { SafetyModule } from '../safety/safety.module';
import { RidesController } from './rides.controller';
import { RidesService } from './rides.service';

@Module({
  imports: [AuthModule, FareModule, RoutesModule, SafetyModule],
  controllers: [RidesController],
  providers: [RidesService],
  exports: [RidesService],
})
export class RidesModule {}
