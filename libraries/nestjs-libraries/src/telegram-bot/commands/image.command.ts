import { HttpException, Injectable } from '@nestjs/common';
import TelegramBot from 'node-telegram-bot-api';
import { telegramBotClient } from '@gitroom/nestjs-libraries/telegram-bot/telegram.bot.client';
import { translateError } from '@gitroom/nestjs-libraries/telegram-bot/telegram.bot.errors';
import {
  TelegramBotCommandInterface,
  TelegramBotContext,
} from '@gitroom/nestjs-libraries/telegram-bot/telegram.bot.command.interface';
import { MediaService } from '@gitroom/nestjs-libraries/database/prisma/media/media.service';
import { SubscriptionService } from '@gitroom/nestjs-libraries/database/prisma/subscriptions/subscription.service';
import { TelegramBotService } from '@gitroom/nestjs-libraries/database/prisma/telegram-bot/telegram-bot.service';
import { UploadFactory } from '@gitroom/nestjs-libraries/upload/upload.factory';
import { ioRedis } from '@gitroom/nestjs-libraries/redis/redis.service';

@Injectable()
export class ImageCommand implements TelegramBotCommandInterface {
  private storage = UploadFactory.createStorage();

  constructor(
    private _mediaService: MediaService,
    private _subscriptionService: SubscriptionService,
    private _telegramBotService: TelegramBotService
  ) {}
  name = 'image';
  description = 'Buat gambar dengan AI';

  async run(context: TelegramBotContext, text: string) {
    if (!process.env.OPENAI_API_KEY) {
      await telegramBotClient.sendMessage(
        context.chatId,
        'Maaf, fitur buat gambar dengan AI belum aktif di server ini.'
      );
      return;
    }

    if (!text) {
      await this._telegramBotService.setInput(context.chatId, this.name);
      await telegramBotClient.sendMessage(
        context.chatId,
        'Gambar apa yang mau kamu buat? Jelaskan dengan kata-kata ya, contoh: kucing oranye pakai kacamata di pantai waktu matahari terbenam. Ketik /cancel untuk batal.'
      );
      return;
    }

    await this.generate(context, text);
  }

  async input(context: TelegramBotContext, message: TelegramBot.Message) {
    const prompt = (message.text || '').trim();
    if (!prompt) {
      await telegramBotClient.sendMessage(
        context.chatId,
        'Kirim deskripsi gambarnya sebagai pesan teks ya, contoh: pemandangan gunung di pagi hari. Atau ketik /cancel untuk batal.'
      );
      return;
    }

    await this._telegramBotService.clearInput(context.chatId);
    await this.generate(context, prompt);
  }

  async callback(
    context: TelegramBotContext,
    data: string,
    query: TelegramBot.CallbackQuery
  ) {
    if (data !== 'again') {
      return;
    }

    const prompt = await ioRedis.get(
      this.key(context, query.message.message_id)
    );
    if (!prompt) {
      return 'Gambar ini sudah tidak bisa dibuat ulang. Ketik /image diikuti deskripsinya untuk membuat yang baru, contoh: /image kucing oranye di pantai';
    }

    await this.generate(context, prompt);
  }

  private key(context: TelegramBotContext, messageId: number) {
    return `telegramBotImage:${context.chatId}:${messageId}`;
  }

  private async generate(context: TelegramBotContext, prompt: string) {
    const org = context.organization;
    const noCredits =
      'Kredit AI untuk membuat gambar di akun kamu sudah habis. Isi ulang atau upgrade paketmu di dashboard Postiz dulu ya.';

    const total = await this._subscriptionService.checkCredits(org);
    if (process.env.STRIPE_PUBLISHABLE_KEY && total.credits <= 0) {
      await telegramBotClient.sendMessage(context.chatId, noCredits);
      return;
    }

    await telegramBotClient
      .sendChatAction(context.chatId, 'upload_photo')
      .catch(() => {});

    let output: string;
    let media: { id: string };
    try {
      const image = await this._mediaService.generateImage(prompt, org);
      const file = await this.storage.uploadSimple(
        'data:image/png;base64,' + image.output
      );
      media = await this._mediaService.saveFile(
        org.id,
        file.split('/').pop(),
        file
      );
      await this._subscriptionService.linkCreditsToMedia(
        org.id,
        [image.creditId],
        media.id
      );
      output = image.output;
    } catch (err) {
      await telegramBotClient.sendMessage(
        context.chatId,
        err instanceof HttpException && err.getStatus() === 402
          ? noCredits
          : `Gambar tidak bisa dibuat: ${translateError(
              err instanceof Error ? err.message : String(err)
            )}. Coba lagi dengan deskripsi yang berbeda ya.`
      );
      return;
    }

    const photo = Buffer.from(output, 'base64');
    const options = {
      caption: prompt.length > 1024 ? `${prompt.slice(0, 1021)}...` : prompt,
      reply_markup: {
        inline_keyboard: [
          [
            {
              text: '➕ Pakai di postingan',
              callback_data: `post:addmedia:${media.id}`,
            },
            { text: '🔄 Buat ulang', callback_data: `${this.name}:again` },
          ],
        ],
      },
    };
    const fileOptions = { filename: 'image.png', contentType: 'image/png' };
    const { message_id } = await telegramBotClient
      .sendPhoto(context.chatId, photo, options, fileOptions)
      .catch(() =>
        telegramBotClient.sendDocument(
          context.chatId,
          photo,
          options,
          fileOptions
        )
      );

    await ioRedis.set(this.key(context, message_id), prompt, 'EX', 86400);
  }
}
