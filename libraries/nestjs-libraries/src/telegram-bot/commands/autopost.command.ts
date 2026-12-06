import { HttpException, Injectable } from '@nestjs/common';
import TelegramBot from 'node-telegram-bot-api';
import { sortBy } from 'lodash';
import { validate } from 'class-validator';
import { plainToInstance } from 'class-transformer';
import { AutoPost } from '@prisma/client';
import { telegramBotClient } from '@gitroom/nestjs-libraries/telegram-bot/telegram.bot.client';
import {
  TelegramBotCommandInterface,
  TelegramBotContext,
} from '@gitroom/nestjs-libraries/telegram-bot/telegram.bot.command.interface';
import {
  cut,
  formatDate,
  providerName,
} from '@gitroom/nestjs-libraries/telegram-bot/telegram.bot.helpers';
import { TelegramBotService } from '@gitroom/nestjs-libraries/database/prisma/telegram-bot/telegram-bot.service';
import { AutopostService } from '@gitroom/nestjs-libraries/database/prisma/autopost/autopost.service';
import { IntegrationService } from '@gitroom/nestjs-libraries/database/prisma/integrations/integration.service';
import { IntegrationManager } from '@gitroom/nestjs-libraries/integrations/integration.manager';
import { SubscriptionService } from '@gitroom/nestjs-libraries/database/prisma/subscriptions/subscription.service';
import { WebhooksService } from '@gitroom/nestjs-libraries/database/prisma/webhooks/webhooks.service';
import { pricing } from '@gitroom/nestjs-libraries/database/prisma/subscriptions/pricing';
import { AutopostDto } from '@gitroom/nestjs-libraries/dtos/autopost/autopost.dto';
import { OnlyURL } from '@gitroom/nestjs-libraries/dtos/webhooks/webhooks.dto';

const pageSize = 8;

type View = { text: string; reply_markup?: TelegramBot.InlineKeyboardMarkup };

type Message = { chat_id: string; message_id: number };

type AutopostForm = {
  step: 'url' | 'title' | 'content' | 'form';
  url?: string;
  lastUrl?: string;
  title?: string;
  content?: string;
  generateContent?: boolean;
  addPicture?: boolean;
  onSlot?: boolean;
  syncLast?: boolean;
  integrations?: string[];
  picker?: number;
  message?: number;
};

@Injectable()
export class AutopostCommand implements TelegramBotCommandInterface {
  constructor(
    private _telegramBotService: TelegramBotService,
    private _autopostService: AutopostService,
    private _integrationService: IntegrationService,
    private _integrationManager: IntegrationManager,
    private _subscriptionService: SubscriptionService,
    private _webhooksService: WebhooksService
  ) {}
  name = 'autopost';
  description = 'Posting otomatis dari feed RSS';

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
      await this.check(context);
      await this._telegramBotService.setInput(context.chatId, this.name, {
        step: 'url',
      });
      await telegramBotClient.sendMessage(
        context.chatId,
        'Kirim URL feed RSS-nya, contoh: https://contoh.com/feed. Ketik /cancel untuk batal.'
      );
      return;
    }

    if (action === 'list') {
      await this.edit(message, await this.list(context, +id || 0));
      return;
    }

    const autopost = (
      await this._autopostService.getAutoposts(context.organization.id)
    ).find((p) => p.id === id);
    if (!autopost) {
      await this.edit(message, await this.list(context, 0));
      return 'Autopost tidak ditemukan, mungkin sudah dihapus — ini daftarnya lagi.';
    }

    if (action === 'on' || action === 'off') {
      await this._autopostService.changeActive(
        context.organization.id,
        autopost.id,
        action === 'on'
      );
      await this.edit(
        message,
        await this.details(context, { ...autopost, active: action === 'on' })
      );
      return action === 'on' ? 'Autopost aktif kembali.' : 'Autopost dijeda.';
    }

    if (action === 'test') {
      await this.edit(message, {
        text: `Memuat ${cut(autopost.url, 200)}...`,
      });
      await this.edit(
        message,
        await this.details(
          context,
          autopost,
          await this.test(context, autopost.url)
        )
      );
      return;
    }

    if (action === 'delete') {
      await this.edit(
        message,
        await this.details(
          context,
          autopost,
          'Hapus autopost ini? Item baru dari feed-nya tidak akan diposting lagi.',
          true
        )
      );
      return;
    }

    if (action === 'confirm') {
      await this._autopostService.deleteAutopost(
        context.organization.id,
        autopost.id
      );
      await this.edit(message, await this.list(context, 0));
      return 'Autopost berhasil dihapus.';
    }

    await this.edit(message, await this.details(context, autopost));
  }

  async input(
    context: TelegramBotContext,
    message: TelegramBot.Message,
    state: AutopostForm
  ) {
    const text = (message.text || '').trim();
    if (state.step === 'form') {
      await telegramBotClient.sendMessage(
        context.chatId,
        'Selesaikan autopost-nya dengan tombol di atas ya, atau ketik /cancel untuk batal.'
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

    if (state.step === 'url') {
      const error = await this.invalid(plainToInstance(OnlyURL, { url: text }));
      if (error) {
        await telegramBotClient.sendMessage(
          context.chatId,
          `${error}. Kirim URL lain, contoh: https://contoh.com/feed — atau ketik /cancel untuk batal.`
        );
        return;
      }

      await telegramBotClient
        .sendChatAction(context.chatId, 'typing')
        .catch(() => {});
      const load = await this._autopostService.loadXML(text);
      if (!load.success) {
        await telegramBotClient.sendMessage(
          context.chatId,
          'Feed RSS ini tidak bisa dipakai. Periksa URL-nya lalu kirim lagi, atau ketik /cancel untuk batal.'
        );
        return;
      }

      await this._telegramBotService.setInput(context.chatId, this.name, {
        step: 'title',
        url: text,
        lastUrl: load.url || '',
      });
      await telegramBotClient.sendMessage(
        context.chatId,
        `Feed-nya berhasil${
          load.url ? `, item terakhirnya ${cut(load.url, 300)}` : ''
        }. Sekarang kirim judul untuk autopost ini, contoh: Blog saya. Ketik /cancel untuk batal.`,
        { disable_web_page_preview: true }
      );
      return;
    }

    if (state.step === 'content' && state.message) {
      await telegramBotClient
        .editMessageReplyMarkup(
          { inline_keyboard: [] },
          { chat_id: context.chatId, message_id: state.message }
        )
        .catch(() => {});
    }

    const form: AutopostForm =
      state.step === 'title'
        ? {
            ...state,
            step: 'form',
            title: text,
            content: '',
            generateContent: !!process.env.OPENAI_API_KEY,
            addPicture: false,
            onSlot: false,
            syncLast: false,
            integrations: [],
          }
        : { ...state, step: 'form', content: text };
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
      return 'Autopost ini sudah tidak tersedia. Ketik /autopost untuk mulai lagi.';
    }

    const form = { ...pending.state, step: 'form' } as AutopostForm;
    if (action === 'cancel') {
      await this._telegramBotService.clearInput(context.chatId);
      await this.edit(message, { text: 'Autopost tidak jadi ditambahkan.' });
      return;
    }

    if (action === 'save') {
      return this.save(context, message, form);
    }

    if (action === 'text') {
      await this._telegramBotService.setInput(context.chatId, this.name, {
        ...form,
        step: 'content',
      });
      await telegramBotClient.sendMessage(
        context.chatId,
        'Kirim teks yang diposting untuk setiap item baru, contoh: Baca artikel terbaru kami. Link item-nya otomatis ditambahkan di akhir. Ketik /cancel untuk batal.'
      );
      return;
    }

    if (
      !process.env.OPENAI_API_KEY &&
      ((action === 'ai' && !form.generateContent) ||
        (action === 'picture' && !form.addPicture))
    ) {
      return 'AI belum disetel di server ini, jadi fitur itu belum bisa dipakai.';
    }

    const integrations = await this.integrations(context);
    if (action === 'ai') {
      form.generateContent = !form.generateContent;
    } else if (action === 'picture') {
      form.addPicture = !form.addPicture;
    } else if (action === 'slot') {
      form.onSlot = !form.onSlot;
    } else if (action === 'sync') {
      form.syncLast = !form.syncLast;
    } else if (action === 'channels' || action === 'page') {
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
    form: AutopostForm
  ) {
    await this.check(context);
    const integrations = (await this.integrations(context)).filter((p) =>
      form.integrations.includes(p.id)
    );
    if (form.integrations.length && !integrations.length) {
      return 'Akun yang kamu pilih sudah tidak tersedia. Pilih lagi ya.';
    }

    const body = plainToInstance(AutopostDto, {
      title: form.title,
      content: form.content || '',
      lastUrl: form.syncLast ? '' : form.lastUrl || '',
      onSlot: !!form.onSlot,
      syncLast: !!form.syncLast,
      url: form.url,
      active: true,
      addPicture: !!form.addPicture,
      generateContent: !!form.generateContent,
      integrations: integrations.map((p) => ({ id: p.id })),
    });
    const error = await this.invalid(body);
    if (error) {
      return error;
    }

    await this._autopostService.createAutopost(context.organization.id, body);
    await this._telegramBotService.clearInput(context.chatId);
    await this.edit(message, {
      text: `Autopost ${cut(
        form.title,
        100
      )} berhasil ditambahkan. Item baru dari feed-nya akan masuk kalender kamu sebagai draf — periksa dan jadwalkan drafnya untuk menerbitkannya.`,
      reply_markup: {
        inline_keyboard: [
          [{ text: 'Autopost kamu', callback_data: `${this.name}:list:0` }],
        ],
      },
    });
    return 'Autopost berhasil ditambahkan.';
  }

  private async check(context: TelegramBotContext) {
    if (!process.env.STRIPE_PUBLISHABLE_KEY) {
      return;
    }

    const subscription =
      await this._subscriptionService.getSubscriptionByOrganizationId(
        context.organization.id
      );
    const plan = pricing[subscription?.subscriptionTier || 'FREE'];
    if (!plan?.autoPost) {
      throw new HttpException(
        'Autopost tidak tersedia di paket kamu. Upgrade paketnya di Postiz untuk memakainya.',
        400
      );
    }
  }

  private async invalid(value: object) {
    const [error] = await validate(value);
    return error
      ? error.constraints?.IsSafeWebhookUrl ||
          Object.values(error.constraints || {})[0] ||
          'Autopost tidak valid, periksa lagi isinya.'
      : '';
  }

  private async test(context: TelegramBotContext, url: string) {
    const error = await this.invalid(plainToInstance(OnlyURL, { url }));
    if (error) {
      return error;
    }

    const load = await this._autopostService.loadXML(url);
    if (!load.success) {
      return 'Feed RSS ini tidak bisa dipakai. Periksa apakah URL-nya masih berfungsi.';
    }

    if (!load.url) {
      return 'Feed-nya berhasil, tapi belum ada item sama sekali.';
    }

    const date = new Date(load.date);
    return `Feed-nya berhasil. Item terakhirnya${
      isNaN(+date) ? '' : ` (${formatDate(date, context.timezone)})`
    }: ${cut(load.url, 300)}${
      load.description ? `\n${cut(load.description, 300)}` : ''
    }`;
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

  private names(list: Awaited<ReturnType<AutopostCommand['integrations']>>) {
    return `${list
      .slice(0, 10)
      .map((p) => this.label(p))
      .join(', ')}${
      list.length > 10 ? ` dan ${list.length - 10} lainnya` : ''
    }`;
  }

  private postText(generateContent: boolean, content?: string | null) {
    return generateContent
      ? 'ditulis AI dari setiap item baru'
      : content
      ? `"${cut(content, 200)}" beserta link itemnya`
      : 'hanya link itemnya';
  }

  private async list(context: TelegramBotContext, page: number): Promise<View> {
    const autoposts = sortBy(
      await this._autopostService.getAutoposts(context.organization.id),
      'createdAt'
    );
    const pages = Math.max(Math.ceil(autoposts.length / pageSize), 1);
    const current = Math.min(Math.max(page, 0), pages - 1);
    const items = autoposts.slice(current * pageSize, (current + 1) * pageSize);

    return {
      text: [
        'Autopost membuat draf dari item baru feed RSS kamu. Periksa dan jadwalkan drafnya di kalender untuk menerbitkannya.',
        '',
        ...(autoposts.length
          ? [
              `Autopost kamu${
                pages > 1 ? ` (halaman ${current + 1} dari ${pages})` : ''
              }:`,
              ...items.map(
                (p, index) =>
                  `${current * pageSize + index + 1}. ${cut(p.title, 60)} (${
                    p.active ? 'aktif' : 'dijeda'
                  }) - ${cut(p.url, 120)}`
              ),
            ]
          : [
              'Kamu belum punya autopost. Ketuk tombol di bawah untuk menambah feed pertamamu.',
            ]),
      ].join('\n'),
      reply_markup: {
        inline_keyboard: [
          ...items.map((p, index) => [
            {
              text: `${current * pageSize + index + 1}. ${cut(p.title, 40)}`,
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
          [{ text: '➕ Tambah feed', callback_data: `${this.name}:add` }],
        ].filter((row) => row.length),
      },
    };
  }

  private async details(
    context: TelegramBotContext,
    autopost: AutoPost,
    note?: string,
    confirm = false
  ): Promise<View> {
    const ids: string[] = (JSON.parse(autopost.integrations || '[]') || []).map(
      (p: { id: string }) => p.id
    );
    const channels = (
      await this._integrationService.getIntegrationsList(
        context.organization.id
      )
    ).filter((p) => ids.includes(p.id));

    return {
      text: [
        `${cut(autopost.title, 100)} (${autopost.active ? 'aktif' : 'dijeda'})`,
        `Feed: ${cut(autopost.url, 300)}`,
        `Akun: ${
          !ids.length
            ? 'semua akun'
            : channels.length
            ? this.names(channels)
            : 'tidak ada, akun tujuannya sudah dihapus'
        }`,
        `Teks postingan: ${this.postText(
          autopost.generateContent,
          autopost.content
        )}`,
        `Gambar AI: ${autopost.addPicture ? 'ya' : 'tidak'}`,
        `Slot kosong berikutnya: ${autopost.onSlot ? 'ya' : 'tidak'}`,
        `Item terakhir: ${cut(autopost.lastUrl || 'belum ada', 300)}`,
        ...(note ? ['', note] : []),
      ].join('\n'),
      reply_markup: {
        inline_keyboard: confirm
          ? [
              [
                {
                  text: '🗑 Ya, hapus',
                  callback_data: `${this.name}:confirm:${autopost.id}`,
                },
                {
                  text: '🔙 Tidak jadi',
                  callback_data: `${this.name}:open:${autopost.id}`,
                },
              ],
            ]
          : [
              [
                {
                  text: autopost.active ? '⏸ Jeda' : '▶️ Aktifkan',
                  callback_data: `${this.name}:${
                    autopost.active ? 'off' : 'on'
                  }:${autopost.id}`,
                },
                {
                  text: '🧪 Tes feed',
                  callback_data: `${this.name}:test:${autopost.id}`,
                },
              ],
              [
                {
                  text: '🗑 Hapus',
                  callback_data: `${this.name}:delete:${autopost.id}`,
                },
                { text: '🔙 Kembali', callback_data: `${this.name}:list:0` },
              ],
            ],
      },
    };
  }

  private async formView(
    context: TelegramBotContext,
    form: AutopostForm,
    list?: Awaited<ReturnType<AutopostCommand['integrations']>>
  ): Promise<View> {
    const selected = (list || (await this.integrations(context))).filter((p) =>
      form.integrations.includes(p.id)
    );
    const yes = (value: boolean) => (value ? 'ya' : 'tidak');

    return {
      text: [
        `Autopost baru: ${cut(form.title, 100)}`,
        `Feed: ${cut(form.url, 300)}`,
        `Akun: ${selected.length ? this.names(selected) : 'semua akun'}`,
        `Teks postingan: ${this.postText(form.generateContent, form.content)}`,
        `Gambar AI: ${yes(form.addPicture)}`,
        `Slot kosong berikutnya: ${yes(form.onSlot)}`,
        `Posting item terakhir feed yang sudah ada: ${
          form.syncLast ? 'ya' : 'tidak, hanya item baru nanti'
        }`,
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
          ],
          [
            {
              text: `Teks AI: ${yes(form.generateContent)}`,
              callback_data: `${this.name}:f:ai`,
            },
            {
              text: `Gambar AI: ${yes(form.addPicture)}`,
              callback_data: `${this.name}:f:picture`,
            },
          ],
          ...(form.generateContent
            ? []
            : [
                [
                  {
                    text: form.content
                      ? '✏️ Ubah teks postingan'
                      : '✏️ Atur teks postingan',
                    callback_data: `${this.name}:f:text`,
                  },
                ],
              ]),
          [
            {
              text: `Slot kosong: ${yes(form.onSlot)}`,
              callback_data: `${this.name}:f:slot`,
            },
            {
              text: `Item terakhir: ${yes(form.syncLast)}`,
              callback_data: `${this.name}:f:sync`,
            },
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
    form: AutopostForm,
    list: Awaited<ReturnType<AutopostCommand['integrations']>>
  ): View {
    const pages = Math.max(Math.ceil(list.length / pageSize), 1);
    const current = Math.min(Math.max(form.picker || 0, 0), pages - 1);

    return {
      text: list.length
        ? `Pilih akun untuk ${cut(form.title, 100)}${
            pages > 1 ? ` (halaman ${current + 1} dari ${pages})` : ''
          }. Kalau tidak memilih, postingan masuk ke semua akun.`
        : 'Kamu belum punya akun. Nanti autopost ini memposting ke akun yang kamu hubungkan.',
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
