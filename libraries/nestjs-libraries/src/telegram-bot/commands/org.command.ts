import { Injectable } from '@nestjs/common';
import TelegramBot from 'node-telegram-bot-api';
import { Role } from '@prisma/client';
import { telegramBotClient } from '@gitroom/nestjs-libraries/telegram-bot/telegram.bot.client';
import {
  TelegramBotCommandInterface,
  TelegramBotContext,
} from '@gitroom/nestjs-libraries/telegram-bot/telegram.bot.command.interface';
import { OrganizationService } from '@gitroom/nestjs-libraries/database/prisma/organizations/organization.service';
import { TelegramBotService } from '@gitroom/nestjs-libraries/database/prisma/telegram-bot/telegram-bot.service';

const roles: Record<Role, string> = {
  SUPERADMIN: 'Admin Utama',
  ADMIN: 'Admin',
  USER: 'Pengguna',
};

@Injectable()
export class OrgCommand implements TelegramBotCommandInterface {
  constructor(
    private _organizationService: OrganizationService,
    private _telegramBotService: TelegramBotService
  ) {}
  name = 'org';
  description = 'Pindah ke organisasi lain';

  async run(context: TelegramBotContext) {
    const { text, reply_markup } = await this.list(context, 0);
    await telegramBotClient.sendMessage(context.chatId, text, { reply_markup });
  }

  async callback(
    context: TelegramBotContext,
    data: string,
    query: TelegramBot.CallbackQuery
  ) {
    const [action, id] = data.split(':');
    const message = {
      chat_id: context.chatId,
      message_id: query.message.message_id,
    };

    if (action === 'use') {
      const organization = (await this.organizations(context)).find(
        (p) => p.id === id
      );
      if (!organization) {
        return 'Kamu bukan anggota organisasi ini. Pilih organisasi lain dari daftar.';
      }

      if (organization.id !== context.organization.id) {
        await this._telegramBotService.changeOrganization(
          context.chatId,
          organization.id
        );
        await this._telegramBotService.clearInput(context.chatId);
      }

      await telegramBotClient
        .editMessageText(
          `Sekarang kamu bekerja di ${organization.name} sebagai ${
            roles[organization.users[0].role]
          }. Semua yang kamu lakukan di sini, termasuk membuat postingan, berlaku untuk organisasi ini.`,
          message
        )
        .catch(() => {});
      return;
    }

    const { text, reply_markup } = await this.list(context, +id || 0);
    await telegramBotClient
      .editMessageText(text, { ...message, reply_markup })
      .catch(() => {});
  }

  private async organizations(context: TelegramBotContext) {
    return (await this._organizationService.getOrgsByUserId(context.user.id))
      .filter((p) => !p.users[0]?.disabled)
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  private async list(context: TelegramBotContext, page: number) {
    const organizations = await this.organizations(context);
    const current = `Saat ini kamu bekerja di ${
      context.organization.name
    } sebagai ${roles[context.role]}.`;
    if (organizations.length < 2) {
      return {
        text: `${current} Ini satu-satunya organisasi kamu. Kalau ada tim yang mengundangmu, kamu bisa bergabung ke organisasi lain.`,
        reply_markup: { inline_keyboard: [] },
      };
    }

    const pages = Math.ceil(organizations.length / 8);
    const index = Math.min(Math.max(page, 0), pages - 1);
    const items = organizations.slice(index * 8, index * 8 + 8);

    return {
      text: [
        current,
        '',
        `Organisasi kamu${
          pages > 1 ? ` (halaman ${index + 1} dari ${pages})` : ''
        }:`,
        ...items.map(
          (p, i) =>
            `${index * 8 + i + 1}. ${p.name} (${roles[p.users[0].role]})${
              p.id === context.organization.id ? ' - aktif' : ''
            }`
        ),
        '',
        'Ketuk organisasi yang mau kamu pakai.',
      ].join('\n'),
      reply_markup: {
        inline_keyboard: [
          ...items
            .filter((p) => p.id !== context.organization.id)
            .map((p) => [
              {
                text: p.name,
                callback_data: `${this.name}:use:${p.id}`,
              },
            ]),
          ...(pages > 1
            ? [
                [
                  ...(index > 0
                    ? [
                        {
                          text: '🔙 Sebelumnya',
                          callback_data: `${this.name}:page:${index - 1}`,
                        },
                      ]
                    : []),
                  ...(index < pages - 1
                    ? [
                        {
                          text: '➡️ Berikutnya',
                          callback_data: `${this.name}:page:${index + 1}`,
                        },
                      ]
                    : []),
                ],
              ]
            : []),
        ],
      },
    };
  }
}
