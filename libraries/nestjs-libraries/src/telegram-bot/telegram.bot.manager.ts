import {
  HttpException,
  Injectable,
  OnApplicationBootstrap,
} from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import TelegramBot from 'node-telegram-bot-api';
import { telegramBotClient } from '@gitroom/nestjs-libraries/telegram-bot/telegram.bot.client';
import { commandList } from '@gitroom/nestjs-libraries/telegram-bot/commands/command.list';
import {
  TelegramBotCommandInterface,
  TelegramBotContext,
} from '@gitroom/nestjs-libraries/telegram-bot/telegram.bot.command.interface';
import { TelegramBotService } from '@gitroom/nestjs-libraries/database/prisma/telegram-bot/telegram-bot.service';
import { UsersService } from '@gitroom/nestjs-libraries/database/prisma/users/users.service';
import { OrganizationService } from '@gitroom/nestjs-libraries/database/prisma/organizations/organization.service';
import { translateError } from '@gitroom/nestjs-libraries/telegram-bot/telegram.bot.errors';

@Injectable()
export class TelegramBotManager implements OnApplicationBootstrap {
  private _chats = new Map<string, Promise<void>>();
  private _pollingError = 0;

  constructor(
    private _moduleRef: ModuleRef,
    private _telegramBotService: TelegramBotService,
    private _usersService: UsersService,
    private _organizationService: OrganizationService
  ) {}

  onApplicationBootstrap() {
    if (
      !telegramBotClient ||
      process.env.TELEGRAM_CONTROL_BOT_POLLING === 'false'
    ) {
      return;
    }

    if (process.env.TELEGRAM_CONTROL_BOT_TOKEN === process.env.TELEGRAM_TOKEN) {
      console.error(
        'TELEGRAM_CONTROL_BOT_TOKEN has to be a different bot than TELEGRAM_TOKEN, the Telegram bot was not started'
      );
      return;
    }

    telegramBotClient.on('message', (message) =>
      this.queue(String(message.chat.id), () => this.message(message))
    );
    telegramBotClient.on('callback_query', (query) =>
      this.queue(String(query.message?.chat?.id || query.from.id), () =>
        this.callback(query)
      )
    );
    telegramBotClient.on('polling_error', (err: any) => {
      if (err?.response?.statusCode === 401) {
        telegramBotClient.stopPolling().catch(() => {});
        console.error(
          'Telegram rejected TELEGRAM_CONTROL_BOT_TOKEN, the Telegram bot was stopped'
        );
        return;
      }

      if (Date.now() - this._pollingError > 60000) {
        this._pollingError = Date.now();
        console.error('Telegram bot polling error', err?.message);
      }
    });
    telegramBotClient.on('error', (err: any) =>
      console.error('Telegram bot error', err?.message)
    );

    telegramBotClient
      .setMyCommands([
        ...this.commands()
          .filter((p) => !p.hidden)
          .map((p) => ({
            command: p.name,
            description: p.description,
          })),
        { command: 'help', description: 'Lihat semua kemampuan bot' },
      ])
      .catch((err) =>
        console.error('Telegram bot commands were not saved', err.message)
      );
    telegramBotClient.startPolling().catch(() => {});
  }

  private commands(): TelegramBotCommandInterface[] {
    return commandList.map((p) => this._moduleRef.get(p, { strict: false }));
  }

  private queue(chatId: string, run: () => Promise<void>) {
    const next = (this._chats.get(chatId) || Promise.resolve())
      .then(run)
      .catch((err) => console.error('Telegram bot error', err))
      .finally(() => {
        if (this._chats.get(chatId) === next) {
          this._chats.delete(chatId);
        }
      });
    this._chats.set(chatId, next);
  }

  private async context(
    chat: TelegramBot.Chat,
    from: TelegramBot.User
  ): Promise<TelegramBotContext> {
    const chatId = String(chat.id);
    const link = await this._telegramBotService.getLinkByChatId(chatId);
    if (!link) {
      return { chatId, from };
    }

    const user = await this._usersService.getUserById(link.userId);
    const organization =
      user?.activated &&
      (await this._organizationService.getOrgsByUserId(user.id)).find(
        (p) => p.id === link.organizationId && !p.users[0]?.disabled
      );
    if (!organization) {
      await this._telegramBotService.deleteLinkByChatId(chatId);
      return { chatId, from };
    }

    return {
      chatId,
      from,
      link,
      user,
      organization,
      role: organization.users[0]?.role,
      timezone: user.timezoneName || 'UTC',
    };
  }

  private async execute(chatId: string, run: () => Promise<void>) {
    try {
      await run();
    } catch (err) {
      if (!(err instanceof HttpException) || err.getStatus() >= 500) {
        console.error('Telegram bot error', err);
      }
      await telegramBotClient
        .sendMessage(
          chatId,
          err instanceof HttpException && err.getStatus() < 500
            ? translateError(err.message)
            : 'Ada yang tidak beres. Tunggu beberapa saat, lalu coba lagi ya.'
        )
        .catch(() => {});
    }
  }

  private async message(message: TelegramBot.Message) {
    if (message.chat.type !== 'private' || !message.from) {
      return;
    }

    const chatId = String(message.chat.id);
    const commands = this.commands();
    const [, name, text] =
      (message.text || '').match(/^\/([a-z_]+)(?:@\w+)?\s*([\s\S]*)$/i) || [];
    if (name) {
      await this._telegramBotService.clearInput(chatId);
    }

    const pending = name
      ? null
      : await this._telegramBotService.getInput(chatId);
    const input =
      pending && commands.find((p) => p.name === pending.command && p.input);
    const command = name
      ? commands.find((p) => p.name === name.toLowerCase())
      : input || commands.find((p) => p.name === 'post');

    if (!command) {
      await telegramBotClient.sendMessage(
        chatId,
        [
          'Kirim teks, foto, atau video untuk membuat postingan. Contoh teks: Diskon 20% sampai Minggu!\n\nAtau pakai perintah ini:',
          '',
          ...commands
            .filter((p) => !p.hidden)
            .map((p) => `/${p.name} - ${p.description}`),
        ].join('\n')
      );
      return;
    }

    const context = await this.context(message.chat, message.from);
    if (!context.link && !command.unlinked) {
      await telegramBotClient.sendMessage(
        chatId,
        `Chat ini belum terhubung ke Postiz. Buka ${process.env.FRONTEND_URL}/settings?tab=telegram_bot, tekan tombol untuk menghubungkan Telegram, lalu kirim perintah /start yang muncul ke chat ini.`
      );
      return;
    }

    await this.execute(chatId, () =>
      name
        ? command.run(context, text.trim())
        : input
        ? command.input(context, message, pending.state)
        : command.message(context, message)
    );
  }

  private async callback(query: TelegramBot.CallbackQuery) {
    const [name, ...data] = (query.data || '').split(':');
    const command = this.commands().find((p) => p.name === name);
    let text = '';

    if (query.message?.chat?.type === 'private' && command?.callback) {
      const context = await this.context(query.message.chat, query.from);
      if (context.link) {
        await this.execute(context.chatId, async () => {
          text = (await command.callback(context, data.join(':'), query)) || '';
        });
      } else {
        text =
          'Chat ini sudah tidak terhubung ke Postiz. Hubungkan lagi lewat pengaturan Postiz.';
      }
    }

    await telegramBotClient
      .answerCallbackQuery(query.id, text ? { text } : {})
      .catch(() => {});
  }
}
