import { HttpException, Injectable } from '@nestjs/common';
import TelegramBot from 'node-telegram-bot-api';
import { Role } from '@prisma/client';
import { isEmail } from 'class-validator';
import { telegramBotClient } from '@gitroom/nestjs-libraries/telegram-bot/telegram.bot.client';
import {
  TelegramBotCommandInterface,
  TelegramBotContext,
} from '@gitroom/nestjs-libraries/telegram-bot/telegram.bot.command.interface';
import { OrganizationService } from '@gitroom/nestjs-libraries/database/prisma/organizations/organization.service';
import { NotificationService } from '@gitroom/nestjs-libraries/database/prisma/notifications/notification.service';
import { TelegramBotService } from '@gitroom/nestjs-libraries/database/prisma/telegram-bot/telegram-bot.service';
import { pricing } from '@gitroom/nestjs-libraries/database/prisma/subscriptions/pricing';

const roles: Record<Role, string> = {
  SUPERADMIN: 'Admin Utama',
  ADMIN: 'Admin',
  USER: 'Anggota',
};

const levels: Record<Role, number> = { USER: 0, ADMIN: 1, SUPERADMIN: 2 };

type Message = { chat_id: string; message_id: number };

type View = {
  text: string;
  reply_markup: TelegramBot.InlineKeyboardMarkup;
};

@Injectable()
export class TeamCommand implements TelegramBotCommandInterface {
  constructor(
    private _organizationService: OrganizationService,
    private _notificationService: NotificationService,
    private _telegramBotService: TelegramBotService
  ) {}
  name = 'team';
  description = 'Lihat dan kelola tim kamu';

  async run(context: TelegramBotContext) {
    await this.check(context);
    const { text, reply_markup } = await this.list(context, 0);
    await telegramBotClient.sendMessage(context.chatId, text, { reply_markup });
  }

  async callback(
    context: TelegramBotContext,
    data: string,
    query: TelegramBot.CallbackQuery
  ) {
    await this.check(context);
    const [action, id, role] = data.split(':');
    const message = {
      chat_id: context.chatId,
      message_id: query.message.message_id,
    };

    if (action === 'invite') {
      await this._telegramBotService.setInput(context.chatId, this.name, {
        message: message.message_id,
      });
      await this.edit(message, {
        text: 'Kirim alamat email orang yang mau kamu undang, contoh: teman@gmail.com. Ketik /cancel untuk batal.',
        reply_markup: {
          inline_keyboard: [
            [{ text: '❌ Batal', callback_data: `${this.name}:cancel` }],
          ],
        },
      });
      return;
    }

    if (action === 'link') {
      await this.edit(message, {
        text: 'Pilih peran untuk orang yang membuka link undangan ini:',
        reply_markup: {
          inline_keyboard: [
            [
              { text: 'Anggota', callback_data: `${this.name}:url:USER` },
              { text: 'Admin', callback_data: `${this.name}:url:ADMIN` },
            ],
            [{ text: '🔙 Kembali', callback_data: `${this.name}:page:0` }],
          ],
        },
      });
      return;
    }

    if (action === 'send' || action === 'url') {
      const pending =
        action === 'send'
          ? await this._telegramBotService.getInput(context.chatId)
          : null;
      if (
        action === 'send' &&
        (pending?.command !== this.name ||
          !pending.state.email ||
          pending.state.message !== message.message_id)
      ) {
        return 'Undangan ini sudah tertutup. Ketik /team untuk mulai lagi.';
      }

      if (pending) {
        await this._telegramBotService.clearInput(context.chatId);
      }

      await this.invite(
        context,
        message,
        pending?.state.email || '',
        id === 'ADMIN' ? 'ADMIN' : 'USER'
      );
      return;
    }

    if (action === 'cancel') {
      const pending = await this._telegramBotService.getInput(context.chatId);
      if (pending?.command === this.name) {
        await this._telegramBotService.clearInput(context.chatId);
      }
      await this.edit(message, await this.list(context, 0));
      return;
    }

    if (['member', 'role', 'setrole', 'remove', 'delete'].includes(action)) {
      const members = await this._organizationService.getTeamMembers(
        context.organization.id
      );
      const member = members.find((p) => p.id === id);
      if (!member || !this.manageable(context, member.role)) {
        await this.edit(message, await this.list(context, 0));
        return member
          ? 'Kamu tidak bisa mengelola anggota ini.'
          : 'Anggota ini sudah tidak ada di tim kamu.';
      }

      const page = Math.floor(members.indexOf(member) / 8);
      const back = [
        {
          text: '🔙 Kembali',
          callback_data: `${this.name}:member:${member.id}`,
        },
      ];

      if (action === 'role' && context.role === 'SUPERADMIN') {
        const next = member.role === 'ADMIN' ? 'USER' : 'ADMIN';
        await this.edit(message, {
          text: `Ubah peran ${member.user.email} dari ${
            roles[member.role]
          } menjadi ${roles[next]}?`,
          reply_markup: {
            inline_keyboard: [
              [
                {
                  text: '✅ Ya, ubah',
                  callback_data: `${this.name}:setrole:${member.id}:${next}`,
                },
                ...back,
              ],
            ],
          },
        });
        return;
      }

      if (action === 'remove') {
        await this.edit(message, {
          text: `Keluarkan ${member.user.email} dari ${context.organization.name}? Dia tidak akan bisa mengaksesnya lagi.`,
          reply_markup: {
            inline_keyboard: [
              [
                {
                  text: '🗑 Ya, keluarkan',
                  callback_data: `${this.name}:delete:${member.id}`,
                },
                ...back,
              ],
            ],
          },
        });
        return;
      }

      if (action === 'delete') {
        await this._organizationService.deleteTeamMember(
          context.organization,
          member.user.id
        );
        await this.edit(message, await this.list(context, page));
        return 'Anggota berhasil dikeluarkan.';
      }

      let toast = '';
      if (action === 'setrole' && context.role === 'SUPERADMIN') {
        const next = role === 'ADMIN' ? 'ADMIN' : 'USER';
        const { emailFailed } =
          await this._organizationService.updateTeamMemberRole(
            context.organization,
            member.user.id,
            next
          );
        member.role = next;
        toast = emailFailed
          ? 'Peran berhasil diubah, tapi email pemberitahuannya tidak terkirim.'
          : 'Peran berhasil diubah.';
      }

      await this.edit(message, {
        text: [
          member.user.email,
          `Peran: ${roles[member.role]}${member.disabled ? ', nonaktif' : ''}`,
        ].join('\n'),
        reply_markup: {
          inline_keyboard: [
            [
              ...(context.role === 'SUPERADMIN'
                ? [
                    {
                      text:
                        member.role === 'ADMIN'
                          ? 'Jadikan Anggota'
                          : 'Jadikan Admin',
                      callback_data: `${this.name}:role:${member.id}`,
                    },
                  ]
                : []),
              {
                text: '🗑 Keluarkan dari tim',
                callback_data: `${this.name}:remove:${member.id}`,
              },
            ],
            [
              {
                text: '🔙 Kembali',
                callback_data: `${this.name}:page:${page}`,
              },
            ],
          ],
        },
      });
      return toast;
    }

    await this.edit(message, await this.list(context, +id || 0));
  }

  async input(
    context: TelegramBotContext,
    message: TelegramBot.Message,
    state: Record<string, any>
  ) {
    await this._telegramBotService.clearInput(context.chatId);
    await this.check(context);

    if (state.message) {
      await telegramBotClient
        .editMessageReplyMarkup(
          { inline_keyboard: [] },
          { chat_id: context.chatId, message_id: state.message }
        )
        .catch(() => {});
    }

    const email = (message.text || '').trim();
    const valid = isEmail(email);
    const { message_id } = await telegramBotClient.sendMessage(
      context.chatId,
      valid
        ? `Pilih peran untuk ${email} di ${context.organization.name}:`
        : 'Itu bukan alamat email yang valid. Kirim lagi ya, contoh: teman@gmail.com. Ketik /cancel untuk batal.',
      {
        reply_markup: {
          inline_keyboard: [
            ...(valid
              ? [
                  [
                    {
                      text: 'Anggota',
                      callback_data: `${this.name}:send:USER`,
                    },
                    { text: 'Admin', callback_data: `${this.name}:send:ADMIN` },
                  ],
                ]
              : []),
            [{ text: '❌ Batal', callback_data: `${this.name}:cancel` }],
          ],
        },
      }
    );

    await this._telegramBotService.setInput(context.chatId, this.name, {
      message: message_id,
      ...(valid ? { email } : {}),
    });
  }

  private async check(context: TelegramBotContext) {
    if (context.role !== 'ADMIN' && context.role !== 'SUPERADMIN') {
      throw new HttpException(
        'Hanya admin yang bisa melihat dan mengelola tim.',
        400
      );
    }

    const organization =
      await this._organizationService.getOrgByIdWithSubscription(
        context.organization.id
      );
    if (
      !pricing[
        organization?.subscription?.subscriptionTier ||
          (!process.env.STRIPE_PUBLISHABLE_KEY ? 'ULTIMATE' : 'FREE')
      ]?.team_members
    ) {
      throw new HttpException(
        'Paket kamu tidak termasuk anggota tim. Upgrade paketnya di dashboard Postiz untuk mengundang tim kamu.',
        400
      );
    }
  }

  private manageable(context: TelegramBotContext, role: Role) {
    return levels[context.role] > levels[role];
  }

  private edit(message: Message, { text, reply_markup }: View) {
    return telegramBotClient
      .editMessageText(text, {
        ...message,
        reply_markup,
        disable_web_page_preview: true,
      })
      .catch(() => {});
  }

  private async invite(
    context: TelegramBotContext,
    message: Message,
    email: string,
    role: 'USER' | 'ADMIN'
  ) {
    const sendEmail = !!email && this._notificationService.hasEmailProvider();
    const { url, emailFailed } =
      await this._organizationService.inviteTeamMember(
        context.organization,
        context.user,
        { email, role, sendEmail }
      );

    await this.edit(message, {
      text: !email
        ? `Siapa pun yang membuka link ini dalam 2 hari ke depan akan bergabung ke ${context.organization.name} sebagai ${roles[role]}:\n${url}`
        : sendEmail && !emailFailed
        ? `Undangan terkirim ke ${email}. Dia akan bergabung ke ${context.organization.name} sebagai ${roles[role]}. Link di emailnya berlaku 2 hari.`
        : `${
            emailFailed
              ? 'Email undangannya tidak terkirim'
              : 'Email belum disetel di server ini'
          }, jadi kirim link ini ke ${email} sendiri ya. Linknya berlaku 2 hari dan dia akan bergabung ke ${
            context.organization.name
          } sebagai ${roles[role]}:\n${url}`,
      reply_markup: { inline_keyboard: [] },
    });
  }

  private async list(context: TelegramBotContext, page: number) {
    const members = await this._organizationService.getTeamMembers(
      context.organization.id
    );
    const pages = Math.max(Math.ceil(members.length / 8), 1);
    const index = Math.min(Math.max(page, 0), pages - 1);
    const items = members
      .slice(index * 8, index * 8 + 8)
      .map((p, i) => ({ ...p, number: index * 8 + i + 1 }));
    const manageable = items.filter((p) => this.manageable(context, p.role));

    return {
      text: [
        `Tim ${context.organization.name}${
          pages > 1 ? ` (halaman ${index + 1} dari ${pages})` : ''
        }:`,
        '',
        ...items.map(
          (p) =>
            `${p.number}. ${p.user.email} - ${roles[p.role]}${
              p.user.id === context.user.id ? ' (kamu)' : ''
            }${p.disabled ? ', nonaktif' : ''}`
        ),
        '',
        manageable.length
          ? 'Ketuk anggota untuk mengelolanya, atau undang orang baru.'
          : 'Undang orang untuk bergabung ke tim kamu.',
      ].join('\n'),
      reply_markup: {
        inline_keyboard: [
          ...manageable.map((p) => [
            {
              text: `${p.number}. ${p.user.email}`,
              callback_data: `${this.name}:member:${p.id}`,
            },
          ]),
          ...(pages > 1
            ? [
                [
                  ...(index > 0
                    ? [
                        {
                          text: 'Sebelumnya',
                          callback_data: `${this.name}:page:${index - 1}`,
                        },
                      ]
                    : []),
                  ...(index < pages - 1
                    ? [
                        {
                          text: 'Berikutnya',
                          callback_data: `${this.name}:page:${index + 1}`,
                        },
                      ]
                    : []),
                ],
              ]
            : []),
          [
            {
              text: '➕ Undang lewat email',
              callback_data: `${this.name}:invite`,
            },
            { text: '🔗 Link undangan', callback_data: `${this.name}:link` },
          ],
        ],
      },
    };
  }
}
