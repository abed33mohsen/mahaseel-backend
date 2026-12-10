import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';

import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { JwtService } from '@nestjs/jwt';
import { RedisService } from 'src/shared/redis/redis.service';
import * as crypto from 'crypto';

import { User } from '../../users/entities/user.entity';
import { PasswordService } from './password.service';
import { MailProvider } from 'src/shared/mail/mail.provider';
import { EmailTemplate } from 'src/common/enums/email.enum';
import { ChangePasswordDto } from '../dto/change-password.dto';

@Injectable()
export class ResetPasswordService {
  private readonly CODE_TTL_MS = 10 * 60 * 1000; // 10 min — code validity
  private readonly VERIFIED_TTL_MS = 15 * 60 * 1000; // 15 min — window to set new password
  private readonly MAX_ATTEMPTS = 3;

  constructor(
    @InjectRepository(User)
    private readonly usersRepository: Repository<User>,
    private readonly passwordService: PasswordService,
    private readonly mail: MailProvider,
    private readonly jwt: JwtService,
    private readonly redis: RedisService,
  ) {}

  /* =====================================================
      SEND RESET CODE
  ===================================================== */

  async sendResetCode(email: string) {
    const user = await this.usersRepository
      .createQueryBuilder('user')
      .addSelect(['user.resetCode', 'user.resetExpires', 'user.resetAttempts'])
      .where('user.email = :email', { email })
      .getOne();

    // Always return the same message to avoid user enumeration
    if (!user) {
      return { message: 'If the email exists, a reset code was sent.' };
    }

    const code = crypto.randomInt(100_000, 999_999).toString();

    user.resetCode = code;
    user.resetExpires = new Date(Date.now() + this.CODE_TTL_MS);
    user.resetAttempts = 0;
    user.isResetVerified = false;

    await this.usersRepository.save(user);

    await this.mail.send({
      to: user.email,
      template: EmailTemplate.PASSWORD_RESET,
      subject: 'Reset your Mahaseel password',
      context: { code },
    });

    return { message: 'If the email exists, a reset code was sent.' };
  }

  /* =====================================================
      VERIFY RESET CODE
  ===================================================== */

  async verifyResetCode(email: string, code: string) {
    const user = await this.usersRepository
      .createQueryBuilder('user')
      .addSelect([
        'user.resetCode',
        'user.resetExpires',
        'user.resetAttempts',
        'user.isResetVerified',
      ])
      .where('user.email = :email', { email })
      .getOne();

    if (!user) throw new BadRequestException('Invalid or expired code');

    if (!user.resetExpires || user.resetExpires < new Date()) {
      throw new BadRequestException('Code expired');
    }

    if (user.resetAttempts >= this.MAX_ATTEMPTS) {
      throw new BadRequestException('Too many failed attempts');
    }

    if (user.resetCode !== code) {
      user.resetAttempts += 1;
      await this.usersRepository.save(user);
      throw new BadRequestException('Invalid reset code');
    }

    // Open the 15-minute window to set a new password
    user.isResetVerified = true;
    user.resetCode = null;
    user.resetExpires = new Date(Date.now() + this.VERIFIED_TTL_MS);
    user.resetAttempts = 0;

    const resetDeadline = user.resetExpires!.getTime();
    await this.usersRepository.save(user);

    const resetToken = await this.jwt.signAsync({
      sub: user.id, purpose: 'password-reset', version: user.tokenVersion,
      deadline: resetDeadline,
    }, { expiresIn: '15m' });
    return { message: 'Code verified successfully', resetToken };
  }

  /* =====================================================
      CHANGE PASSWORD
  ===================================================== */

  async changePassword(changePasswordDto: ChangePasswordDto) {
    let proof: { sub: string; purpose: string; version: number; deadline: number };
    try { proof = await this.jwt.verifyAsync(changePasswordDto.resetToken); }
    catch { throw new BadRequestException('Invalid or expired reset verification'); }
    if (proof.purpose !== 'password-reset') throw new BadRequestException('Invalid reset verification');
    const password = await this.passwordService.hash(changePasswordDto.newPassword);
    const userId = await this.usersRepository.manager.transaction(async manager => {
      const user = await manager.getRepository(User).createQueryBuilder('user')
        .addSelect(['user.isResetVerified', 'user.resetExpires', 'user.refreshTokenHash'])
        .where('user.email = :email', { email: changePasswordDto.email })
        .setLock('pessimistic_write').getOne();
      if (!user || user.id !== proof.sub || !user.isResetVerified ||
          user.tokenVersion !== proof.version || !user.resetExpires ||
          user.resetExpires.getTime() !== proof.deadline || user.resetExpires < new Date()) {
        throw new BadRequestException('Invalid or expired reset verification');
      }
      user.password = password;
      user.refreshTokenHash = null;
      user.tokenVersion += 1;
      user.resetCode = null;
      user.resetExpires = null;
      user.resetAttempts = 0;
      user.isResetVerified = false;
      await manager.save(user);
      return user.id;
    });
    await this.redis.del('auth_user:' + userId);
    return { message: 'Password changed successfully' };
  }
}
