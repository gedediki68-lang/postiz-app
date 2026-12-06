import { Injectable } from '@nestjs/common';
import TelegramBot from 'node-telegram-bot-api';
import { telegramBotClient } from '@gitroom/nestjs-libraries/telegram-bot/telegram.bot.client';
import {
  TelegramBotCommandInterface,
  TelegramBotContext,
} from '@gitroom/nestjs-libraries/telegram-bot/telegram.bot.command.interface';
import {
  formatDate,
  htmlToText,
} from '@gitroom/nestjs-libraries/telegram-bot/telegram.bot.helpers';
import { TelegramBotService } from '@gitroom/nestjs-libraries/database/prisma/telegram-bot/telegram-bot.service';
import { NotificationService } from '@gitroom/nestjs-libraries/database/prisma/notifications/notification.service';

const pageSize = 10;

@Injectable()
export class NotificationsCommand implements TelegramBotCommandInterface {
  constructor(
    private _telegramBotService: TelegramBotService,
    private _notificationService: NotificationService
  ) {}
  name = 'notifications';
  description = 'Lihat notifikasi dan nyalakan atau matikan';

  async run(context: TelegramBotContext, text: string) {
    const value = text.toLowerCase();
    const enabled =
      value === 'on' || value === 'off'
        ? value === 'on'
        : context.link.notifications;
    if (enabled !== context.link.notifications) {
      await this._telegramBotService.changeNotifications(
        context.chatId,
        enabled
      );
    }

    const view = await this.list(context, enabled, 0);
    await telegramBotClient.sendMessage(context.chatId, view.text, {
      reply_markup: view.reply_markup,
    });
  }

  async callback(
    context: TelegramBotContext,
    data: string,
    query: TelegramBot.CallbackQuery
  ) {
    const [action, page] = data.split(':');
    const enabled =
      action === 'on' || action === 'off'
        ? action === 'on'
        : context.link.notifications;
    if (enabled !== context.link.notifications) {
      await this._telegramBotService.changeNotifications(
        context.chatId,
        enabled
      );
    }

    const view = await this.list(context, enabled, +page || 0);
    await telegramBotClient
      .editMessageText(view.text, {
        chat_id: context.chatId,
        message_id: query.message.message_id,
        reply_markup: view.reply_markup,
      })
      .catch(() => {});

    if (action === 'on' || action === 'off') {
      return enabled ? 'Notifikasi aktif.' : 'Notifikasi nonaktif.';
    }
  }

  private async list(
    context: TelegramBotContext,
    enabled: boolean,
    page: number
  ) {
    let result = await this._notificationService.getNotificationsPaginated(
      context.organization.id,
      0
    );
    const pages = Math.max(Math.ceil(result.total / pageSize), 1);
    const current = Math.min(Math.max(page, 0), pages - 1);
    const servicePage = Math.floor((current * pageSize) / result.limit);
    if (servicePage) {
      result = await this._notificationService.getNotificationsPaginated(
        context.organization.id,
        servicePage
      );
    }

    const start = current * pageSize - servicePage * result.limit;
    const notifications = result.notifications.slice(start, start + pageSize);

    return {
      text: [
        enabled
          ? 'Notifikasi aktif di chat ini. Kamu akan diberi tahu di sini saat ada postingan yang terbit atau gagal terbit.'
          : 'Notifikasi nonaktif di chat ini. Nyalakan kalau kamu mau diberi tahu di sini saat ada postingan yang terbit atau gagal terbit.',
        '',
        ...(notifications.length
          ? [
              `Notifikasi terbaru (${current * pageSize + 1}-${
                current * pageSize + notifications.length
              } dari ${result.total}, zona waktu ${context.timezone}):`,
              '',
              ...notifications.map(
                (p) =>
                  `${formatDate(p.createdAt, context.timezone)} - ${
                    htmlToText(p.content, 300).replace(/\s+/g, ' ') ||
                    '(kosong)'
                  }`
              ),
            ]
          : [
              'Belum ada notifikasi. Notifikasi akan muncul di sini setelah ada postingan yang terbit atau gagal.',
            ]),
      ]
        .join('\n')
        .slice(0, 4096),
      reply_markup: {
        inline_keyboard: [
          [
            {
              text: enabled
                ? '🔔 Matikan notifikasi'
                : '🔔 Nyalakan notifikasi',
              callback_data: `${this.name}:${
                enabled ? 'off' : 'on'
              }:${current}`,
            },
          ],
          [
            ...(current > 0
              ? [
                  {
                    text: '🔙 Lebih baru',
                    callback_data: `${this.name}:page:${current - 1}`,
                  },
                ]
              : []),
            ...(current < pages - 1
              ? [
                  {
                    text: '➡️ Lebih lama',
                    callback_data: `${this.name}:page:${current + 1}`,
                  },
                ]
              : []),
          ],
        ].filter((row) => row.length),
      },
    };
  }
}
