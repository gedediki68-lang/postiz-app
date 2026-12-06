import { Injectable } from '@nestjs/common';
import TelegramBot from 'node-telegram-bot-api';
import { ShortLinkPreference } from '@prisma/client';
import { telegramBotClient } from '@gitroom/nestjs-libraries/telegram-bot/telegram.bot.client';
import {
  TelegramBotCommandInterface,
  TelegramBotContext,
} from '@gitroom/nestjs-libraries/telegram-bot/telegram.bot.command.interface';
import { OrganizationService } from '@gitroom/nestjs-libraries/database/prisma/organizations/organization.service';

const options: { value: ShortLinkPreference; label: string }[] = [
  { value: 'ASK', label: 'Tanya setiap kali' },
  { value: 'YES', label: 'Selalu buat link pendek' },
  { value: 'NO', label: 'Jangan pernah buat link pendek' },
];

@Injectable()
export class ShortlinkCommand implements TelegramBotCommandInterface {
  constructor(private _organizationService: OrganizationService) {}
  name = 'shortlink';
  description = 'Atur cara link dipendekkan';

  async run(context: TelegramBotContext) {
    const { text, reply_markup } = await this.view(context);
    await telegramBotClient.sendMessage(context.chatId, text, { reply_markup });
  }

  async callback(
    context: TelegramBotContext,
    data: string,
    query: TelegramBot.CallbackQuery
  ) {
    const option = options.find((p) => p.value === data);
    if (!option) {
      return;
    }

    if (!this.admin(context)) {
      return 'Hanya admin yang bisa mengubah pengaturan link pendek. Minta admin organisasi untuk mengubahnya.';
    }

    await this._organizationService.updateShortlinkPreference(
      context.organization.id,
      option.value
    );

    const { text, reply_markup } = await this.view(context);
    await telegramBotClient
      .editMessageText(text, {
        chat_id: context.chatId,
        message_id: query.message.message_id,
        reply_markup,
      })
      .catch(() => {});
    return 'Pengaturan disimpan. Pilihan baru langsung dipakai.';
  }

  private admin(context: TelegramBotContext) {
    return context.role === 'ADMIN' || context.role === 'SUPERADMIN';
  }

  private async view(context: TelegramBotContext) {
    const current =
      (
        await this._organizationService.getShortlinkPreference(
          context.organization.id
        )
      )?.shortlink || 'ASK';

    return {
      text: [
        `Pengaturan link pendek di ${context.organization.name}: ${
          options.find((p) => p.value === current)?.label || current
        }.`,
        'Pilih cara Postiz menangani link di postingan kamu. Link pendek memberi statistik klik.',
        ...(this.admin(context)
          ? []
          : [
              '',
              'Hanya admin yang bisa mengubah pengaturan link pendek. Minta admin organisasi untuk mengubahnya.',
            ]),
      ].join('\n'),
      reply_markup: {
        inline_keyboard: this.admin(context)
          ? options.map((p) => [
              {
                text: `${p.value === current ? '[x]' : '[ ]'} ${p.label}`,
                callback_data: `${this.name}:${p.value}`,
              },
            ])
          : [],
      },
    };
  }
}
