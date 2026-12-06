import { HttpException, Injectable } from '@nestjs/common';
import TelegramBot from 'node-telegram-bot-api';
import { chunk } from 'lodash';
import dayjs from 'dayjs';
import utc from 'dayjs/plugin/utc';
import timezone from 'dayjs/plugin/timezone';
import { telegramBotClient } from '@gitroom/nestjs-libraries/telegram-bot/telegram.bot.client';
import {
  TelegramBotCommandInterface,
  TelegramBotContext,
} from '@gitroom/nestjs-libraries/telegram-bot/telegram.bot.command.interface';
import { providerName } from '@gitroom/nestjs-libraries/telegram-bot/telegram.bot.helpers';
import { IntegrationService } from '@gitroom/nestjs-libraries/database/prisma/integrations/integration.service';
import { IntegrationManager } from '@gitroom/nestjs-libraries/integrations/integration.manager';
import { TelegramBotService } from '@gitroom/nestjs-libraries/database/prisma/telegram-bot/telegram-bot.service';
import { TelegramProvider } from '@gitroom/nestjs-libraries/integrations/social/telegram.provider';
import { PermissionsService } from '@gitroom/backend/services/auth/permissions/permissions.service';
import {
  AuthorizationActions,
  Sections,
} from '@gitroom/backend/services/auth/permissions/permission.exception.class';
import { AuthService } from '@gitroom/helpers/auth/auth.service';

dayjs.extend(utc);
dayjs.extend(timezone);

type CustomField = {
  key: string;
  label: string;
  defaultValue?: string;
  validation: string;
  type: 'text' | 'password';
  hint?: string;
};

type Provider = Awaited<
  ReturnType<IntegrationManager['getAllIntegrations']>
>['social'][number];

type FieldsState = {
  provider: string;
  step: number;
  values?: string;
  message?: number;
};

const fieldLabels: Record<string, string> = {
  Service: 'Layanan',
  Identifier: 'Nama pengguna atau email',
  Password: 'Kata sandi',
  'API key': 'API key',
  'Domain URL': 'URL domain',
  Username: 'Nama pengguna',
  'Nostr private key': 'Kunci privat Nostr',
  URL: 'URL',
};

const fieldExamples: Record<string, string> = {
  service: 'https://bsky.social',
  identifier: 'nama.pengguna',
  password: 'contoh-kata-sandi',
  apiKey: '0123456789abcdef',
  domain: 'https://blogkamu.com',
  username: 'namapengguna',
  url: 'https://listmonk.example.com',
};

const fieldHints: Record<string, string> = {
  'Application password, create in User->Profile':
    'Pakai kata sandi aplikasi. Kamu bisa membuatnya di menu User > Profile.',
};

const providerToolTips: Record<string, string> = {
  'We don’t currently support two-factor authentication. If it’s enabled on Bluesky, you’ll need to disable it.':
    'Autentikasi dua langkah belum didukung. Kalau aktif di Bluesky, matikan dulu sementara.',
  'Instagram must be business and connected to a Facebook page':
    'Instagram harus berjenis bisnis dan terhubung ke halaman Facebook.',
  'Schedule posts to forums': 'Untuk menjadwalkan postingan ke forum.',
  'Make sure you private a HEX key of your Nostr private key, you can get it from websites like iris.to':
    'Pastikan kamu memasukkan kunci privat Nostr dalam format HEX. Kamu bisa mendapatkannya dari situs seperti iris.to.',
  'You will be logged in into your current account, if you would like a different account, change it first on X':
    'Kamu akan masuk dengan akun yang sedang dipakai. Kalau mau memakai akun lain, ganti dulu akunnya di X.',
};

@Injectable()
export class ConnectCommand implements TelegramBotCommandInterface {
  constructor(
    private _integrationService: IntegrationService,
    private _integrationManager: IntegrationManager,
    private _telegramBotService: TelegramBotService,
    private _permissionsService: PermissionsService
  ) {}
  name = 'connect';
  description = 'Tambah akun sosial media';

  async run(context: TelegramBotContext, text: string) {
    const provider =
      text &&
      (await this.providers()).find(
        (p) =>
          p.identifier === text.toLowerCase() ||
          p.name.toLowerCase() === text.toLowerCase()
      );
    if (provider) {
      await this.add(context, provider.identifier);
      return;
    }

    const { text: list, reply_markup } = await this.list(0);
    await telegramBotClient.sendMessage(context.chatId, list, { reply_markup });
  }

  async callback(
    context: TelegramBotContext,
    data: string,
    query: TelegramBot.CallbackQuery
  ) {
    const [action, value, offset] = data.split(':');
    const message = {
      chat_id: context.chatId,
      message_id: query.message.message_id,
    };

    if (action === 'page') {
      const { text, reply_markup } = await this.list(+value || 0);
      await telegramBotClient
        .editMessageText(text, { ...message, reply_markup })
        .catch(() => {});
      return;
    }

    if (action === 'add') {
      return this.add(context, value);
    }

    if (action === 'telegram') {
      return this.checkTelegramChannel(context, message, value, offset);
    }

    const pending = await this._telegramBotService.getInput(context.chatId);
    if (action === 'cancel') {
      if (pending?.command === this.name) {
        await this._telegramBotService.clearInput(context.chatId);
      }
      await telegramBotClient
        .editMessageText('Dibatalkan, tidak ada yang ditambahkan.', message)
        .catch(() => {});
      return;
    }

    const state = pending?.state as FieldsState;
    const fields =
      pending?.command === this.name && state.message === message.message_id
        ? await this.fields(state.provider)
        : [];
    if (!fields[state?.step]) {
      return 'Langkah ini sudah tidak berlaku. Mulai lagi dengan /connect ya.';
    }

    if (action === 'default' && fields[state.step].defaultValue) {
      return this.next(context, state, fields, fields[state.step].defaultValue);
    }

    if (action === 'back' && state.step > 0) {
      const values = this.values(state);
      delete values[fields[state.step - 1].key];
      await this.closePrompt(context, state);
      return this.ask(context, {
        provider: state.provider,
        step: state.step - 1,
        values: AuthService.fixedEncryption(JSON.stringify(values)),
      });
    }
  }

  async input(
    context: TelegramBotContext,
    message: TelegramBot.Message,
    state: Record<string, any>
  ) {
    const fields = await this.fields(state.provider);
    const field = fields[state.step];
    if (!field) {
      await this._telegramBotService.clearInput(context.chatId);
      throw new HttpException(
        'Langkah ini sudah tidak berlaku. Mulai lagi dengan /connect ya.',
        400
      );
    }

    if (field.type === 'password') {
      await telegramBotClient
        .deleteMessage(context.chatId, message.message_id)
        .catch(() => {});
    }

    const splitter = field.validation.split('/');
    const regex = new RegExp(splitter.slice(1, -1).join('/'), splitter.pop());
    if (!message.text || !regex.test(message.text)) {
      await telegramBotClient.sendMessage(
        context.chatId,
        message.text
          ? `Format ${this.fieldLabel(
              field
            )} yang kamu kirim belum benar. Coba kirim lagi dengan contoh ini: ${this.fieldExample(
              field
            )}. Ketik /cancel untuk batal.`
          : `Kirim ${this.fieldLabel(
              field
            )} sebagai pesan teks ya. Contoh: ${this.fieldExample(
              field
            )}. Ketik /cancel untuk batal.`
      );
      return;
    }

    await this.next(context, state as FieldsState, fields, message.text);
  }

  private async providers() {
    return (await this._integrationManager.getAllIntegrations()).social;
  }

  private async fields(identifier: string): Promise<CustomField[]> {
    return (
      (await this.providers()).find((p) => p.identifier === identifier)
        ?.customFields || []
    );
  }

  private fieldLabel(field: CustomField) {
    return fieldLabels[field.label] || field.label;
  }

  private fieldExample(field: CustomField) {
    return (
      field.defaultValue || fieldExamples[field.key] || this.fieldLabel(field)
    );
  }

  private fieldHint(hint: string) {
    return fieldHints[hint] || hint;
  }

  private toolTip(toolTip: string) {
    return providerToolTips[toolTip] || toolTip;
  }

  private async list(page: number) {
    const providers = await this.providers();
    const pages = Math.max(1, Math.ceil(providers.length / 10));
    const current = Math.min(Math.max(page, 0), pages - 1);

    return {
      text: [
        `Mau tambah akun sosial media apa?${
          pages > 1 ? ` Halaman ${current + 1} dari ${pages}.` : ''
        }`,
        'Cara menambahkannya beda-beda: kebanyakan cukup buka link lalu masuk ke akunmu, beberapa meminta kamu mengetik login atau API key langsung di chat ini, dan yang bertanda (web) hanya bisa ditambahkan lewat dashboard Postiz.',
      ].join('\n'),
      reply_markup: {
        inline_keyboard: [
          ...chunk(
            providers.slice(current * 10, current * 10 + 10).map((p) => ({
              text: `${providerName(this._integrationManager, p.identifier)}${
                this.method(p) === 'dashboard' ? ' (web)' : ''
              }`,
              callback_data: `${this.name}:add:${p.identifier}`,
            })),
            2
          ),
          [
            ...(current > 0
              ? [
                  {
                    text: 'Sebelumnya',
                    callback_data: `${this.name}:page:${current - 1}`,
                  },
                ]
              : []),
            ...(current < pages - 1
              ? [
                  {
                    text: 'Berikutnya',
                    callback_data: `${this.name}:page:${current + 1}`,
                  },
                ]
              : []),
          ],
        ].filter((p) => p.length),
      },
    };
  }

  private method(provider: Provider) {
    return this._integrationManager
      .getLinkableSocialsIntegrations()
      .includes(provider.identifier)
      ? 'link'
      : provider.customFields
      ? 'fields'
      : provider.identifier === 'telegram'
      ? 'telegram'
      : 'dashboard';
  }

  private async canAddChannel(context: TelegramBotContext) {
    return (
      await this._permissionsService.check(
        context.organization.id,
        context.organization.createdAt,
        context.role,
        [[AuthorizationActions.Create, Sections.CHANNEL]]
      )
    ).can(AuthorizationActions.Create, Sections.CHANNEL);
  }

  private async add(context: TelegramBotContext, identifier: string) {
    const provider = (await this.providers()).find(
      (p) => p.identifier === identifier
    );
    if (!provider) {
      return 'Jenis akun ini sudah tidak tersedia.';
    }

    const name = providerName(this._integrationManager, identifier);
    const method = this.method(provider);

    if (method === 'dashboard') {
      await telegramBotClient.sendMessage(
        context.chatId,
        `${name} butuh ${
          provider.isChromeExtension
            ? 'ekstensi browser Postiz'
            : provider.isExternal
            ? 'alamat server kamu sendiri'
            : 'dompet kripto atau jendela login di browser'
        }, jadi tidak bisa ditambahkan lewat chat ini. Tenang, caranya mudah: buka dashboard Postiz di ${
          process.env.FRONTEND_URL
        }/launches lalu tambahkan dari sana.`,
        { disable_web_page_preview: true }
      );
      return;
    }

    if (
      method === 'telegram' &&
      !(process.env.TELEGRAM_TOKEN && process.env.TELEGRAM_BOT_NAME)
    ) {
      await telegramBotClient.sendMessage(
        context.chatId,
        'Channel Telegram belum disiapkan di server Postiz ini karena butuh TELEGRAM_TOKEN dan TELEGRAM_BOT_NAME. Minta orang yang menjalankan Postiz kamu untuk melengkapinya dulu.'
      );
      return;
    }

    if (!(await this.canAddChannel(context))) {
      await telegramBotClient.sendMessage(
        context.chatId,
        `Jumlah akun di paket kamu sudah penuh. Upgrade dulu di ${process.env.FRONTEND_URL}/billing supaya bisa menambah ${name}.`,
        { disable_web_page_preview: true }
      );
      return;
    }

    if (method === 'fields') {
      await this.ask(context, { provider: identifier, step: 0 });
      return;
    }

    if (method === 'telegram') {
      await this.telegramChannel(context);
      return;
    }

    const { url } = await this._integrationService.createConnectLink(
      context.organization.id,
      identifier
    );
    await telegramBotClient.sendMessage(
      context.chatId,
      [
        `Buka link ini di browser untuk menambahkan ${name}. Link berlaku satu jam:`,
        url,
        '',
        ...(provider.toolTip ? [this.toolTip(provider.toolTip), ''] : []),
        'Setelah selesai masuk, akunnya akan muncul di /channels.',
      ].join('\n'),
      { disable_web_page_preview: true }
    );
  }

  private values(state: FieldsState): Record<string, string> {
    return state.values
      ? JSON.parse(AuthService.fixedDecryption(state.values))
      : {};
  }

  private async ask(context: TelegramBotContext, state: FieldsState) {
    const provider = (await this.providers()).find(
      (p) => p.identifier === state.provider
    );
    const fields: CustomField[] = provider?.customFields || [];
    const field = fields[state.step];
    const name = providerName(this._integrationManager, state.provider);

    const { message_id } = await telegramBotClient.sendMessage(
      context.chatId,
      [
        `Menambahkan ${name}${
          fields.length > 1
            ? `, langkah ${state.step + 1} dari ${fields.length}`
            : ''
        }: kirim ${this.fieldLabel(field)}. Contoh: ${this.fieldExample(
          field
        )}.`,
        ...(field.hint
          ? [`${this.fieldHint(field.hint).replace(/\.$/, '')}.`]
          : []),
        ...(!state.step && provider.toolTip
          ? [this.toolTip(provider.toolTip)]
          : []),
        ...(field.type === 'password'
          ? [
              'Tenang, pesan kamu langsung dihapus setelah dibaca, jadi tetap aman.',
            ]
          : []),
        'Ketik /cancel untuk batal.',
      ].join('\n'),
      {
        reply_markup: {
          inline_keyboard: [
            ...(field.defaultValue
              ? [
                  [
                    {
                      text: `Pakai ${field.defaultValue}`.slice(0, 60),
                      callback_data: `${this.name}:default`,
                    },
                  ],
                ]
              : []),
            [
              ...(state.step
                ? [{ text: '🔙 Kembali', callback_data: `${this.name}:back` }]
                : []),
              { text: '❌ Batal', callback_data: `${this.name}:cancel` },
            ],
          ],
        },
      }
    );

    await this._telegramBotService.setInput(context.chatId, this.name, {
      ...state,
      message: message_id,
    });
  }

  private async closePrompt(context: TelegramBotContext, state: FieldsState) {
    await telegramBotClient
      .editMessageReplyMarkup(
        { inline_keyboard: [] },
        { chat_id: context.chatId, message_id: state.message }
      )
      .catch(() => {});
  }

  private async next(
    context: TelegramBotContext,
    state: FieldsState,
    fields: CustomField[],
    value: string
  ) {
    const values = { ...this.values(state), [fields[state.step].key]: value };
    await this.closePrompt(context, state);

    if (state.step + 1 < fields.length) {
      await this.ask(context, {
        provider: state.provider,
        step: state.step + 1,
        values: AuthService.fixedEncryption(JSON.stringify(values)),
      });
      return;
    }

    await this._telegramBotService.clearInput(context.chatId);
    await this.finish(
      context,
      state.provider,
      Buffer.from(JSON.stringify(values)).toString('base64'),
      'none'
    );
  }

  private async finish(
    context: TelegramBotContext,
    identifier: string,
    code: string,
    codeVerifier: string
  ) {
    const name = providerName(this._integrationManager, identifier);
    await telegramBotClient
      .sendChatAction(context.chatId, 'typing')
      .catch(() => {});

    const channel = await this._integrationService
      .connectChannel(
        context.organization,
        identifier,
        code,
        codeVerifier,
        dayjs().tz(context.timezone).utcOffset(),
        () => this.canAddChannel(context)
      )
      .catch((err) => {
        throw err instanceof HttpException && err.getStatus() < 500
          ? new HttpException(
              `${name} gagal dihubungkan: ${err.message.replace(
                /\.$/,
                ''
              )}. Ketik /connect untuk coba lagi.`,
              400
            )
          : err;
      });

    await telegramBotClient.sendMessage(
      context.chatId,
      channel.inBetweenSteps
        ? `${channel.name} (${name}) berhasil terhubung. Satu langkah lagi: selesaikan pengaturannya di dashboard Postiz, di sana kamu akan diminta memilih halaman yang dipakai: ${process.env.FRONTEND_URL}/launches`
        : `${channel.name} (${name}) berhasil terhubung.`,
      channel.inBetweenSteps
        ? { disable_web_page_preview: true }
        : {
            reply_markup: {
              inline_keyboard: [
                [
                  {
                    text: '⚙️ Atur akun ini',
                    callback_data: `channels:open:${channel.id}`,
                  },
                ],
              ],
            },
          }
    );
  }

  private telegramChannelKeyboard(word: string, offset?: number) {
    return {
      inline_keyboard: [
        [
          {
            text: '🔍 Cek',
            callback_data: `${this.name}:telegram:${word}${
              offset ? `:${offset}` : ''
            }`,
          },
          { text: '❌ Batal', callback_data: `${this.name}:cancel` },
        ],
      ],
    };
  }

  private async telegramChannel(context: TelegramBotContext) {
    const { codeVerifier } = await this._integrationManager
      .getSocialIntegration('telegram')
      .generateAuthUrl();

    await telegramBotClient.sendMessage(
      context.chatId,
      [
        'Cara menambahkan channel atau grup Telegram:',
        `1. Masukkan @${process.env.TELEGRAM_BOT_NAME} ke channel atau grup itu sebagai admin.`,
        `2. Kirim pesan ini di dalam channel atau grup tersebut: /connect ${codeVerifier}`,
        '3. Kembali ke sini, lalu ketuk tombol Cek.',
      ].join('\n'),
      { reply_markup: this.telegramChannelKeyboard(codeVerifier) }
    );
  }

  private async checkTelegramChannel(
    context: TelegramBotContext,
    message: { chat_id: string; message_id: number },
    word: string,
    offset?: string
  ) {
    if (!word) {
      return 'Langkah ini sudah tidak berlaku. Mulai lagi dengan /connect ya.';
    }

    const result: { chatId?: number; lastChatId?: number } =
      await new TelegramProvider()
        .getBotId({ word, ...(+offset ? { id: +offset } : {}) })
        .catch(() => {
          throw new HttpException(
            'Telegram belum menjawab. Coba ketuk Cek lagi sebentar lagi.',
            400
          );
        });

    if (!result.chatId) {
      if (result.lastChatId) {
        await telegramBotClient
          .editMessageReplyMarkup(
            this.telegramChannelKeyboard(word, result.lastChatId),
            message
          )
          .catch(() => {});
      }
      return `Pesan /connect ${word} belum ditemukan. Kirim dulu pesan itu di dalam channel atau grupnya, lalu ketuk Cek lagi.`;
    }

    await telegramBotClient
      .editMessageReplyMarkup({ inline_keyboard: [] }, message)
      .catch(() => {});
    await this.finish(context, 'telegram', String(result.chatId), word);
  }
}
