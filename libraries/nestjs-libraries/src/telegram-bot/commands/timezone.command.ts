import { Injectable } from '@nestjs/common';
import { telegramBotClient } from '@gitroom/nestjs-libraries/telegram-bot/telegram.bot.client';
import {
  TelegramBotCommandInterface,
  TelegramBotContext,
} from '@gitroom/nestjs-libraries/telegram-bot/telegram.bot.command.interface';
import { UsersService } from '@gitroom/nestjs-libraries/database/prisma/users/users.service';

@Injectable()
export class TimezoneCommand implements TelegramBotCommandInterface {
  constructor(private _usersService: UsersService) {}
  name = 'timezone';
  description = 'Lihat atau ubah zona waktu';

  async run(context: TelegramBotContext, text: string) {
    if (!text) {
      await telegramBotClient.sendMessage(
        context.chatId,
        `Zona waktu kamu saat ini ${context.timezone}. Untuk mengubahnya, kirim /timezone diikuti nama zona waktu. Contoh: /timezone Asia/Jakarta`
      );
      return;
    }

    let timezoneName = '';
    try {
      timezoneName = new Intl.DateTimeFormat('en', {
        timeZone: text,
      }).resolvedOptions().timeZone;
    } catch (err) {}

    if (!timezoneName) {
      await telegramBotClient.sendMessage(
        context.chatId,
        `${text} bukan nama zona waktu yang dikenal. Coba lagi dengan nama seperti Asia/Jakarta atau Europe/London. Contoh: /timezone Asia/Jakarta`
      );
      return;
    }

    await this._usersService.updateTimezone(context.user.id, { timezoneName });
    await telegramBotClient.sendMessage(
      context.chatId,
      `Zona waktu kamu saat ini ${timezoneName}, di bot ini dan dashboard Postiz. Jadwal baru akan memakai zona waktu itu.`
    );
  }
}
