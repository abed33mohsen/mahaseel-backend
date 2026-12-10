import { IsUUID, IsNumber, Min, Max } from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';

export class PlaceBidDto {
  @ApiProperty({ description: 'Product (auction) ID' })
  @IsUUID()
  productId: string;

  @ApiProperty({ description: 'Bid amount — must exceed current highest bid' })
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  @Max(9999999999.99)
  @Type(() => Number)
  amount: number;
}
