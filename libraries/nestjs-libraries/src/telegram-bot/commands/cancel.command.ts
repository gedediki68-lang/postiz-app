import { Injectable } from '@nestjs/common';
import { telegramBotClient } from '@gitroom/nestjs-libraries/telegram-bot/telegram.bot.client';
import {
  TelegramBotCommandInterface,
  TelegramBotContext,
} from '@gitroom/nestjs-libraries/telegram-bot/telegram.bot.command.interface';

@Injectable()
export class CancelCommand implements TelegramBotCommandInterface {
  name = 'cancel';
  description = 'Hentikan aksi saat ini';

  async run(context: TelegramBotContext) {
    await telegramBotClient.sendMessage(
      context.chatId,
      'Aksi dibatalkan. Kalau mau membuat postingan, kirim teks, foto, atau video. Contoh teks: Diskon 20% sampai Minggu! Atau kirim /help untuk melihat semua yang bisa kamu lakukan.'
    );
  }
}
