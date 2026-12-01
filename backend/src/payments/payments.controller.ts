import { Body, Controller, Get, Post, Param, Req, UseGuards, Inject } from '@nestjs/common';
import { Request } from 'express';
import { AuthGuard } from '../auth/auth.guard';
import { CreatePaymentIntentDto,CreatePaymentQuoteDto,ReportCashNotReceivedDto,SubmitPaymentReferenceDto } from './payments.dto';
import { PaymentsService } from './payments.service';

type AuthRequest=Request&{user:{id:string;email?:string;accessToken:string}};
@Controller('payments')
export class PaymentsController {
  constructor(@Inject(PaymentsService) private readonly payments:PaymentsService){}
  @Get('methods') methods(){return this.payments.paymentMethods();}
  @Get('currencies') currencies(){return {currencies:this.payments.supportedCurrencies(),baseCurrency:'BDT',gateway:'manual',settlementMethods:['bkash','cash'],gatewaySettlementCurrency:'BDT'};}
  @Get('rates') rates(){return this.payments.getRates();}
  @Post('quote') quote(@Body()d:CreatePaymentQuoteDto){return this.payments.createQuote(d.amountBDT,d.currency,d.rideId);}
  @Post('intent') @UseGuards(AuthGuard) intent(@Req()r:AuthRequest,@Body()d:CreatePaymentIntentDto){return this.payments.createIntent(r.user.id,r.user.accessToken,d);}
  @Post(':id/reference') @UseGuards(AuthGuard) submitReference(@Req()r:AuthRequest,@Param('id')id:string,@Body()d:SubmitPaymentReferenceDto){return this.payments.submitReference(r.user.id,r.user.accessToken,id,d.reference);}
  @Post(':id/switch-bkash') @UseGuards(AuthGuard) switchBkash(@Req()r:AuthRequest,@Param('id')id:string,@Body('demo')demo:unknown){return this.payments.switchCashToBkash(r.user.accessToken,id,demo);}
  @Get('driver-cash') @UseGuards(AuthGuard) driverCash(@Req()r:AuthRequest){return this.payments.driverCashPayments(r.user.id,r.user.accessToken);}
  @Post(':id/cash-received') @UseGuards(AuthGuard) cashReceived(@Req()r:AuthRequest,@Param('id')id:string){return this.payments.confirmCashReceived(r.user.id,r.user.accessToken,id);}
  @Post(':id/cash-paid') @UseGuards(AuthGuard) cashPaid(@Req()r:AuthRequest,@Param('id')id:string){return this.payments.reportCashPaid(r.user.id,r.user.accessToken,id);}
  @Post(':id/cash-not-received') @UseGuards(AuthGuard) cashNotReceived(@Req()r:AuthRequest,@Param('id')id:string,@Body()d:ReportCashNotReceivedDto){return this.payments.reportCashNotReceived(r.user.id,r.user.accessToken,id,d.note);}
  @Get('me') @UseGuards(AuthGuard) history(@Req()r:AuthRequest){return this.payments.history(r.user.id,r.user.accessToken);}
  @Get(':id/status') @UseGuards(AuthGuard) status(@Req()r:AuthRequest,@Param('id')id:string){return this.payments.paymentStatus(r.user.id,r.user.accessToken,id);}
  @Get(':id/receipt') @UseGuards(AuthGuard) receipt(@Req()r:AuthRequest,@Param('id')id:string){return this.payments.receipt(r.user.id,r.user.accessToken,id);}
}
