import { Injectable } from '@nestjs/common';
import striptags from 'striptags';
import { RequestContext } from '@mastra/core/di';
import { telegramBotClient } from '@gitroom/nestjs-libraries/telegram-bot/telegram.bot.client';
import {
  TelegramBotCommandInterface,
  TelegramBotContext,
} from '@gitroom/nestjs-libraries/telegram-bot/telegram.bot.command.interface';
import { MastraService } from '@gitroom/nestjs-libraries/chat/mastra.service';

@Injectable()
export class AskCommand implements TelegramBotCommandInterface {
  constructor(private _mastraService: MastraService) {}
  name = 'ask';
  description = 'Tanya agen AI Postiz';

  async run(context: TelegramBotContext, text: string) {
    if (!process.env.OPENAI_API_KEY) {
      await telegramBotClient.sendMessage(
        context.chatId,
        'Agen AI belum diaktifkan di server ini. Coba perintah lain, atau kirim /help untuk melihat daftarnya.'
      );
      return;
    }

    if (!text) {
      await telegramBotClient.sendMessage(
        context.chatId,
        'Ketik /ask lalu pertanyaan atau permintaanmu. Contoh: /ask jadwalkan postingan tentang peluncuran kami di LinkedIn besok pagi'
      );
      return;
    }

    await telegramBotClient
      .sendChatAction(context.chatId, 'typing')
      .catch(() => {});

    const requestContext = new RequestContext<{ organization: string }>();
    requestContext.set('organization', JSON.stringify(context.organization));

    const mastra = await this._mastraService.mastra();
    const answer = await mastra.getAgent('postiz').generate(text, {
      requestContext: requestContext as any,
      memory: {
        thread: `telegram_${context.organization.id}_${context.chatId}`,
        resource: context.organization.id,
      },
    });

    for (const part of striptags(answer.text || '').match(
      /[\s\S]{1,4000}/g
    ) || [
      'Agen tidak menjawab. Coba kirim pertanyaanmu lagi dengan kalimat yang lebih sederhana.',
    ]) {
      await telegramBotClient.sendMessage(context.chatId, part);
    }
  }
}
