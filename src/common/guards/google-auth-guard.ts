import { Injectable, ServiceUnavailableException, ExecutionContext } from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { ConfigService } from '@nestjs/config';
@Injectable()
export class GoogleAuthGuard extends AuthGuard('google') {
  constructor(private readonly config: ConfigService) { super(); }
  canActivate(context: ExecutionContext) {
    if (!this.config.get('google.clientId') || !this.config.get('google.clientSecret') || !this.config.get('google.callbackUrl')) {
      throw new ServiceUnavailableException('Google sign-in is not configured');
    }
    return super.canActivate(context);
  }
}
