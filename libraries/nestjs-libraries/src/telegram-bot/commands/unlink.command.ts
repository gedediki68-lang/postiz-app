import { Injectable } from '@nestjs/common';
import { telegramBotClient } from '@gitroom/nestjs-libraries/telegram-bot/telegram.bot.client';
import {
  TelegramBotCommandInterface,
  TelegramBotContext,
} from '@gitroom/nestjs-libraries/telegram-bot/telegram.bot.command.interface';
import { TelegramBotService } from '@gitroom/nestjs-libraries/database/prisma/telegram-bot/telegram-bot.service';

@Injectable()
export class UnlinkCommand implements TelegramBotCommandInterface {
  constructor(private _telegramBotService: TelegramBotService) {}
  name = 'unlink';
  description = 'Lepaskan koneksi ke Postiz';

  async run(context: TelegramBotContext) {
    await this._telegramBotService.deleteLinkByChatId(context.chatId);
    await telegramBotClient.sendMessage(
      context.chatId,
      `Chat ini sudah tidak terhubung ke ${context.organization.name}. Kalau mau memakai bot lagi, hubungkan ulang dari pengaturan Postiz.`
    );
  }
}
