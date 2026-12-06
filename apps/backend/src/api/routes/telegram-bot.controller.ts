import { Controller, Delete, Get, Param, Post } from '@nestjs/common';
import { GetOrgFromRequest } from '@gitroom/nestjs-libraries/user/org.from.request';
import { GetUserFromRequest } from '@gitroom/nestjs-libraries/user/user.from.request';
import { Organization, User } from '@prisma/client';
import { ApiTags } from '@nestjs/swagger';
import { TelegramBotService } from '@gitroom/nestjs-libraries/database/prisma/telegram-bot/telegram-bot.service';

@ApiTags('Telegram Bot')
@Controller('/telegram-bot')
export class TelegramBotController {
  constructor(private _telegramBotService: TelegramBotService) {}

  @Get('/')
  async getLinks(
    @GetOrgFromRequest() org: Organization,
    @GetUserFromRequest() user: User
  ) {
    return this._telegramBotService.getLinks(org.id, user.id);
  }

  @Post('/link')
  async createLink(
    @GetOrgFromRequest() org: Organization,
    @GetUserFromRequest() user: User
  ) {
    return this._telegramBotService.createLinkCode(org.id, user.id);
  }

  @Delete('/:id')
  async deleteLink(
    @GetOrgFromRequest() org: Organization,
    @GetUserFromRequest() user: User,
    @Param('id') id: string
  ) {
    await this._telegramBotService.deleteLink(org.id, user.id, id);
    return { success: true };
  }
}
