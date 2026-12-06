import { HttpException, Injectable } from '@nestjs/common';
import TelegramBot from 'node-telegram-bot-api';
import { chunk, orderBy, sortBy } from 'lodash';
import dayjs from 'dayjs';
import utc from 'dayjs/plugin/utc';
import timezone from 'dayjs/plugin/timezone';
import { Organization } from '@prisma/client';
import { telegramBotClient } from '@gitroom/nestjs-libraries/telegram-bot/telegram.bot.client';
import {
  TelegramBotCommandInterface,
  TelegramBotContext,
} from '@gitroom/nestjs-libraries/telegram-bot/telegram.bot.command.interface';
import {
  cut,
  providerName,
} from '@gitroom/nestjs-libraries/telegram-bot/telegram.bot.helpers';
import { IntegrationService } from '@gitroom/nestjs-libraries/database/prisma/integrations/integration.service';
import { IntegrationManager } from '@gitroom/nestjs-libraries/integrations/integration.manager';
import { PostsService } from '@gitroom/nestjs-libraries/database/prisma/posts/posts.service';
import { TelegramBotService } from '@gitroom/nestjs-libraries/database/prisma/telegram-bot/telegram-bot.service';
import { pricing } from '@gitroom/nestjs-libraries/database/prisma/subscriptions/pricing';

dayjs.extend(utc);
dayjs.extend(timezone);

type Channel = Awaited<
  ReturnType<IntegrationService['getIntegrationsList']>
>[number];

type Setting = {
  title: string;
  description: string;
  type: 'checkbox' | 'text' | 'textarea';
  value: any;
};

type Screen = {
  text: string;
  reply_markup: TelegramBot.InlineKeyboardMarkup;
};

type Message = { chat_id: string; message_id: number };

@Injectable()
export class ChannelsCommand implements TelegramBotCommandInterface {
  constructor(
    private _integrationService: IntegrationService,
    private _integrationManager: IntegrationManager,
    private _postsService: PostsService,
    private _telegramBotService: TelegramBotService
  ) {}
  name = 'channels';
  description = 'Kelola akun sosial media kamu';

  async run(context: TelegramBotContext) {
    const { text, reply_markup } = await this.list(context, 0);
    await telegramBotClient.sendMessage(context.chatId, text, { reply_markup });
  }

  async callback(
    context: TelegramBotContext,
    data: string,
    query: TelegramBot.CallbackQuery
  ) {
    const [action, id, value] = data.split(':');
    const message = {
      chat_id: context.chatId,
      message_id: query.message.message_id,
    };

    if (
      (await this._telegramBotService.getInput(context.chatId))?.command ===
      this.name
    ) {
      await this._telegramBotService.clearInput(context.chatId);
    }

    if (action === 'page') {
      await this.show(message, await this.list(context, +id || 0));
      return;
    }

    const channels = await this.channels(context);
    const channel = channels.find((p) => p.id === id);
    if (!channel) {
      await this.show(message, await this.list(context, 0));
      return 'Akun ini sudah tidak tersedia.';
    }

    const org = context.organization.id;
    const title = this.title(channel);

    switch (action) {
      case 'open':
        await this.show(message, await this.menu(context, id));
        return;

      case 'rename':
        await this.prompt(
          context,
          message,
          { action: 'rename', id },
          `Ketik nama baru untuk ${title}, contohnya "Instagram Toko".`,
          `${this.name}:open:${id}`,
          channel.customName
            ? [
                {
                  text: 'Pakai nama asli',
                  callback_data: `${this.name}:resetname:${id}`,
                },
              ]
            : []
        );
        return;

      case 'resetname':
        await this._integrationService.updateCustomName(org, id, '');
        await this.show(message, await this.menu(context, id));
        return 'Nama aslinya dipakai lagi.';

      case 'customer':
        await this.show(
          message,
          await this.customerScreen(context, channel, +value || 0)
        );
        return;

      case 'setcustomer': {
        const customer = (await this.customers(context))[+value];
        if (!customer) {
          await this.show(
            message,
            await this.customerScreen(context, channel, 0)
          );
          return 'Pelanggan ini sudah tidak tersedia.';
        }

        await this._integrationService.updateOnCustomerName(
          org,
          id,
          customer.name
        );
        await this.show(message, await this.menu(context, id));
        return 'Pelanggan berhasil disimpan.';
      }

      case 'newcustomer':
        await this.prompt(
          context,
          message,
          { action: 'customer', id },
          `Ketik nama pelanggan baru untuk ${title}, contohnya "Toko Bang Jago".`,
          `${this.name}:customer:${id}:0`
        );
        return;

      case 'nocustomer':
        await this._integrationService.updateOnCustomerName(org, id, '');
        await this.show(message, await this.menu(context, id));
        return 'Akun ini sekarang tidak punya pelanggan.';

      case 'times':
        await this.show(message, await this.timesScreen(context, id));
        return;

      case 'addtime':
        await this.prompt(
          context,
          message,
          { action: 'time', id },
          `Ketik jam posting yang mau ditambahkan dengan format HH:mm, contohnya 09:30. Zona waktu kamu: ${context.timezone}.`,
          `${this.name}:times:${id}`
        );
        return;

      case 'rmtime': {
        const times = this.times(channel);
        if (!times.some((p) => p.time === +value)) {
          await this.show(message, await this.timesScreen(context, id));
          return 'Jam ini sudah dihapus sebelumnya.';
        }

        await this._integrationService.setTimes(org, id, {
          time: times.filter((p) => p.time !== +value),
        });
        await this.show(message, await this.timesScreen(context, id));
        return `Jam ${this.formatTime(
          +value,
          context.timezone
        )} berhasil dihapus.`;
      }

      case 'prefs':
        await this.show(message, await this.preferencesScreen(context, id));
        return;

      case 'pref': {
        const settings = this.settings(channel);
        const setting = settings[+value];
        if (setting?.type !== 'checkbox') {
          await this.show(message, await this.preferencesScreen(context, id));
          return 'Pengaturan ini sudah tidak tersedia.';
        }

        setting.value = !setting.value;
        await this._integrationService.updateProviderSettings(
          org,
          id,
          JSON.stringify(settings)
        );
        await this.show(message, await this.preferencesScreen(context, id));
        return `${setting.title} sekarang ${
          setting.value ? 'aktif' : 'nonaktif'
        }.`;
      }

      case 'disable':
        await this.show(message, {
          text: `Nonaktifkan ${title}? Selama nonaktif, postingannya tidak akan diterbitkan. Kamu bisa mengaktifkannya lagi kapan saja.`,
          reply_markup: {
            inline_keyboard: [
              [
                {
                  text: 'Ya, nonaktifkan',
                  callback_data: `${this.name}:dodisable:${id}`,
                },
                {
                  text: '🔙 Kembali',
                  callback_data: `${this.name}:open:${id}`,
                },
              ],
            ],
          },
        });
        return;

      case 'dodisable':
        await this._integrationService.disableChannel(org, id);
        await this.show(message, await this.menu(context, id));
        return 'Akun berhasil dinonaktifkan.';

      case 'enable':
        try {
          await this._integrationService.enableChannel(
            org,
            (
              context.organization as Organization & {
                subscription?: { totalChannels: number };
              }
            ).subscription?.totalChannels || pricing.FREE.channel,
            id
          );
        } catch (err) {
          throw new HttpException(
            `Jumlah akun di paket kamu sudah penuh. Upgrade dulu di ${process.env.FRONTEND_URL}/billing supaya bisa mengaktifkan ${title}.`,
            400
          );
        }
        await this.show(message, await this.menu(context, id));
        return 'Akun berhasil diaktifkan.';

      case 'delete':
        await this.show(message, {
          text: `Hapus ${title}? Semua postingannya ikut dihapus dari Postiz, tapi yang sudah terbit tetap ada di ${providerName(
            this._integrationManager,
            channel.providerIdentifier
          )}.`,
          reply_markup: {
            inline_keyboard: [
              [
                {
                  text: '🗑 Ya, hapus',
                  callback_data: `${this.name}:dodelete:${id}`,
                },
                {
                  text: '🔙 Kembali',
                  callback_data: `${this.name}:open:${id}`,
                },
              ],
            ],
          },
        });
        return;

      case 'dodelete': {
        const posts = await this._integrationService.getPostsForChannel(
          org,
          id
        );
        for (const post of posts) {
          this._postsService.deletePost(org, post.group).catch(() => {});
        }

        await this._integrationService.deleteChannel(org, id);
        await this.show(
          message,
          await this.list(
            context,
            Math.floor(channels.findIndex((p) => p.id === id) / 8)
          )
        );
        return 'Akun berhasil dihapus.';
      }

      case 'reconnect': {
        const refresh =
          channel.refreshNeeded &&
          (await this._integrationService
            .createRefreshUrl(org, id)
            .catch((err) => {
              if (err instanceof HttpException && err.getStatus() < 500) {
                return undefined;
              }
              throw err;
            }));

        await telegramBotClient.sendMessage(
          context.chatId,
          refresh
            ? `Buka link ini untuk menghubungkan ulang ${title}, lalu masuk dengan akun yang sama. Link berlaku satu jam:\n${refresh.url}`
            : channel.refreshNeeded
            ? `${title} harus dihubungkan ulang lewat dashboard Postiz: ${process.env.FRONTEND_URL}/launches`
            : `Selesaikan dulu pengaturan ${title} di dashboard Postiz. Di sana kamu akan diminta memilih halaman yang dipakai: ${process.env.FRONTEND_URL}/launches`,
          { disable_web_page_preview: true }
        );
        return;
      }
    }
  }

  async input(
    context: TelegramBotContext,
    message: TelegramBot.Message,
    state: Record<string, any>
  ) {
    const channel = (await this.channels(context)).find(
      (p) => p.id === state.id
    );
    if (!channel) {
      await this._telegramBotService.clearInput(context.chatId);
      throw new HttpException('Akun ini sudah tidak tersedia.', 400);
    }

    const org = context.organization.id;
    const text = (message.text || '').trim();

    if (state.action === 'rename') {
      if (!text) {
        await this.reply(
          context,
          'Ketik nama barunya sebagai pesan teks, contohnya "Instagram Toko". Ketik /cancel untuk batal.'
        );
        return;
      }

      await this._integrationService.updateCustomName(org, channel.id, text);
      await this.done(
        context,
        state,
        await this.menu(context, channel.id, 'Nama akun berhasil diubah.')
      );
      return;
    }

    if (state.action === 'customer') {
      if (!text) {
        await this.reply(
          context,
          'Ketik nama pelanggannya sebagai pesan teks, contohnya "Toko Bang Jago". Ketik /cancel untuk batal.'
        );
        return;
      }

      await this._integrationService.updateOnCustomerName(
        org,
        channel.id,
        text
      );
      await this.done(
        context,
        state,
        await this.menu(context, channel.id, 'Pelanggan berhasil disimpan.')
      );
      return;
    }

    if (state.action === 'time') {
      const [, hour, minute] = text.match(/^(\d{1,2}):(\d{2})$/) || [];
      if (!hour || +hour > 23 || +minute > 59) {
        await this.reply(
          context,
          'Ketik jam dengan format HH:mm, contohnya 09:30. Ketik /cancel untuk batal.'
        );
        return;
      }

      const time =
        +hour * 60 + +minute - dayjs().tz(context.timezone).utcOffset();
      const times = this.times(channel);
      if (times.some((p) => (((p.time - time) % 1440) + 1440) % 1440 === 0)) {
        await this.reply(
          context,
          `Jam ${this.formatTime(
            time,
            context.timezone
          )} sudah ada di daftar. Ketik jam lain ya, contohnya 14:30. Ketik /cancel untuk batal.`
        );
        return;
      }

      await this._integrationService.setTimes(org, channel.id, {
        time: [...times, { time }],
      });
      await this.done(
        context,
        state,
        await this.timesScreen(
          context,
          channel.id,
          `Jam ${this.formatTime(time, context.timezone)} berhasil ditambahkan.`
        )
      );
    }
  }

  private async channels(context: TelegramBotContext) {
    return orderBy(
      await this._integrationService.getIntegrationsList(
        context.organization.id
      ),
      ['type', 'disabled', 'providerIdentifier', 'id'],
      ['desc', 'asc', 'asc', 'asc']
    );
  }

  private async customers(context: TelegramBotContext) {
    return orderBy(
      await this._integrationService.customers(context.organization.id),
      ['createdAt', 'id'],
      ['asc', 'asc']
    );
  }

  private title(channel: Channel) {
    return `${channel.customName || channel.name} (${providerName(
      this._integrationManager,
      channel.providerIdentifier
    )})`;
  }

  private status(channel: Channel) {
    return [
      ...(channel.disabled ? ['nonaktif'] : []),
      ...(channel.refreshNeeded ? ['perlu dihubungkan ulang'] : []),
      ...(this._integrationService.needsPageSelection(
        channel,
        this._integrationManager.getSocialIntegration(
          channel.providerIdentifier
        )
      )
        ? ['pengaturan belum selesai']
        : []),
    ];
  }

  private times(channel: Channel): { time: number }[] {
    const times = JSON.parse(channel.postingTimes || '[]');
    return Array.isArray(times)
      ? times.filter((p) => typeof p?.time === 'number')
      : [];
  }

  private formatTime(time: number, tz: string) {
    return dayjs
      .utc()
      .startOf('day')
      .add(time, 'minute')
      .tz(tz)
      .format('HH:mm');
  }

  private settings(channel: Channel): Setting[] {
    const settings = JSON.parse(channel.additionalSettings || '[]');
    return Array.isArray(settings) ? settings : [];
  }

  private settingValue(setting: Setting) {
    return setting.type === 'checkbox'
      ? setting.value
        ? 'aktif'
        : 'nonaktif'
      : String(setting.value ?? '') || 'kosong';
  }

  private pages(count: number, page: number) {
    const pages = Math.max(1, Math.ceil(count / 8));
    return { pages, current: Math.min(Math.max(page, 0), pages - 1) };
  }

  private navigation(current: number, pages: number, data: string) {
    return [
      ...(current > 0
        ? [{ text: 'Sebelumnya', callback_data: `${data}:${current - 1}` }]
        : []),
      ...(current < pages - 1
        ? [{ text: 'Berikutnya', callback_data: `${data}:${current + 1}` }]
        : []),
    ];
  }

  private async show(message: Message, { text, reply_markup }: Screen) {
    await telegramBotClient
      .editMessageText(text, { ...message, reply_markup })
      .catch(() => {});
  }

  private async reply(context: TelegramBotContext, text: string) {
    await telegramBotClient.sendMessage(context.chatId, text);
  }

  private async prompt(
    context: TelegramBotContext,
    message: Message,
    state: { action: string; id: string },
    text: string,
    back: string,
    buttons: TelegramBot.InlineKeyboardButton[] = []
  ) {
    await this._telegramBotService.setInput(context.chatId, this.name, {
      ...state,
      message: message.message_id,
    });
    await this.show(message, {
      text: `${text} Ketik /cancel untuk batal.`,
      reply_markup: {
        inline_keyboard: [
          [...buttons, { text: '🔙 Kembali', callback_data: back }],
        ],
      },
    });
  }

  private async done(
    context: TelegramBotContext,
    state: Record<string, any>,
    { text, reply_markup }: Screen
  ) {
    await this._telegramBotService.clearInput(context.chatId);
    await telegramBotClient
      .editMessageReplyMarkup(
        { inline_keyboard: [] },
        { chat_id: context.chatId, message_id: state.message }
      )
      .catch(() => {});
    await telegramBotClient.sendMessage(context.chatId, text, { reply_markup });
  }

  private async list(context: TelegramBotContext, page: number) {
    const channels = await this.channels(context);
    if (!channels.length) {
      return {
        text: 'Kamu belum punya akun sosial media. Tambah dulu dengan /connect ya.',
        reply_markup: { inline_keyboard: [] },
      };
    }

    const { pages, current } = this.pages(channels.length, page);
    const items = channels.slice(current * 8, current * 8 + 8);

    return {
      text: [
        `Akun sosial media kamu${
          pages > 1 ? `, halaman ${current + 1} dari ${pages}` : ''
        }:`,
        '',
        ...items.map(
          (p, index) =>
            `${current * 8 + index + 1}. ${[
              this.title(p),
              ...this.status(p),
            ].join(', ')}`
        ),
        '',
        'Ketuk salah satu akun untuk mengaturnya, atau tambah akun baru dengan /connect.',
      ].join('\n'),
      reply_markup: {
        inline_keyboard: [
          ...chunk(
            items.map((p, index) => ({
              text: `${current * 8 + index + 1}. ${p.customName || p.name}`,
              callback_data: `${this.name}:open:${p.id}`,
            })),
            2
          ),
          this.navigation(current, pages, `${this.name}:page`),
        ].filter((p) => p.length),
      },
    };
  }

  private async menu(
    context: TelegramBotContext,
    id: string,
    notice?: string
  ): Promise<Screen> {
    const channels = await this.channels(context);
    const index = channels.findIndex((p) => p.id === id);
    const channel = channels[index];
    if (!channel) {
      return this.list(context, 0);
    }

    const provider = this._integrationManager.getSocialIntegration(
      channel.providerIdentifier
    );
    const status = this.status(channel);
    const settings = this.settings(channel);
    const times = sortBy(
      this.times(channel).map((p) => this.formatTime(p.time, context.timezone))
    );
    const shownTimes = times.slice(0, 24);
    const shownSettings = settings.slice(0, 12);

    return {
      text: [
        ...(notice ? [cut(notice, 200), ''] : []),
        cut(this.title(channel), 300),
        `Status: ${status.join(', ') || 'aktif'}`,
        ...(channel.customName ? [`Nama asli: ${cut(channel.name, 300)}`] : []),
        ...(channel.profile ? [`Profil: ${cut(channel.profile, 300)}`] : []),
        `Pelanggan: ${cut(channel.customer?.name || 'tidak ada', 150)}`,
        `Jam posting (${context.timezone}): ${
          shownTimes.join(', ') || 'belum ada'
        }${
          times.length > shownTimes.length
            ? `, +${times.length - shownTimes.length} lagi`
            : ''
        }`,
        ...(settings.length
          ? [
              `Pengaturan: ${shownSettings
                .map(
                  (p) => `${cut(p.title, 80)} ${cut(this.settingValue(p), 80)}`
                )
                .join(', ')}${
                settings.length > shownSettings.length
                  ? `, +${
                      settings.length - shownSettings.length
                    } pengaturan lagi`
                  : ''
              }`,
            ]
          : []),
        `ID Akun: ${channel.id}`,
      ].join('\n'),
      reply_markup: {
        inline_keyboard: [
          ...chunk(
            [
              {
                text: '✏️ Ganti nama',
                callback_data: `${this.name}:rename:${id}`,
              },
              {
                text: '👥 Pelanggan',
                callback_data: `${this.name}:customer:${id}:0`,
              },
              {
                text: '⏰ Jam posting',
                callback_data: `${this.name}:times:${id}`,
              },
              ...(settings.length
                ? [
                    {
                      text: '⚙️ Pengaturan',
                      callback_data: `${this.name}:prefs:${id}`,
                    },
                  ]
                : []),
              channel.disabled
                ? {
                    text: '✅ Aktifkan',
                    callback_data: `${this.name}:enable:${id}`,
                  }
                : {
                    text: '❌ Nonaktifkan',
                    callback_data: `${this.name}:disable:${id}`,
                  },
              {
                text: '🗑 Hapus',
                callback_data: `${this.name}:delete:${id}`,
              },
              ...(provider?.analyticsDays?.().length
                ? [{ text: '📊 Analitik', callback_data: `analytics:ch:${id}` }]
                : []),
              ...(this._integrationManager
                .getAllPlugs()
                .some((p) => p.identifier === channel.providerIdentifier)
                ? [{ text: 'Plugs', callback_data: `plugs:ch:${id}` }]
                : []),
              ...(provider?.customFields
                ? [
                    {
                      text: channel.refreshNeeded
                        ? '🔗 Hubungkan ulang'
                        : '🔑 Perbarui data akses',
                      callback_data: `connect:add:${channel.providerIdentifier}`,
                    },
                  ]
                : channel.refreshNeeded ||
                  status.includes('pengaturan belum selesai')
                ? [
                    {
                      text: channel.refreshNeeded
                        ? '🔗 Hubungkan ulang'
                        : '✅ Selesaikan pengaturan',
                      callback_data: `${this.name}:reconnect:${id}`,
                    },
                  ]
                : []),
            ],
            3
          ),
          [
            {
              text: '🔙 Kembali ke daftar akun',
              callback_data: `${this.name}:page:${Math.floor(index / 8)}`,
            },
          ],
        ],
      },
    };
  }

  private async customerScreen(
    context: TelegramBotContext,
    channel: Channel,
    page: number
  ): Promise<Screen> {
    const customers = await this.customers(context);
    const { pages, current } = this.pages(customers.length, page);

    return {
      text: [
        `Pelanggan untuk ${this.title(channel)}: ${
          channel.customer?.name || 'belum ada'
        }.`,
        '',
        customers.length
          ? 'Ketuk salah satu pelanggan untuk memilihnya, atau tambah yang baru.'
          : 'Kamu belum punya pelanggan. Tambah yang pertama yuk.',
      ].join('\n'),
      reply_markup: {
        inline_keyboard: [
          ...chunk(
            customers.slice(current * 8, current * 8 + 8).map((p, index) => ({
              text: `${p.id === channel.customer?.id ? '[x] ' : ''}${p.name}`,
              callback_data: `${this.name}:setcustomer:${channel.id}:${
                current * 8 + index
              }`,
            })),
            2
          ),
          this.navigation(
            current,
            pages,
            `${this.name}:customer:${channel.id}`
          ),
          [
            {
              text: '➕ Pelanggan baru',
              callback_data: `${this.name}:newcustomer:${channel.id}`,
            },
            ...(channel.customer
              ? [
                  {
                    text: '❌ Lepas pelanggan',
                    callback_data: `${this.name}:nocustomer:${channel.id}`,
                  },
                ]
              : []),
            {
              text: '🔙 Kembali',
              callback_data: `${this.name}:open:${channel.id}`,
            },
          ],
        ].filter((p) => p.length),
      },
    };
  }

  private async timesScreen(
    context: TelegramBotContext,
    id: string,
    notice?: string
  ): Promise<Screen> {
    const channel = (await this.channels(context)).find((p) => p.id === id);
    if (!channel) {
      return this.list(context, 0);
    }

    const times = sortBy(
      this.times(channel).map((p) => ({
        time: p.time,
        label: this.formatTime(p.time, context.timezone),
      })),
      'label'
    );

    return {
      text: [
        ...(notice ? [notice, ''] : []),
        `Jam posting ${this.title(channel)} (${context.timezone}):`,
        times.map((p) => p.label).join(', ') || 'belum ada',
        '',
        'Postingan yang dikirim ke slot kosong berikutnya akan memakai jam-jam ini.',
      ].join('\n'),
      reply_markup: {
        inline_keyboard: [
          ...chunk(
            times.slice(0, 90).map((p) => ({
              text: `Hapus ${p.label}`,
              callback_data: `${this.name}:rmtime:${id}:${p.time}`,
            })),
            3
          ),
          [
            {
              text: '➕ Tambah jam',
              callback_data: `${this.name}:addtime:${id}`,
            },
            { text: '🔙 Kembali', callback_data: `${this.name}:open:${id}` },
          ],
        ],
      },
    };
  }

  private async preferencesScreen(
    context: TelegramBotContext,
    id: string
  ): Promise<Screen> {
    const channel = (await this.channels(context)).find((p) => p.id === id);
    if (!channel) {
      return this.list(context, 0);
    }

    const settings = this.settings(channel);
    const shownSettings = settings.slice(0, 8);

    return {
      text: [
        `Pengaturan ${cut(this.title(channel), 300)}:`,
        '',
        ...shownSettings.flatMap((p) => [
          `${cut(p.title, 120)}: ${cut(this.settingValue(p), 120)}`,
          ...(p.description ? [cut(p.description, 160)] : []),
          '',
        ]),
        ...(settings.length > shownSettings.length
          ? [
              `Masih ada ${
                settings.length - shownSettings.length
              } pengaturan lain. Semua tombolnya tetap ada di bawah.`,
            ]
          : []),
      ]
        .join('\n')
        .trim(),
      reply_markup: {
        inline_keyboard: [
          ...settings
            .map((p, index) =>
              p.type === 'checkbox'
                ? [
                    {
                      text: `${p.value ? 'Nonaktifkan' : 'Aktifkan'} ${cut(
                        p.title,
                        35
                      )}`,
                      callback_data: `${this.name}:pref:${id}:${index}`,
                    },
                  ]
                : []
            )
            .filter((p) => p.length),
          [{ text: '🔙 Kembali', callback_data: `${this.name}:open:${id}` }],
        ],
      },
    };
  }
}
