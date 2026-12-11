import { Test } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { ResetPasswordService } from './services/reset-password.service';

// Real HTTP routes and actual guard: no Google provider/network/account is needed.
describe('Unavailable Google sign-in', () => {
  let app: INestApplication;
  const auth = {
    handleGoogleCallback: jest.fn(),
    signIn: jest
      .fn()
      .mockResolvedValue({
        accessToken: 'test-access',
        refreshToken: 'test-refresh',
      }),
  };
  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [AuthController],
      providers: [
        { provide: AuthService, useValue: auth },
        { provide: ResetPasswordService, useValue: {} },
      ],
    }).compile();
    app = module.createNestApplication({ logger: false });
    await app.init();
  });
  afterAll(async () => {
    await app?.close();
  });

  it.each(['/auth/google', '/auth/google/callback?code=old-code'])(
    'refuses %s without issuing cookies, tokens, or a provider redirect',
    async (path) => {
      const response = await request(app.getHttpServer()).get(path).expect(503);
      expect(response.body.message).toContain('temporarily unavailable');
      expect(response.headers['set-cookie']).toBeUndefined();
      expect(response.headers.location).toBeUndefined();
      expect(auth.handleGoogleCallback).not.toHaveBeenCalled();
    },
  );

  it('preserves the email/password sign-in route', async () => {
    const body = { email: 'buyer@tests.local', password: 'test-password' };
    const response = await request(app.getHttpServer())
      .post('/auth/signin')
      .send(body)
      .expect(200);
    expect(auth.signIn).toHaveBeenCalledWith(body);
    expect(response.body.accessToken).toBe('test-access');
  });
});
