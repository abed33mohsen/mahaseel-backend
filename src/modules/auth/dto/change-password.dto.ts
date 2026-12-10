import { IsEmail, IsString, MaxLength, MinLength } from 'class-validator';

// Replace loose @Body() params with a proper DTO:
export class ChangePasswordDto {
  @IsEmail()
  email: string;
  @IsString()
  @MinLength(20)
  @MaxLength(2048)
  resetToken: string;
  @MaxLength(72)
  @MinLength(8)
  newPassword: string;
}
