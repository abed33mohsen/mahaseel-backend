import {
  CanActivate,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';

/** Fail closed: the legacy cookie callback does not match the frontend token flow. */
@Injectable()
export class GoogleAuthGuard implements CanActivate {
  canActivate(): never {
    throw new ServiceUnavailableException(
      'Google sign-in is temporarily unavailable. Use email and password.',
    );
  }
}
