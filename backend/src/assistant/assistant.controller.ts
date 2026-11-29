import { Body, Controller, ForbiddenException, Post, Req, UseGuards, Inject } from '@nestjs/common';
import { Request } from 'express';
import { AuthGuard } from '../auth/auth.guard';
import { AssistantChatDto, AssistantConfirmDto, AssistantSharedJoinDto, AssistantVoiceDto } from './assistant.dto';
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

  private assertCustomerCapable(request: AssistantRequest) {
    const customerRoles: string[] = ['passenger', 'driver', 'vehicle_owner'];
    if (!customerRoles.includes(request.user.role)) {
      throw new ForbiddenException('DRIVE AI is available to customer, driver and vehicle-owner accounts.');
    }
  }

  @Post('chat')
  async chat(@Req() request: AssistantRequest, @Body() dto: AssistantChatDto) {
    this.assertCustomerCapable(request);
    return this.assistant.chat(request.user.id, request.user.accessToken, dto.messages, false, dto.replyLanguage || 'auto', dto.currentLocation);
  }

  @Post('prepare-shared-join')
  async prepareSharedJoin(@Req() request: AssistantRequest, @Body() dto: AssistantSharedJoinDto) {
    this.assertCustomerCapable(request);
    return this.assistant.prepareSharedJoin(request.user.id, request.user.accessToken, dto);
  }

  @Post('voice')
  async voice(@Req() request: AssistantRequest, @Body() dto: AssistantVoiceDto) {
    this.assertCustomerCapable(request);
    return this.assistant.voiceChat(request.user.id, request.user.accessToken, dto);
  }

  @Post('confirm')
  async confirm(@Req() request: AssistantRequest, @Body() dto: AssistantConfirmDto) {
    this.assertCustomerCapable(request);
    return this.assistant.confirm(request.user.id, request.user.accessToken, dto);
  }
}
