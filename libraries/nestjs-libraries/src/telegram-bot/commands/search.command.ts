import { Injectable } from '@nestjs/common';
import TelegramBot from 'node-telegram-bot-api';
import { telegramBotClient } from '@gitroom/nestjs-libraries/telegram-bot/telegram.bot.client';
import {
  TelegramBotCommandInterface,
  TelegramBotContext,
} from '@gitroom/nestjs-libraries/telegram-bot/telegram.bot.command.interface';
import { TelegramBotService } from '@gitroom/nestjs-libraries/database/prisma/telegram-bot/telegram-bot.service';
import { PostsCommand } from '@gitroom/nestjs-libraries/telegram-bot/commands/posts.command';

@Injectable()
export class SearchCommand implements TelegramBotCommandInterface {
  constructor(
    private _postsCommand: PostsCommand,
    private _telegramBotService: TelegramBotService
  ) {}
  name = 'search';
  description = 'Cari postingan kamu';

  async run(context: TelegramBotContext, text: string) {
    if (!text) {
      await this._telegramBotService.setInput(context.chatId, this.name);
      await telegramBotClient.sendMessage(
        context.chatId,
        'Ketik kata yang mau dicari di postingan kamu. Contoh: promo akhir tahun. Ketik /cancel untuk batal.'
      );
      return;
    }

    await this.search(context, text);
  }

  async input(context: TelegramBotContext, message: TelegramBot.Message) {
    await this.search(context, (message.text || '').trim());
  }

  async callback(context: TelegramBotContext) {
    await this.run(context, '');
  }

  private async search(context: TelegramBotContext, keywords: string) {
    if (keywords.length < 2) {
      await this._telegramBotService.setInput(context.chatId, this.name);
      await telegramBotClient.sendMessage(
        context.chatId,
        'Ketik minimal 2 huruf untuk mencari postingan. Contoh: promo. Ketik /cancel untuk batal.'
      );
      return;
    }

    await this._telegramBotService.clearInput(context.chatId);
    await this._postsCommand.search(context, keywords);
  }
}
