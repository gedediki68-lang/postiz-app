import { Injectable } from '@nestjs/common';
import { telegramBotClient } from '@gitroom/nestjs-libraries/telegram-bot/telegram.bot.client';
import {
  TelegramBotCommandInterface,
  TelegramBotContext,
} from '@gitroom/nestjs-libraries/telegram-bot/telegram.bot.command.interface';
import { TelegramBotService } from '@gitroom/nestjs-libraries/database/prisma/telegram-bot/telegram-bot.service';

@Injectable()
export class StartCommand implements TelegramBotCommandInterface {
  constructor(private _telegramBotService: TelegramBotService) {}
  name = 'start';
  description = 'Hubungkan chat ke Postiz';
  unlinked = true;

  async run(context: TelegramBotContext, text: string) {
    if (!text) {
      await telegramBotClient.sendMessage(
        context.chatId,
        context.link
          ? `Chat ini terhubung ke ${context.organization.name}. Kirim teks, foto, atau video untuk membuat postingan. Contoh teks: Diskon 20% sampai Minggu! Atau kirim /help untuk melihat semua yang bisa kamu lakukan.`
          : `Untuk menghubungkan chat ini, buka ${process.env.FRONTEND_URL}/settings?tab=telegram_bot, tekan tombol untuk menghubungkan Telegram, lalu kirim perintah /start yang muncul ke chat ini.`
      );
      return;
    }

    const link =
      /^[A-Za-z0-9]{32}$/.test(text) &&
      (await this._telegramBotService.connectChat(text, {
        chatId: context.chatId,
        name: [context.from.first_name, context.from.last_name]
          .filter((p) => p)
          .join(' '),
        username: context.from.username,
      }));

    await telegramBotClient.sendMessage(
      context.chatId,
      link
        ? `Berhasil terhubung ke ${link.organization.name}. Kirim teks, foto, atau video untuk membuat postingan. Contoh teks: Diskon 20% sampai Minggu! Atau kirim /help untuk melihat semua yang bisa kamu lakukan.`
        : `Tautan ini sudah tidak berlaku. Buka ${process.env.FRONTEND_URL}/settings?tab=telegram_bot, buat tautan baru, lalu kirim perintah /start terbaru ke chat ini.`
    );
  }
}
