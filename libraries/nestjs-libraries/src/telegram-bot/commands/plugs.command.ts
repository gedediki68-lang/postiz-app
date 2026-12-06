import { HttpException, Injectable } from '@nestjs/common';
import TelegramBot from 'node-telegram-bot-api';
import { orderBy } from 'lodash';
import { Integration, Plugs } from '@prisma/client';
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
import { TelegramBotService } from '@gitroom/nestjs-libraries/database/prisma/telegram-bot/telegram-bot.service';

type Plug = {
  methodName: string;
  title: string;
  description: string;
  fields: {
    name: string;
    description: string;
    type: string;
    placeholder: string;
    validation?: string;
  }[];
};

type Channel = {
  integration: Pick<
    Integration,
    | 'id'
    | 'name'
    | 'customName'
    | 'providerIdentifier'
    | 'refreshNeeded'
    | 'disabled'
  >;
  plugs: Plug[];
  saved: Plugs[];
  page: number;
};

type PlugForm = {
  integration: string;
  plug: number;
  step: number;
  values: Record<string, string>;
  message?: number;
};

type Message = { chat_id: string; message_id: number };

type View = {
  text: string;
  reply_markup: TelegramBot.InlineKeyboardMarkup;
};

const plugTexts: Record<string, string> = {
  'Auto Repost Posts': 'Repost otomatis',
  'Auto plug post': 'Postingan tambahan otomatis',
  'Add Re-posters': 'Tambah akun repost',
  'Add comments by a different account': 'Komentar dari akun lain',
  'When a post reached a certain number of likes, repost it to increase engagement (1 week old posts)':
    'Saat postingan mencapai jumlah suka tertentu, repost postingan itu supaya interaksinya meningkat. Berlaku untuk postingan berusia satu minggu.',
  'When a post reached a certain number of likes, add another post to it so you followers get a notification about your promotion':
    'Saat postingan mencapai jumlah suka tertentu, tambahkan postingan lain sebagai balasan supaya pengikutmu melihat promosinya.',
  'Add accounts to repost your post':
    'Tambahkan akun yang akan me-repost postinganmu.',
  'Add accounts to comment on your post':
    'Tambahkan akun yang akan mengomentari postinganmu.',
  'The amount of likes to trigger the repost':
    'Jumlah suka yang memicu aksi ini',
  'Message content to plug': 'Isi postingan tambahan',
};

const plugExamples: Record<string, string> = {
  'Amount of likes': '100',
  'Post to plug': 'Lihat promo lengkapnya di sini',
  'Enter your comment here': 'Postingan yang bagus!',
};

@Injectable()
export class PlugsCommand implements TelegramBotCommandInterface {
  constructor(
    private _integrationService: IntegrationService,
    private _integrationManager: IntegrationManager,
    private _telegramBotService: TelegramBotService
  ) {}
  name = 'plugs';
  description = 'Aksi otomatis akun lewat plug';

  async run(context: TelegramBotContext) {
    const { text, reply_markup } = await this.channels(context, 0);
    await telegramBotClient.sendMessage(context.chatId, text, { reply_markup });
  }

  async callback(
    context: TelegramBotContext,
    data: string,
    query: TelegramBot.CallbackQuery
  ) {
    const [action, id, index] = data.split(':');
    const message = {
      chat_id: context.chatId,
      message_id: query.message.message_id,
    };

    if (action === 'keep' || action === 'back' || action === 'cancel') {
      const pending = await this._telegramBotService.getInput(context.chatId);
      const form =
        pending?.command === this.name ? (pending.state as PlugForm) : null;
      if (form?.message !== message.message_id) {
        await telegramBotClient
          .editMessageReplyMarkup({ inline_keyboard: [] }, message)
          .catch(() => {});
        return 'Formulir ini sudah tertutup. Ketik /plugs untuk mulai lagi.';
      }

      await this._telegramBotService.clearInput(context.chatId);
      if (action === 'cancel') {
        await this.edit(
          message,
          this.plug(await this.load(context, form.integration), form.plug)
        );
        return;
      }

      form.step =
        action === 'keep' ? form.step + 1 : Math.max(form.step - 1, 0);
      return this.ask(context, form, message);
    }

    if (action === 'page') {
      await this.edit(message, await this.channels(context, +id || 0));
      return;
    }

    const channel = await this.load(context, id);
    if (action === 'ch' || action === 'open') {
      if (channel.integration.refreshNeeded) {
        return 'Hubungkan ulang akun ini di Postiz dulu, baru plug-nya bisa dipakai.';
      }

      const { text, reply_markup } = this.channel(channel);
      if (action === 'ch') {
        await telegramBotClient.sendMessage(context.chatId, text, {
          reply_markup,
        });
        return;
      }

      await this.edit(message, { text, reply_markup });
      return;
    }

    const plug = channel.plugs[+index];
    if (!plug) {
      return 'Plug ini sudah tidak tersedia.';
    }

    const saved = channel.saved.find((p) => p.plugFunction === plug.methodName);
    if (action === 'set') {
      return this.ask(
        context,
        {
          integration: channel.integration.id,
          plug: +index,
          step: 0,
          values: this.values(saved),
        },
        message
      );
    }

    if ((action === 'on' || action === 'off') && saved) {
      await this._integrationService.changePlugActivation(
        context.organization.id,
        saved.id,
        action === 'on'
      );
      saved.activated = action === 'on';
      await this.edit(message, this.plug(channel, +index));
      return action === 'on'
        ? 'Plug berhasil diaktifkan.'
        : 'Plug dinonaktifkan.';
    }

    await this.edit(message, this.plug(channel, +index));
  }

  async input(
    context: TelegramBotContext,
    message: TelegramBot.Message,
    state: Record<string, any>
  ) {
    await this._telegramBotService.clearInput(context.chatId);
    return this.ask(
      context,
      state as PlugForm,
      undefined,
      (message.text || '').trim()
    );
  }

  private channelName(integration: Channel['integration']) {
    return `${integration.customName || integration.name} (${providerName(
      this._integrationManager,
      integration.providerIdentifier
    )})`;
  }

  private withPlugs<T extends Channel['integration'] & { type: string }>(
    integrations: T[]
  ) {
    const providers = this._integrationManager.getAllPlugs();
    return orderBy(
      integrations.filter((p) =>
        providers.some((f) => f.identifier === p.providerIdentifier)
      ),
      [
        'type',
        'disabled',
        'providerIdentifier',
        (p) => (p.customName || p.name).toLowerCase(),
        'id',
      ],
      ['desc', 'asc', 'asc', 'asc', 'asc']
    );
  }

  private available() {
    const names = this._integrationManager
      .getAllPlugs()
      .map((p) => p.name.replace(/\s+/g, ' '));
    return `Plug tersedia untuk akun ${[
      names.slice(0, -1).join(', '),
      ...names.slice(-1),
    ]
      .filter((p) => p)
      .join(' dan ')}.`;
  }

  private async load(context: TelegramBotContext, id: string) {
    const integrations = await this._integrationService.getIntegrationsList(
      context.organization.id
    );
    const integration = integrations.find((p) => p.id === id);
    if (!integration) {
      throw new HttpException('Akun ini sudah tidak tersedia.', 400);
    }

    return {
      integration,
      plugs: (this._integrationManager
        .getAllPlugs()
        .find((p) => p.identifier === integration.providerIdentifier)?.plugs ||
        []) as Plug[],
      saved: await this._integrationService.getPlugsByIntegrationId(
        context.organization.id,
        integration.id
      ),
      page: Math.floor(
        Math.max(
          this.withPlugs(integrations).findIndex((p) => p.id === id),
          0
        ) / 8
      ),
    };
  }

  private values(saved?: Plugs): Record<string, string> {
    return saved
      ? JSON.parse(saved.data).reduce(
          (
            all: Record<string, string>,
            current: { name: string; value: string }
          ) => ({
            ...all,
            [current.name]: current.value,
          }),
          {}
        )
      : {};
  }

  private status(channel: Channel, plug: Plug) {
    const saved = channel.saved.find((p) => p.plugFunction === plug.methodName);
    return !saved ? 'belum diatur' : saved.activated ? 'aktif' : 'nonaktif';
  }

  private regex(validation: string) {
    const [, pattern = '', flags = ''] =
      validation.match(/\/(.*)\/([a-z]*)/) || [];
    return new RegExp(pattern, flags);
  }

  private plugText(text: string) {
    return plugTexts[text] || text;
  }

  private plugExample(field: Plug['fields'][number]) {
    return (
      plugExamples[field.placeholder] ||
      (field.type === 'number' ? '100' : field.placeholder || 'contoh nilai')
    );
  }

  private edit(message: Message, { text, reply_markup }: View) {
    return telegramBotClient
      .editMessageText(text, { ...message, reply_markup })
      .catch(() => {});
  }

  private async channels(context: TelegramBotContext, page: number) {
    const list = this.withPlugs(
      await this._integrationService.getIntegrationsList(
        context.organization.id
      )
    );
    if (!list.length) {
      return {
        text: `Belum ada akun kamu yang punya plug. ${this.available()} Hubungkan akun baru dengan /connect.`,
        reply_markup: { inline_keyboard: [] },
      };
    }

    const pages = Math.ceil(list.length / 8);
    const index = Math.min(Math.max(page, 0), pages - 1);
    return {
      text: `Plug menjalankan aksi otomatis pada postingan yang sudah terbit — misalnya repost otomatis saat postingan mencapai jumlah suka tertentu. Pilih akun${
        pages > 1 ? ` (halaman ${index + 1} dari ${pages})` : ''
      }:`,
      reply_markup: {
        inline_keyboard: [
          ...list.slice(index * 8, index * 8 + 8).map((p) => [
            {
              text: `${this.channelName(p)}${
                p.refreshNeeded
                  ? ', hubungkan ulang'
                  : p.disabled
                  ? ', nonaktif'
                  : ''
              }`,
              callback_data: `${this.name}:open:${p.id}`,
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
        ],
      },
    };
  }

  private channel(channel: Channel): View {
    const { integration, plugs } = channel;
    if (!plugs.length) {
      return {
        text: `${this.channelName(
          integration
        )} tidak punya plug. ${this.available()}`,
        reply_markup: { inline_keyboard: [] },
      };
    }

    return {
      text: [
        `Plug untuk ${this.channelName(integration)}:`,
        ...plugs.flatMap((p, index) => [
          '',
          `${index + 1}. ${this.plugText(p.title)} (${this.status(
            channel,
            p
          )})`,
          this.plugText(p.description),
        ]),
        '',
        'Pilih plug untuk mengatur, mengubah, atau menyalakan dan mematikannya.',
      ].join('\n'),
      reply_markup: {
        inline_keyboard: [
          ...plugs.map((p, index) => [
            {
              text: `${index + 1}. ${this.plugText(p.title)}`,
              callback_data: `${this.name}:plug:${integration.id}:${index}`,
            },
          ]),
          [
            {
              text: '🔙 Kembali',
              callback_data: `${this.name}:page:${channel.page}`,
            },
          ],
        ],
      },
    };
  }

  private plug(channel: Channel, index: number, notice?: string): View {
    const plug = channel.plugs[index];
    if (!plug) {
      throw new HttpException('Plug ini sudah tidak tersedia.', 400);
    }

    const saved = channel.saved.find((p) => p.plugFunction === plug.methodName);
    const values = this.values(saved);
    const id = channel.integration.id;

    return {
      text: [
        ...(notice ? [notice, ''] : []),
        `${this.plugText(plug.title)} di ${this.channelName(
          channel.integration
        )}`,
        this.plugText(plug.description),
        '',
        `Status: ${this.status(channel, plug)}`,
        ...(saved
          ? plug.fields.map(
              (p) =>
                `${this.plugText(p.description)}: ${cut(values[p.name], 300)}`
            )
          : []),
      ].join('\n'),
      reply_markup: {
        inline_keyboard: [
          [
            {
              text: saved ? '✏️ Ubah' : '⚙️ Atur',
              callback_data: `${this.name}:set:${id}:${index}`,
            },
            ...(saved
              ? [
                  {
                    text: saved.activated ? '⏸ Nonaktifkan' : '▶️ Aktifkan',
                    callback_data: `${this.name}:${
                      saved.activated ? 'off' : 'on'
                    }:${id}:${index}`,
                  },
                ]
              : []),
          ],
          [{ text: '🔙 Kembali', callback_data: `${this.name}:open:${id}` }],
        ],
      },
    };
  }

  private async ask(
    context: TelegramBotContext,
    form: PlugForm,
    message?: Message,
    value?: string
  ) {
    const channel = await this.load(context, form.integration);
    const plug = channel.plugs[form.plug];
    if (!plug) {
      throw new HttpException('Plug ini sudah tidak tersedia.', 400);
    }

    const typed = value === undefined ? undefined : plug.fields[form.step];
    const invalid =
      typed &&
      (!value ||
        (typed.validation && value.search(this.regex(typed.validation)) < 0));
    if (typed && !invalid) {
      form.values[typed.name] = value;
      form.step++;
    }

    if (!message && form.message) {
      await telegramBotClient
        .editMessageReplyMarkup(
          { inline_keyboard: [] },
          { chat_id: context.chatId, message_id: form.message }
        )
        .catch(() => {});
    }

    const field = plug.fields[form.step];
    if (!field) {
      await this._integrationService.createOrUpdatePlug(
        context.organization.id,
        channel.integration.id,
        {
          func: plug.methodName,
          fields: plug.fields.map((p) => ({
            name: p.name,
            value: form.values[p.name] || '',
          })),
        }
      );

      const view = this.plug(
        await this.load(context, form.integration),
        form.plug,
        'Plug berhasil disimpan.'
      );
      if (message) {
        await this.edit(message, view);
      } else {
        await telegramBotClient.sendMessage(context.chatId, view.text, {
          reply_markup: view.reply_markup,
        });
      }
      return;
    }

    const current = form.values[field.name];
    const view: View = {
      text: [
        ...(invalid
          ? [
              `Nilainya tidak valid. Coba kirim lagi ya, contohnya ${this.plugExample(
                field
              )}.`,
              '',
            ]
          : []),
        `${this.plugText(plug.title)} di ${this.channelName(
          channel.integration
        )}, langkah ${form.step + 1} dari ${plug.fields.length}`,
        '',
        this.plugText(field.description),
        ...(current ? [`Nilai sekarang: ${cut(current, 300)}`] : []),
        '',
        `Kirim nilainya sebagai pesan. Contoh: ${this.plugExample(
          field
        )}. Ketik /cancel untuk batal.`,
      ].join('\n'),
      reply_markup: {
        inline_keyboard: [
          [
            ...(current
              ? [
                  {
                    text: 'Pakai nilai sekarang',
                    callback_data: `${this.name}:keep`,
                  },
                ]
              : []),
            ...(form.step
              ? [{ text: '🔙 Kembali', callback_data: `${this.name}:back` }]
              : []),
            { text: '❌ Batal', callback_data: `${this.name}:cancel` },
          ],
        ],
      },
    };

    if (message) {
      await this.edit(message, view);
      form.message = message.message_id;
    } else {
      form.message = (
        await telegramBotClient.sendMessage(context.chatId, view.text, {
          reply_markup: view.reply_markup,
        })
      ).message_id;
    }

    await this._telegramBotService.setInput(context.chatId, this.name, form);
  }
}
