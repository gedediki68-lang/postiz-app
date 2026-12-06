import { HttpException, Injectable } from '@nestjs/common';
import TelegramBot from 'node-telegram-bot-api';
import { sortBy } from 'lodash';
import { validate } from 'class-validator';
import { plainToInstance } from 'class-transformer';
import { telegramBotClient } from '@gitroom/nestjs-libraries/telegram-bot/telegram.bot.client';
import {
  TelegramBotCommandInterface,
  TelegramBotContext,
} from '@gitroom/nestjs-libraries/telegram-bot/telegram.bot.command.interface';
import {
  cut,
  providerName,
} from '@gitroom/nestjs-libraries/telegram-bot/telegram.bot.helpers';
import { TelegramBotService } from '@gitroom/nestjs-libraries/database/prisma/telegram-bot/telegram-bot.service';
import { WebhooksService } from '@gitroom/nestjs-libraries/database/prisma/webhooks/webhooks.service';
import { IntegrationService } from '@gitroom/nestjs-libraries/database/prisma/integrations/integration.service';
import { IntegrationManager } from '@gitroom/nestjs-libraries/integrations/integration.manager';
import { SubscriptionService } from '@gitroom/nestjs-libraries/database/prisma/subscriptions/subscription.service';
import { pricing } from '@gitroom/nestjs-libraries/database/prisma/subscriptions/pricing';
import {
  OnlyURL,
  WebhooksDto,
} from '@gitroom/nestjs-libraries/dtos/webhooks/webhooks.dto';
import { getSsrfSafeDispatcher } from '@gitroom/nestjs-libraries/dtos/webhooks/ssrf.safe.dispatcher';

const pageSize = 8;

const testPosts = [
  {
    id: 'cm6tcts4f0005qcwit25cis26',
    content: 'Ini contoh postingan pertama ke instagram',
    publishDate: '2025-02-06T13:09:00.000Z',
    releaseURL: 'https://facebook.com/release/release',
    state: 'PUBLISHED',
    integration: {
      id: 'cm6s4uyou0001i2r47pxix6z1',
      name: 'test',
      providerIdentifier: 'instagram',
      picture: 'https://uploads.gitroom.com/F6LSCD8wrrQ.jpeg',
      type: 'social',
    },
  },
  {
    id: 'cm6tcts4f0005qcwit25cis26',
    content: 'Ini contoh postingan kedua ke facebook',
    publishDate: '2025-02-06T13:09:00.000Z',
    releaseURL: 'https://facebook.com/release2/release2',
    state: 'PUBLISHED',
    integration: {
      id: 'cm6s4uyou0001i2r47pxix6z1',
      name: 'test2',
      providerIdentifier: 'facebook',
      picture: 'https://uploads.gitroom.com/F6LSCD8wrrQ.jpeg',
      type: 'social',
    },
  },
];

type View = { text: string; reply_markup?: TelegramBot.InlineKeyboardMarkup };

type Message = { chat_id: string; message_id: number };

type WebhookForm = {
  step: 'name' | 'url' | 'form';
  name?: string;
  url?: string;
  integrations?: string[];
  picker?: number;
  message?: number;
};

@Injectable()
export class WebhooksCommand implements TelegramBotCommandInterface {
  constructor(
    private _telegramBotService: TelegramBotService,
    private _webhooksService: WebhooksService,
    private _integrationService: IntegrationService,
    private _integrationManager: IntegrationManager,
    private _subscriptionService: SubscriptionService
  ) {}
  name = 'webhooks';
  description = 'Atur webhook ke URL kamu';

  async run(context: TelegramBotContext) {
    await this.check(context);
    const view = await this.list(context, 0);
    await telegramBotClient.sendMessage(context.chatId, view.text, {
      reply_markup: view.reply_markup,
      disable_web_page_preview: true,
    });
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

    if (action === 'f') {
      return this.form(context, message, id, value);
    }

    if (action === 'add') {
      await this.check(context, true);
      await this._telegramBotService.setInput(context.chatId, this.name, {
        step: 'name',
      });
      await telegramBotClient.sendMessage(
        context.chatId,
        'Kirim nama untuk webhook ini, contoh: Zapier saya. Ketik /cancel untuk batal.'
      );
      return;
    }

    if (action === 'list') {
      await this.edit(message, await this.list(context, +id || 0));
      return;
    }

    const webhook = (
      await this._webhooksService.getWebhooks(context.organization.id)
    ).find((p) => p.id === id);
    if (!webhook) {
      await this.edit(message, await this.list(context, 0));
      return 'Webhook tidak ditemukan, mungkin sudah dihapus — ini daftarnya lagi.';
    }

    if (action === 'test') {
      await this.edit(message, {
        text: `Mengirim tes ke ${cut(webhook.url, 200)}...`,
      });
      await this.edit(
        message,
        await this.details(context, webhook, await this.test(webhook.url))
      );
      return;
    }

    if (action === 'delete') {
      await this.edit(
        message,
        await this.details(
          context,
          webhook,
          'Hapus webhook ini? URL kamu tidak akan dikirimi kabar lagi.',
          true
        )
      );
      return;
    }

    if (action === 'confirm') {
      await this._webhooksService.deleteWebhook(
        context.organization.id,
        webhook.id
      );
      await this.edit(message, await this.list(context, 0));
      return 'Webhook berhasil dihapus.';
    }

    await this.edit(message, await this.details(context, webhook));
  }

  async input(
    context: TelegramBotContext,
    message: TelegramBot.Message,
    state: WebhookForm
  ) {
    const text = (message.text || '').trim();
    if (state.step === 'form') {
      await telegramBotClient.sendMessage(
        context.chatId,
        'Selesaikan webhook-nya dengan tombol di atas ya, atau ketik /cancel untuk batal.'
      );
      return;
    }

    if (!text) {
      await telegramBotClient.sendMessage(
        context.chatId,
        'Kirim sebagai pesan teks ya, atau ketik /cancel untuk batal.'
      );
      return;
    }

    if (state.step === 'name') {
      await this._telegramBotService.setInput(context.chatId, this.name, {
        step: 'url',
        name: text,
      });
      await telegramBotClient.sendMessage(
        context.chatId,
        'Sekarang kirim URL yang akan menerima kabar webhook. Harus URL https publik, contoh: https://contoh.com/webhook. Ketik /cancel untuk batal.'
      );
      return;
    }

    const error = await this.invalid(
      plainToInstance(WebhooksDto, {
        name: state.name,
        url: text,
        integrations: [],
      })
    );
    if (error) {
      await telegramBotClient.sendMessage(
        context.chatId,
        `${error}. Kirim URL lain, contoh: https://contoh.com/webhook — atau ketik /cancel untuk batal.`
      );
      return;
    }

    const form: WebhookForm = {
      ...state,
      step: 'form',
      url: text,
      integrations: [],
    };
    const view = await this.formView(context, form);
    const sent = await telegramBotClient.sendMessage(
      context.chatId,
      view.text,
      {
        reply_markup: view.reply_markup,
        disable_web_page_preview: true,
      }
    );
    await this._telegramBotService.setInput(context.chatId, this.name, {
      ...form,
      message: sent.message_id,
    });
  }

  private async form(
    context: TelegramBotContext,
    message: Message,
    action: string,
    value?: string
  ) {
    const pending = await this._telegramBotService.getInput(context.chatId);
    if (
      pending?.command !== this.name ||
      pending.state.message !== message.message_id
    ) {
      return 'Webhook ini sudah tidak tersedia. Ketik /webhooks untuk mulai lagi.';
    }

    const form = pending.state as WebhookForm;
    if (action === 'cancel') {
      await this._telegramBotService.clearInput(context.chatId);
      await this.edit(message, { text: 'Webhook tidak jadi ditambahkan.' });
      return;
    }

    if (action === 'save') {
      return this.save(context, message, form);
    }

    const integrations = await this.integrations(context);
    if (action === 'test') {
      await this.edit(message, {
        text: `Mengirim tes ke ${cut(form.url, 200)}...`,
      });
      await this.edit(
        message,
        await this.formView(
          context,
          form,
          integrations,
          await this.test(form.url)
        )
      );
      return;
    }

    if (action === 'channels' || action === 'page') {
      form.picker = +value || 0;
    } else if (
      action === 'channel' &&
      integrations.some((p) => p.id === value)
    ) {
      form.integrations = form.integrations.includes(value)
        ? form.integrations.filter((p) => p !== value)
        : [...form.integrations, value];
    } else if (action === 'all') {
      form.integrations = [];
      delete form.picker;
    } else if (action === 'done') {
      delete form.picker;
    }

    await this._telegramBotService.setInput(context.chatId, this.name, form);
    await this.edit(
      message,
      form.picker === undefined
        ? await this.formView(context, form, integrations)
        : this.picker(form, integrations)
    );
  }

  private async save(
    context: TelegramBotContext,
    message: Message,
    form: WebhookForm
  ) {
    await this.check(context, true);
    const integrations = (await this.integrations(context)).filter((p) =>
      form.integrations.includes(p.id)
    );
    if (form.integrations.length && !integrations.length) {
      return 'Akun yang kamu pilih sudah tidak tersedia. Pilih lagi ya.';
    }

    const body = plainToInstance(WebhooksDto, {
      name: form.name,
      url: form.url,
      integrations: integrations.map((p) => ({ id: p.id })),
    });
    const error = await this.invalid(body);
    if (error) {
      return error;
    }

    const { id } = await this._webhooksService.createWebhook(
      context.organization.id,
      body
    );
    await this._telegramBotService.clearInput(context.chatId);
    await this.edit(message, {
      text: `Webhook ${cut(
        form.name,
        100
      )} berhasil ditambahkan. Sekarang Postiz akan mengirim kabar ke URL kamu setiap ada postingan terbit.`,
      reply_markup: {
        inline_keyboard: [
          [
            { text: '🧪 Kirim tes', callback_data: `${this.name}:test:${id}` },
            { text: 'Webhook kamu', callback_data: `${this.name}:list:0` },
          ],
        ],
      },
    });
    return 'Webhook berhasil ditambahkan.';
  }

  private async check(context: TelegramBotContext, create = false) {
    if (!process.env.STRIPE_PUBLISHABLE_KEY) {
      return;
    }

    const subscription =
      await this._subscriptionService.getSubscriptionByOrganizationId(
        context.organization.id
      );
    const plan = pricing[subscription?.subscriptionTier || 'FREE'];
    if (!plan?.webhooks) {
      throw new HttpException(
        'Webhook tidak tersedia di paket kamu. Upgrade paketnya di Postiz untuk memakainya.',
        400
      );
    }

    if (
      create &&
      (await this._webhooksService.getTotal(context.organization.id)) >=
        plan.webhooks
    ) {
      throw new HttpException(
        `Paket kamu maksimal ${plan.webhooks} webhook. Hapus salah satu atau upgrade paket di Postiz untuk menambah lagi.`,
        400
      );
    }
  }

  private async invalid(value: object) {
    const [error] = await validate(value);
    return error
      ? error.constraints?.IsSafeWebhookUrl ||
          Object.values(error.constraints || {})[0] ||
          'Webhook tidak valid, periksa lagi isinya.'
      : '';
  }

  private async test(url: string) {
    const error = await this.invalid(plainToInstance(OnlyURL, { url }));
    if (error) {
      return error;
    }

    try {
      const response = await fetch(url, {
        method: 'POST',
        body: JSON.stringify(testPosts),
        headers: { 'Content-Type': 'application/json' },
        signal: AbortSignal.timeout(15000),
        // @ts-ignore — undici option, not in lib.dom fetch types
        dispatcher: getSsrfSafeDispatcher(),
      });
      return `Tes terkirim. URL kamu menjawab dengan status ${response.status} — kalau statusnya 200-an, berarti sudah beres.`;
    } catch (err) {
      return 'Tesnya tidak terkirim. Periksa URL-nya bisa diakses dari internet, lalu coba lagi.';
    }
  }

  private async integrations(context: TelegramBotContext) {
    return sortBy(
      (
        await this._integrationService.getIntegrationsList(
          context.organization.id
        )
      ).filter((p) => !p.inBetweenSteps),
      (p) => (p.customName || p.name).toLowerCase()
    );
  }

  private label(integration: {
    name: string;
    customName?: string | null;
    providerIdentifier: string;
  }) {
    return `${integration.customName || integration.name} (${providerName(
      this._integrationManager,
      integration.providerIdentifier
    )})`;
  }

  private names(list: Awaited<ReturnType<WebhooksCommand['integrations']>>) {
    return `${list
      .slice(0, 10)
      .map((p) => this.label(p))
      .join(', ')}${
      list.length > 10 ? ` dan ${list.length - 10} lainnya` : ''
    }`;
  }

  private async list(context: TelegramBotContext, page: number): Promise<View> {
    const webhooks = sortBy(
      await this._webhooksService.getWebhooks(context.organization.id),
      'createdAt'
    );
    const pages = Math.max(Math.ceil(webhooks.length / pageSize), 1);
    const current = Math.min(Math.max(page, 0), pages - 1);
    const items = webhooks.slice(current * pageSize, (current + 1) * pageSize);

    return {
      text: [
        'Webhook itu kabar otomatis: setiap kali ada postingan terbit, Postiz mengirim datanya ke URL kamu, supaya aplikasi lain langsung tahu.',
        '',
        ...(webhooks.length
          ? [
              `Webhook kamu${
                pages > 1 ? ` (halaman ${current + 1} dari ${pages})` : ''
              }:`,
              ...items.map(
                (p, index) =>
                  `${current * pageSize + index + 1}. ${cut(
                    p.name,
                    60
                  )} - ${cut(p.url, 120)} (${
                    p.integrations.length
                      ? `${p.integrations.length} akun`
                      : 'semua akun'
                  })`
              ),
            ]
          : [
              'Kamu belum punya webhook. Ketuk tombol di bawah untuk menambah yang pertama.',
            ]),
      ].join('\n'),
      reply_markup: {
        inline_keyboard: [
          ...items.map((p, index) => [
            {
              text: `${current * pageSize + index + 1}. ${cut(p.name, 40)}`,
              callback_data: `${this.name}:open:${p.id}`,
            },
          ]),
          [
            ...(current > 0
              ? [
                  {
                    text: '« Sebelumnya',
                    callback_data: `${this.name}:list:${current - 1}`,
                  },
                ]
              : []),
            ...(current < pages - 1
              ? [
                  {
                    text: 'Berikutnya »',
                    callback_data: `${this.name}:list:${current + 1}`,
                  },
                ]
              : []),
          ],
          [{ text: '➕ Tambah webhook', callback_data: `${this.name}:add` }],
        ].filter((row) => row.length),
      },
    };
  }

  private async details(
    context: TelegramBotContext,
    webhook: Awaited<ReturnType<WebhooksService['getWebhooks']>>[number],
    note?: string,
    confirm = false
  ): Promise<View> {
    const ids = webhook.integrations.map((p) => p.integration.id);
    const channels = (
      await this._integrationService.getIntegrationsList(
        context.organization.id
      )
    ).filter((p) => ids.includes(p.id));

    return {
      text: [
        cut(webhook.name, 100),
        `URL: ${cut(webhook.url, 300)}`,
        `Akun: ${
          !ids.length
            ? 'semua akun'
            : channels.length
            ? this.names(channels)
            : 'tidak ada, akunnya sudah dihapus'
        }`,
        ...(note ? ['', note] : []),
      ].join('\n'),
      reply_markup: {
        inline_keyboard: confirm
          ? [
              [
                {
                  text: '🗑 Ya, hapus',
                  callback_data: `${this.name}:confirm:${webhook.id}`,
                },
                {
                  text: '🔙 Tidak jadi',
                  callback_data: `${this.name}:open:${webhook.id}`,
                },
              ],
            ]
          : [
              [
                {
                  text: '🧪 Kirim tes',
                  callback_data: `${this.name}:test:${webhook.id}`,
                },
                {
                  text: '🗑 Hapus',
                  callback_data: `${this.name}:delete:${webhook.id}`,
                },
              ],
              [{ text: '🔙 Kembali', callback_data: `${this.name}:list:0` }],
            ],
      },
    };
  }

  private async formView(
    context: TelegramBotContext,
    form: WebhookForm,
    list?: Awaited<ReturnType<WebhooksCommand['integrations']>>,
    note?: string
  ): Promise<View> {
    const selected = (list || (await this.integrations(context))).filter((p) =>
      form.integrations.includes(p.id)
    );

    return {
      text: [
        `Webhook baru: ${cut(form.name, 100)}`,
        `URL: ${cut(form.url, 300)}`,
        `Akun: ${selected.length ? this.names(selected) : 'semua akun'}`,
        ...(note ? ['', note] : []),
        '',
        'Ubah yang perlu lalu tekan Simpan. Ketik /cancel untuk batal.',
      ].join('\n'),
      reply_markup: {
        inline_keyboard: [
          [
            {
              text: `👥 Akun: ${selected.length || 'semua'}`,
              callback_data: `${this.name}:f:channels`,
            },
            { text: '🧪 Kirim tes', callback_data: `${this.name}:f:test` },
          ],
          [
            { text: '✅ Simpan', callback_data: `${this.name}:f:save` },
            { text: '❌ Batal', callback_data: `${this.name}:f:cancel` },
          ],
        ],
      },
    };
  }

  private picker(
    form: WebhookForm,
    list: Awaited<ReturnType<WebhooksCommand['integrations']>>
  ): View {
    const pages = Math.max(Math.ceil(list.length / pageSize), 1);
    const current = Math.min(Math.max(form.picker || 0, 0), pages - 1);

    return {
      text: list.length
        ? `Pilih akun yang memicu ${cut(form.name, 100)}${
            pages > 1 ? ` (halaman ${current + 1} dari ${pages})` : ''
          }. Kalau tidak memilih, semua akun memicunya.`
        : 'Kamu belum punya akun. Nanti webhook ini berlaku untuk akun yang kamu hubungkan.',
      reply_markup: {
        inline_keyboard: [
          ...list
            .slice(current * pageSize, (current + 1) * pageSize)
            .map((p) => [
              {
                text: `${
                  form.integrations.includes(p.id) ? '✅ ' : ''
                }${this.label(p)}`,
                callback_data: `${this.name}:f:channel:${p.id}`,
              },
            ]),
          [
            ...(current > 0
              ? [
                  {
                    text: '« Sebelumnya',
                    callback_data: `${this.name}:f:page:${current - 1}`,
                  },
                ]
              : []),
            ...(current < pages - 1
              ? [
                  {
                    text: 'Berikutnya »',
                    callback_data: `${this.name}:f:page:${current + 1}`,
                  },
                ]
              : []),
          ],
          [
            { text: 'Semua akun', callback_data: `${this.name}:f:all` },
            { text: '✅ Selesai', callback_data: `${this.name}:f:done` },
          ],
        ].filter((row) => row.length),
      },
    };
  }

  private edit(message: Message, view: View) {
    return telegramBotClient
      .editMessageText(view.text, {
        ...message,
        reply_markup: view.reply_markup,
        disable_web_page_preview: true,
      })
      .catch(() => {});
  }
}
