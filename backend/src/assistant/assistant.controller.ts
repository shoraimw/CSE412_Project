import { Body, Controller, ForbiddenException, Post, Req, UseGuards, Inject } from '@nestjs/common';
import { Request } from 'express';
import { AuthGuard } from '../auth/auth.guard';
import { AssistantChatDto, AssistantConfirmDto, AssistantSharedJoinDto } from './assistant.dto';
import { AssistantService } from './assistant.service';

type AssistantRequest = Request & {
  user: {
    id: string;
    accessToken: string;
    role: 'passenger' | 'driver' | 'vehicle_owner' | 'admin';
  };
};

@Controller('assistant')
@UseGuards(AuthGuard)
export class AssistantController {
  constructor(@Inject(AssistantService) private readonly assistant: AssistantService) {}

  @Post('chat')
  async chat(@Req() request: AssistantRequest, @Body() dto: AssistantChatDto) {
    if (request.user.role !== 'passenger') {
      throw new ForbiddenException('DRIVE AI ride assistance is available to customer accounts.');
    }
    return this.assistant.chat(request.user.id, request.user.accessToken, dto.messages);
  }

  @Post('prepare-shared-join')
  async prepareSharedJoin(@Req() request: AssistantRequest, @Body() dto: AssistantSharedJoinDto) {
    if (request.user.role !== 'passenger') {
      throw new ForbiddenException('Only customer accounts can prepare a shared-ride join.');
    }
    return this.assistant.prepareSharedJoin(request.user.id, request.user.accessToken, dto);
  }

  @Post('confirm')
  async confirm(@Req() request: AssistantRequest, @Body() dto: AssistantConfirmDto) {
    if (request.user.role !== 'passenger') {
      throw new ForbiddenException('Only customer accounts can confirm an AI-prepared ride action.');
    }
    return this.assistant.confirm(request.user.id, request.user.accessToken, dto);
  }
}
