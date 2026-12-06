import { HttpException, Injectable } from '@nestjs/common';
import TelegramBot from 'node-telegram-bot-api';
import {
  chunk,
  cloneDeep,
  findLastIndex,
  get,
  isEqual,
  isPlainObject,
  omit,
  set,
  sortBy,
  uniq,
  unset,
} from 'lodash';
import { plainToInstance } from 'class-transformer';
import { validate, ValidationError } from 'class-validator';
import { Integration } from '@prisma/client';
import { telegramBotClient } from '@gitroom/nestjs-libraries/telegram-bot/telegram.bot.client';
import { translateError } from '@gitroom/nestjs-libraries/telegram-bot/telegram.bot.errors';
import {
  TelegramBotCommandInterface,
  TelegramBotContext,
} from '@gitroom/nestjs-libraries/telegram-bot/telegram.bot.command.interface';
import {
  providerName,
  providerSettingsDefaults,
} from '@gitroom/nestjs-libraries/telegram-bot/telegram.bot.helpers';
import { TelegramBotService } from '@gitroom/nestjs-libraries/database/prisma/telegram-bot/telegram-bot.service';
import { IntegrationService } from '@gitroom/nestjs-libraries/database/prisma/integrations/integration.service';
import { IntegrationManager } from '@gitroom/nestjs-libraries/integrations/integration.manager';
import { RefreshIntegrationService } from '@gitroom/nestjs-libraries/integrations/refresh.integration.service';
import { RefreshToken } from '@gitroom/nestjs-libraries/integrations/social.abstract';
import { SocialProvider } from '@gitroom/nestjs-libraries/integrations/social/social.integrations.interface';
import { getValidationSchemas } from '@gitroom/nestjs-libraries/chat/validation.schemas.helper';
import { ioRedis } from '@gitroom/nestjs-libraries/redis/redis.service';
import { timer } from '@gitroom/helpers/utils/timer';

type Path = (string | number)[];

type Schema = {
  type?: string;
  enum?: any[];
  properties?: Record<string, Schema>;
  required?: string[];
  items?: Schema;
  description?: string;
  pattern?: string;
  format?: string;
  minLength?: number;
  maxLength?: number;
  minimum?: number;
  maximum?: number;
  minItems?: number;
  maxItems?: number;
};

type Tool = {
  methodName: string;
  description: string;
  dataSchema: { key: string; type: string; description: string }[];
};

type Channel = {
  integration: Integration;
  provider: SocialProvider;
  name: string;
  schema?: Schema;
  rules: string;
  tools: Tool[];
};

type Form = {
  organization: string;
  integration: string;
  settings: Record<string, any>;
  version: number;
  message?: number;
  path: Path;
  page: number;
  back: { path: Path; page: number }[];
  view?: 'rules' | 'json' | 'reset' | 'remove' | 'cancel' | 'tool' | 'options';
  tool?: { index: number; data: Record<string, string> };
  options?: { label: string; item: any }[];
  optionPage?: number;
  property?: string;
};

type FieldError = { path: string[]; message: string };

type View = {
  text: string[];
  keyboard: TelegramBot.InlineKeyboardButton[][];
  input?: 'value' | 'add' | 'json' | 'tool';
};

const pageSize = 8;

// Fork-local parity patch for web-composer register(..., { value }) defaults
// that cannot be inferred from DTO metadata. The proper upstream-shaped fix is
// a provider-interface defaults hook, so generic composer code can ask each
// provider for its defaults instead of keeping provider-specific values here.
const providerWebDefaults: Record<string, Record<string, unknown>> = {
  InstagramDto: {
    collaborators: [],
    is_trial_reel: false,
  },
  TikTokDto: {
    comment: true,
    // The web composer persists this UI-state flag even though TikTokDto does
    // not model it; false matches the initial unchecked disclosure checkbox.
    disclose: false,
  },
};

@Injectable()
export class SettingsCommand implements TelegramBotCommandInterface {
  constructor(
    private _telegramBotService: TelegramBotService,
    private _integrationService: IntegrationService,
    private _integrationManager: IntegrationManager,
    private _refreshIntegrationService: RefreshIntegrationService
  ) {}
  name = 'settings';
  description = 'Ubah pengaturan akun di postingan';
  hidden = true;

  async run(context: TelegramBotContext) {
    const draft = await this._telegramBotService.getDraft(
      context.chatId,
      context.organization.id
    );
    const integrations = draft?.selected?.length
      ? (
          await this._integrationService.getIntegrationsList(
            context.organization.id
          )
        ).filter((p) => draft.selected.includes(p.id))
      : [];

    if (!integrations.length) {
      await telegramBotClient.sendMessage(
        context.chatId,
        'Kirim teks, foto, atau video untuk membuat postingan, lalu pilih akunnya. Setelah itu, kamu bisa mengubah pengaturan tiap akun.'
      );
      return;
    }

    await telegramBotClient.sendMessage(
      context.chatId,
      'Pilih akun yang pengaturannya mau kamu ubah:',
      {
        reply_markup: {
          inline_keyboard: integrations.slice(0, 90).map((p) => [
            {
              text: `${p.customName || p.name} (${providerName(
                this._integrationManager,
                p.providerIdentifier
              )})`,
              callback_data: `${this.name}:open:${p.id}`,
            },
          ]),
        },
      }
    );
  }

  async callback(
    context: TelegramBotContext,
    data: string,
    query: TelegramBot.CallbackQuery
  ) {
    const [action, version, index] = data.split(':');
    if (action === 'open') {
      return this.open(context, version);
    }

    const form = await this.load(context);
    if (!form || form.message !== query.message?.message_id) {
      return 'Formulir ini sudah tidak tersedia. Buka lagi pengaturannya dari postingan kamu.';
    }

    if (+version !== form.version) {
      return 'Formulir ini sudah berubah. Gunakan tombol di pesan yang paling baru.';
    }

    const channel = await this.channel(context, form.integration);
    if (action === 'done') {
      return this.done(context, channel, form);
    }

    if (
      (action === 'confirm' && form.view === 'cancel') ||
      (action === 'cancel' &&
        isEqual(form.settings, await this.saved(context, channel, form)))
    ) {
      return this.cancel(context, channel, form);
    }

    const notice = await this.change(
      context,
      channel,
      form,
      action,
      parseInt(index) || 0
    );
    await this.render(context, channel, form, notice);
  }

  async input(
    context: TelegramBotContext,
    message: TelegramBot.Message,
    state: Record<string, any>
  ) {
    const form = await this.load(context);
    if (!form || form.version !== state.version) {
      await this._telegramBotService.clearInput(context.chatId);
      await telegramBotClient.sendMessage(
        context.chatId,
        'Formulir ini sudah tidak tersedia. Buka lagi pengaturannya dari postingan kamu.'
      );
      return;
    }

    if (!message.text) {
      await telegramBotClient.sendMessage(
        context.chatId,
        'Kirim nilainya sebagai pesan teks. Contoh: 10 atau teks biasa, sesuai kolomnya. Ketik /cancel untuk batal.'
      );
      return;
    }

    const channel = await this.channel(context, form.integration);
    const { error, notice } = await this.write(
      context,
      channel,
      form,
      state.type,
      message.text
    );
    if (error) {
      await telegramBotClient.sendMessage(
        context.chatId,
        `${error}\nKetik /cancel untuk batal.`,
        { disable_web_page_preview: true }
      );
      return;
    }

    await this.render(context, channel, form, notice, true);
  }

  private async open(context: TelegramBotContext, id: string) {
    const draft = await this._telegramBotService.getDraft(
      context.chatId,
      context.organization.id
    );
    if (!draft) {
      throw new HttpException(
        'Postingan ini sudah tidak tersedia. Kirim postingan baru untuk mulai lagi.',
        400
      );
    }

    const channel = await this.channel(context, id);
    if (!draft.selected.includes(channel.integration.id)) {
      throw new HttpException(
        'Akun ini belum dipilih untuk postingan. Pilih dulu akunnya di postingan, lalu coba lagi.',
        400
      );
    }

    if (!channel.schema) {
      await telegramBotClient.sendMessage(
        context.chatId,
        `${channel.name} tidak butuh pengaturan tambahan. Kamu bisa kembali ke postingan.`,
        { reply_markup: { inline_keyboard: [[this.postButton()]] } }
      );
      return;
    }

    const previous = await this.load(context);
    if (previous?.message && previous.integration !== channel.integration.id) {
      throw new HttpException(
        'Selesaikan atau batalkan dulu pengaturan akun yang sedang terbuka, lalu coba lagi.',
        400
      );
    }

    if (previous?.message) {
      await telegramBotClient
        .editMessageReplyMarkup(
          { inline_keyboard: [] },
          { chat_id: context.chatId, message_id: previous.message }
        )
        .catch(() => {});
    }

    const settings = draft.settings?.[channel.integration.id];
    await this.render(context, channel, {
      organization: context.organization.id,
      integration: channel.integration.id,
      settings: this.withDefaults(
        channel,
        isPlainObject(settings) ? omit(cloneDeep(settings), '__type') : {}
      ),
      version: 0,
      path: [],
      page: 0,
      back: [],
    });
  }

  private async done(
    context: TelegramBotContext,
    channel: Channel,
    form: Form
  ) {
    const draft = await this._telegramBotService.getDraft(
      context.chatId,
      context.organization.id
    );
    await ioRedis.del(this.key(context));
    await this.clearInput(context);

    if (!draft) {
      await telegramBotClient
        .editMessageText(
          'Postingan ini sudah tidak tersedia. Kirim postingan baru untuk mulai lagi.',
          { chat_id: context.chatId, message_id: form.message }
        )
        .catch(() => {});
      return;
    }

    const errors = await this.errors(channel, form.settings);
    await this._telegramBotService.saveDraft(context.chatId, {
      ...draft,
      settings: {
        ...(draft.settings || {}),
        [form.integration]: form.settings,
      },
    });

    await telegramBotClient
      .editMessageText(
        errors.length
          ? [
              `Pengaturan ${channel.name} sudah disimpan, tetapi belum lengkap:`,
              ...this.errorList(errors, []),
              '',
              'Postingan belum bisa diterbitkan di akun ini sebelum semuanya diperbaiki. Ketuk tombol Perbaiki pengaturan untuk melanjutkan.',
            ].join('\n')
          : `Pengaturan ${channel.name} berhasil disimpan. Kamu bisa kembali ke postingan.`,
        {
          chat_id: context.chatId,
          message_id: form.message,
          disable_web_page_preview: true,
          reply_markup: {
            inline_keyboard: [
              [this.postButton()],
              ...(errors.length
                ? [
                    [
                      {
                        text: '⚙️ Perbaiki pengaturan',
                        callback_data: `${this.name}:open:${form.integration}`,
                      },
                    ],
                  ]
                : []),
            ],
          },
        }
      )
      .catch(() => {});
  }

  private async cancel(
    context: TelegramBotContext,
    channel: Channel,
    form: Form
  ) {
    await ioRedis.del(this.key(context));
    await this.clearInput(context);
    await telegramBotClient
      .editMessageText(
        `Pengaturan ${channel.name} tidak diubah. Kamu bisa kembali ke postingan.`,
        {
          chat_id: context.chatId,
          message_id: form.message,
          reply_markup: { inline_keyboard: [[this.postButton()]] },
        }
      )
      .catch(() => {});
  }

  private async change(
    context: TelegramBotContext,
    channel: Channel,
    form: Form,
    action: string,
    index: number
  ): Promise<string | void> {
    const schema = this.schemaAt(channel.schema, form.path);
    const kind = this.kind(schema);
    const value = this.valueAt(form, form.path);
    const key = this.keys(schema)[index];

    switch (action) {
      case 'page':
        if (form.view === 'options') {
          form.optionPage = index;
        } else {
          form.page = index;
        }
        return;
      case 'field':
        if (key !== undefined) {
          this.enter(channel, form, [...form.path, key]);
        }
        return;
      case 'toggle':
        if (key !== undefined) {
          set(
            form.settings,
            [...form.path, key],
            !get(form.settings, [...form.path, key])
          );
        }
        return;
      case 'item':
        if (Array.isArray(value) && index < value.length) {
          this.enter(channel, form, [...form.path, index]);
        }
        return;
      case 'set':
        if (kind === 'enum' && index < schema.enum.length) {
          set(form.settings, form.path, schema.enum[index]);
          this.leave(channel, form);
        }
        return;
      case 'clear':
        if (!form.path.length) {
          return;
        }

        unset(form.settings, form.path);
        if (kind !== 'object' && kind !== 'array') {
          this.leave(channel, form);
        }
        return;
      case 'add': {
        if (kind !== 'array') {
          return;
        }

        const list = Array.isArray(value) ? value : [];
        const element = this.element(schema);
        if (this.kind(element.schema) === 'enum') {
          const option = element.schema.enum[index];
          if (
            option !== undefined &&
            !list.some((p) => isEqual(element.unwrap(p), option))
          ) {
            set(form.settings, form.path, [...list, element.wrap(option)]);
          }
          return;
        }

        set(form.settings, form.path, [
          ...list,
          this.kind(element.schema) === 'array' ? [] : {},
        ]);
        this.enter(channel, form, [...form.path, list.length]);
        return;
      }
      case 'del':
        if (Array.isArray(value)) {
          value.splice(index, 1);
        }
        return;
      case 'rules':
      case 'json':
      case 'reset':
      case 'remove':
      case 'cancel':
        this.close(form);
        form.view = action;
        return;
      case 'confirm':
        if (form.view === 'reset') {
          form.settings = {};
          form.path = [];
          form.page = 0;
          form.back = [];
        }

        if (form.view === 'remove') {
          const item = this.item(channel, form.path);
          if (item) {
            get(form.settings, item.array)?.splice?.(item.index, 1);
            this.pop(form);
          }
        }

        this.close(form);
        return;
      case 'back':
        if (form.view) {
          this.close(form);
        } else {
          this.leave(channel, form);
        }
        return;
      case 'tool':
        if (!channel.tools[index]) {
          return;
        }

        this.close(form);
        form.tool = { index, data: {} };
        return this.next(context, channel, form);
      case 'skip': {
        const input =
          channel.tools[form.tool?.index]?.dataSchema?.[
            Object.keys(form.tool?.data || {}).length
          ];
        if (form.view !== 'tool' || !input) {
          return;
        }

        form.tool.data[input.key] = '';
        return this.next(context, channel, form);
      }
      case 'property': {
        const property = this.properties(
          form.options || [],
          this.target(schema),
          form.path.at(-1)
        )[index];
        if (form.view === 'options' && property) {
          form.property = property;
        }
        return;
      }
      case 'option':
        return this.pick(channel, form, index);
    }
  }

  private async write(
    context: TelegramBotContext,
    channel: Channel,
    form: Form,
    type: string,
    text: string
  ): Promise<{ error?: string; notice?: string }> {
    const schema = this.schemaAt(channel.schema, form.path);

    if (type === 'json') {
      let value: any;
      try {
        value = JSON.parse(text);
      } catch (err) {}

      if (!isPlainObject(value)) {
        return {
          error:
            'Itu bukan objek JSON yang valid. Kirim pengaturan dengan format seperti {"title": "Judul saya"}.',
        };
      }

      this.close(form);
      form.settings = omit(value, '__type');
      form.path = [];
      form.page = 0;
      form.back = [];
      return { notice: 'Pengaturan berhasil diganti.' };
    }

    if (type === 'tool') {
      const input =
        channel.tools[form.tool?.index]?.dataSchema?.[
          Object.keys(form.tool?.data || {}).length
        ];
      if (form.view !== 'tool' || !input) {
        this.close(form);
        return {};
      }

      form.tool.data[input.key] = this.unescape(text).trim();
      return { notice: (await this.next(context, channel, form)) || '' };
    }

    if (type === 'add') {
      const values = [];
      const element = this.element(schema);
      for (const line of this.unescape(text)
        .split('\n')
        .filter((p) => p.trim())) {
        const parsed = this.parse(line, element.schema);
        if (parsed.error) {
          return { error: parsed.error };
        }
        values.push(element.wrap(parsed.value));
      }

      const list = this.valueAt(form, form.path);
      const settings = cloneDeep(form.settings);
      set(settings, form.path, [
        ...(Array.isArray(list) ? list : []),
        ...values,
      ]);
      const errors = await this.check(channel, settings, form.path, true);
      if (errors.length) {
        return { error: [...errors, 'Coba kirim nilai lain.'].join('\n') };
      }

      form.settings = settings;
      return {};
    }

    const parsed = this.parse(this.unescape(text), schema);
    if (parsed.error) {
      return { error: parsed.error };
    }

    const settings = cloneDeep(form.settings);
    set(settings, form.path, parsed.value);
    const errors = await this.check(channel, settings, form.path, false);
    if (errors.length) {
      return { error: [...errors, 'Coba kirim nilai lain.'].join('\n') };
    }

    form.settings = settings;
    this.leave(channel, form);
    return {};
  }

  private parse(
    text: string,
    schema?: Schema
  ): { value?: any; error?: string } {
    const value = text.trim();
    switch (this.kind(schema)) {
      case 'string':
        return { value };
      case 'number': {
        const number = Number(value);
        if (!value || !Number.isFinite(number)) {
          return { error: 'Kirim angka, contoh: 10.' };
        }

        if (schema.type === 'integer' && !Number.isInteger(number)) {
          return { error: 'Kirim bilangan bulat, contoh: 10.' };
        }

        return { value: number };
      }
      case 'boolean':
        if (/^(yes|true)$/i.test(value)) {
          return { value: true };
        }

        if (/^(no|false)$/i.test(value)) {
          return { value: false };
        }

        return { error: 'Ketik yes untuk ya atau no untuk tidak.' };
      case 'enum': {
        const option = schema.enum.find((p) => String(p) === value);
        return option === undefined
          ? {
              error: `Kirim salah satu nilai ini persis seperti tertulis: ${schema.enum.join(
                ', '
              )}.`,
            }
          : { value: option };
      }
      default:
        try {
          return { value: JSON.parse(value) };
        } catch (err) {
          return { value };
        }
    }
  }

  private async check(
    channel: Channel,
    settings: Record<string, any>,
    path: Path,
    nested: boolean
  ) {
    const target = path.map(String);
    return uniq(
      (await this.errors(channel, settings))
        .filter((p) =>
          nested
            ? isEqual(p.path.slice(0, target.length), target)
            : isEqual(p.path, target)
        )
        .map((p) => (nested ? this.errorText(p, path) : p.message))
    );
  }

  private async errors(
    channel: Channel,
    settings: Record<string, any>
  ): Promise<FieldError[]> {
    let errors: ValidationError[] = [];
    try {
      errors = await validate(
        plainToInstance(channel.provider.dto, settings, {
          enableImplicitConversion: false,
        }) as object,
        { skipMissingProperties: false }
      );
    } catch (err) {
      return [
        {
          path: [],
          message:
            'Pengaturan belum bisa diperiksa. Coba kirim ulang nilainya.',
        },
      ];
    }

    const list: FieldError[] = [];
    const walk = (items: ValidationError[], path: string[]) => {
      for (const item of items || []) {
        const current = [...path, item.property];
        const messages = Object.values(item.constraints || {});
        if (messages.length) {
          const value = get(settings, current);
          list.push({
            path: current,
            message:
              value === undefined || value === null
                ? `${item.property} wajib diisi`
                : messages[0],
          });
        }
        walk(item.children, current);
      }
    };
    walk(errors, []);
    return list;
  }

  private async next(
    context: TelegramBotContext,
    channel: Channel,
    form: Form
  ): Promise<string | void> {
    const tool = channel.tools[form.tool.index];
    if (Object.keys(form.tool.data).length < (tool.dataSchema || []).length) {
      form.view = 'tool';
      return;
    }

    const schema = this.schemaAt(channel.schema, form.path);
    const target = this.target(schema);
    await telegramBotClient
      .sendChatAction(context.chatId, 'typing')
      .catch(() => {});

    let output: any;
    try {
      output = await this.trigger(
        context,
        channel,
        tool.methodName,
        form.tool.data
      );
    } catch (err) {
      this.close(form);
      return `Pilihan tidak bisa dimuat: ${this.line(
        (err instanceof Error && err.message) ||
          'terjadi kesalahan tak terduga',
        300
      )}. Kamu tetap bisa mengisi nilainya sendiri.`;
    }

    const options = (
      Array.isArray(output)
        ? output
        : isPlainObject(output)
        ? Object.values(output).filter(Array.isArray).flat()
        : []
    )
      .filter((item) => this.compatible(item, target))
      .slice(0, 100)
      .map((item) => ({ label: this.label(item), item }));

    if (!options.length) {
      this.close(form);
      return `"${tool.description}" tidak punya pilihan untuk kolom ini. Kamu tetap bisa mengisi nilainya sendiri.`;
    }

    form.view = 'options';
    form.options = options;
    form.optionPage = 0;
    form.property = this.properties(
      options,
      target,
      this.optionKey(schema, form.path)
    )[0];
  }

  private async trigger(
    context: TelegramBotContext,
    channel: Channel,
    methodName: string,
    data: Record<string, string>
  ) {
    const { integration, provider } = channel;
    if (
      !channel.tools.some((p) => p.methodName === methodName) ||
      // @ts-ignore
      !provider[methodName]
    ) {
      throw new Error('daftar pilihan ini sudah tidak tersedia');
    }

    let refreshed = false;
    while (true) {
      try {
        // @ts-ignore
        return await provider[methodName](
          integration.token,
          data,
          integration.internalId,
          integration
        );
      } catch (err) {
        if (err instanceof RefreshToken && !refreshed) {
          refreshed = true;
          const refresh = await this._refreshIntegrationService.refresh(
            integration
          );

          if (!refresh) {
            await this._integrationService.disconnectChannel(
              context.organization.id,
              integration
            );
            throw new Error(
              'akun ini terputus karena aksesnya kedaluwarsa; hubungkan ulang di Postiz'
            );
          }

          if (refresh.accessToken) {
            integration.token = refresh.accessToken;

            if (provider.refreshWait) {
              await timer(10000);
            }

            continue;
          }
        }

        if (err instanceof RefreshToken) {
          throw new Error(
            'layanan menolak akses akun ini; hubungkan ulang di Postiz'
          );
        }

        throw new Error(
          `layanan gagal dihubungi (${
            err instanceof Error && err.message
              ? err.message
              : 'terjadi kesalahan tak terduga'
          })`
        );
      }
    }
  }

  private pick(channel: Channel, form: Form, index: number): string | void {
    const schema = this.schemaAt(channel.schema, form.path);
    const kind = this.kind(schema);
    const option = form.options?.[index];
    if (form.view !== 'options' || !option) {
      return;
    }

    const picked = this.toValue(
      option.item,
      this.target(schema),
      form.property
    );
    if (picked === undefined) {
      return 'Pilihan ini tidak bisa dipakai untuk kolom ini. Pilih opsi lain atau isi nilainya sendiri.';
    }

    const value = this.valueAt(form, form.path);
    if (kind === 'array') {
      const list = Array.isArray(value) ? value : [];
      const item = this.element(schema).wrap(picked);
      set(
        form.settings,
        form.path,
        list.some((p) => isEqual(p, item))
          ? list.filter((p) => !isEqual(p, item))
          : [...list, item]
      );
      return;
    }

    this.close(form);
    if (kind === 'object') {
      set(form.settings, form.path, {
        ...(isPlainObject(value) ? value : {}),
        ...picked,
      });
      return;
    }

    set(form.settings, form.path, picked);
    this.leave(channel, form);
  }

  private async render(
    context: TelegramBotContext,
    channel: Channel,
    form: Form,
    notice?: string | void,
    send = false
  ) {
    form.version += 1;
    const view = this.view(
      channel,
      form,
      await this.errors(channel, form.settings)
    );
    const text = [...(notice ? [notice, ''] : []), ...view.text].join('\n');
    const options = {
      disable_web_page_preview: true,
      reply_markup: { inline_keyboard: view.keyboard },
    };

    const edited =
      !!form.message &&
      !send &&
      (await telegramBotClient
        .editMessageText(this.short(text, 4000), {
          chat_id: context.chatId,
          message_id: form.message,
          ...options,
        })
        .then(
          () => true,
          (err) => /not modified/i.test(err?.message || '')
        ));

    if (!edited) {
      if (form.message) {
        await telegramBotClient
          .editMessageReplyMarkup(
            { inline_keyboard: [] },
            { chat_id: context.chatId, message_id: form.message }
          )
          .catch(() => {});
      }
      form.message = (
        await telegramBotClient.sendMessage(
          context.chatId,
          this.short(text, 4000),
          options
        )
      ).message_id;
    }

    if (view.input) {
      await this._telegramBotService.setInput(context.chatId, this.name, {
        version: form.version,
        type: view.input,
      });
    } else {
      await this.clearInput(context);
    }

    await this.save(context, form);
  }

  private view(channel: Channel, form: Form, errors: FieldError[]): View {
    const schema = this.schemaAt(channel.schema, form.path) || {};
    const kind = this.kind(schema);
    const title = this.title(channel, form.path);
    const back = this.button(form, '🔙 Kembali', 'back');

    switch (form.view) {
      case 'rules':
        return { text: [title, '', channel.rules], keyboard: [[back]] };
      case 'json': {
        const json = JSON.stringify(form.settings, null, 1);
        return {
          text: [
            `Pengaturan ${channel.name} > JSON`,
            '',
            'Kirim semua pengaturan sebagai objek JSON. Ini akan menggantikan pengaturan saat ini. Contoh: {"title": "Judul saya"}. Ketik /cancel untuk batal.',
            '',
            json.length > 3000
              ? 'Pengaturan saat ini terlalu panjang untuk ditampilkan di sini. Kamu tetap bisa menggantinya dengan JSON baru.'
              : `Pengaturan saat ini:\n${json}`,
          ],
          keyboard: [[back]],
          input: 'json',
        };
      }
      case 'reset':
        return {
          text: [title, '', 'Hapus semua pengaturan akun ini?'],
          keyboard: [[this.button(form, '🗑 Ya, hapus semua', 'confirm'), back]],
        };
      case 'remove':
        return {
          text: [title, '', 'Hapus item ini?'],
          keyboard: [[this.button(form, '🗑 Ya, hapus', 'confirm'), back]],
        };
      case 'cancel':
        return {
          text: [title, '', 'Buang perubahan pengaturan?'],
          keyboard: [[this.button(form, '❌ Ya, buang', 'confirm'), back]],
        };
      case 'tool': {
        const tool = channel.tools[form.tool.index];
        const input = tool.dataSchema[Object.keys(form.tool.data).length];
        return {
          text: [
            title,
            '',
            `Memuat pilihan: ${tool.description}`,
            input.description || input.key,
            'Ketik jawabannya lalu kirim. Contoh: kalau diminta kata kunci, ketik "kucing lucu". Kalau boleh kosong, ketuk tombol Kosongkan. Ketik /cancel untuk batal.',
          ],
          keyboard: [[this.button(form, '⏭️ Kosongkan', 'skip'), back]],
          input: 'tool',
        };
      }
      case 'options':
        return this.optionsView(channel, form, schema, title);
    }

    if (kind === 'object') {
      return this.objectView(channel, form, errors, schema, title);
    }

    if (kind === 'array') {
      return this.arrayView(channel, form, errors, schema, title);
    }

    const value = this.valueAt(form, form.path);
    return {
      text: [
        title,
        ...(schema.description ? [schema.description] : []),
        ...(this.isRequiredAt(channel, form.path) ? ['Wajib diisi.'] : []),
        ...this.constraints(schema),
        `Nilai saat ini: ${this.display(value, 1000)}`,
        '',
        kind === 'enum'
          ? 'Pilih salah satu nilai di bawah.'
          : `Kirim nilai barunya sebagai pesan teks. Contoh: ${this.example(
              schema
            )}. Tulis \\/ untuk nilai yang diawali /. Ketik /cancel untuk batal.`,
        ...this.errorLines(errors, form.path),
      ],
      keyboard: [
        ...(kind === 'enum'
          ? chunk(
              schema.enum
                .slice(0, 60)
                .map((option, index) =>
                  this.button(
                    form,
                    `${isEqual(option, value) ? '[x] ' : ''}${option}`,
                    'set',
                    index
                  )
                ),
              3
            )
          : []),
        ...this.toolButtons(channel, form),
        [this.button(form, '🗑 Kosongkan', 'clear'), back],
      ],
      input: kind === 'enum' ? undefined : 'value',
    };
  }

  private objectView(
    channel: Channel,
    form: Form,
    errors: FieldError[],
    schema: Schema,
    title: string
  ): View {
    const value = this.valueAt(form, form.path);
    const keys = this.keys(schema);
    const { page, pages, shown } = this.paginate(keys, form.page);
    const top = !form.path.length;
    const item = this.item(channel, form.path);
    const rules = this.line(channel.rules, 100000);
    const required = (key: string) => (this.isRequired(schema, key) ? '*' : '');

    return {
      text: [
        title,
        ...(top && rules ? [`Aturan: ${this.line(rules, 300)}`] : []),
        ...(!top && schema.description ? [schema.description] : []),
        ...(!item && this.isRequiredAt(channel, form.path)
          ? ['Wajib diisi.']
          : []),
        '',
        ...(keys.length
          ? shown.flatMap(({ value: key, index }) => [
              `${index + 1}. ${key}${required(key)}: ${this.display(
                value?.[key],
                80
              )}`,
              ...(schema.properties[key].description
                ? [`   ${this.line(schema.properties[key].description, 120)}`]
                : []),
            ])
          : [
              'Tidak ada yang perlu diisi di sini. Ketuk Kembali untuk lanjut.',
            ]),
        ...(pages > 1 ? [`Halaman ${page + 1} dari ${pages}`] : []),
        '',
        `${
          keys.some((key) => this.isRequired(schema, key))
            ? '* wajib diisi. '
            : ''
        }Ketuk kolom untuk mengubahnya.`,
        ...this.errorLines(errors, form.path),
      ],
      keyboard: [
        ...shown.map(({ value: key, index }) => [
          this.kind(schema.properties[key]) === 'boolean'
            ? this.button(
                form,
                `${value?.[key] ? '[x]' : '[ ]'} ${key}${required(key)}`,
                'toggle',
                index
              )
            : this.button(
                form,
                `${key}${required(key)}: ${this.display(value?.[key], 30)}`,
                'field',
                index
              ),
        ]),
        ...this.pager(form, page, pages),
        ...(top
          ? [
              [
                this.button(form, '⚙️ Tempel JSON', 'json'),
                this.button(form, '🗑 Hapus semua', 'reset'),
              ],
              ...(rules.length > 300
                ? [[this.button(form, '📜 Aturan lengkap', 'rules')]]
                : []),
              [
                this.button(form, '✅ Selesai', 'done'),
                this.button(form, '❌ Batal', 'cancel'),
              ],
            ]
          : [
              ...this.toolButtons(channel, form),
              [
                item
                  ? this.button(form, '🗑 Hapus item', 'remove')
                  : this.button(form, '🗑 Kosongkan', 'clear'),
                this.button(form, '🔙 Kembali', 'back'),
              ],
            ]),
      ],
    };
  }

  private arrayView(
    channel: Channel,
    form: Form,
    errors: FieldError[],
    schema: Schema,
    title: string
  ): View {
    const value = this.valueAt(form, form.path);
    const list: any[] = Array.isArray(value) ? value : [];
    const element = this.element(schema);
    const items = this.kind(element.schema);
    const nested = items === 'object' || items === 'array';
    const { page, pages, shown } = this.paginate(list, form.page);

    return {
      text: [
        title,
        ...(schema.description ? [schema.description] : []),
        ...(this.isRequiredAt(channel, form.path) ? ['Wajib diisi.'] : []),
        ...this.constraints(schema),
        '',
        ...(list.length
          ? shown.map(
              ({ value: item, index }) =>
                `${index + 1}. ${this.display(element.unwrap(item), 100)}`
            )
          : ['(belum ada item)']),
        ...(pages > 1 ? [`Halaman ${page + 1} dari ${pages}`] : []),
        '',
        nested
          ? 'Ketuk item untuk mengubahnya, atau tambahkan item baru.'
          : items === 'enum'
          ? 'Ketuk nilai untuk menambahkannya, atau ketuk item untuk menghapusnya.'
          : `Kirim nilai untuk menambahkannya. Contoh: ${this.example(
              element.schema
            )}. Kirim satu nilai per baris untuk menambah beberapa sekaligus, atau ketuk item untuk menghapusnya. Tulis \\/ untuk nilai yang diawali /. Ketik /cancel untuk batal.`,
        ...this.errorLines(errors, form.path),
      ],
      keyboard: [
        ...shown.map(({ value: item, index }) => [
          nested
            ? this.button(
                form,
                `${index + 1}. ${this.display(item, 40)}`,
                'item',
                index
              )
            : this.button(
                form,
                `🗑 Hapus ${index + 1}: ${this.display(
                  element.unwrap(item),
                  30
                )}`,
                'del',
                index
              ),
        ]),
        ...this.pager(form, page, pages),
        ...(items === 'enum'
          ? chunk(
              element.schema.enum
                .slice(0, 60)
                .map((option, index) => ({ option, index }))
                .filter(
                  ({ option }) =>
                    !list.some((p) => isEqual(element.unwrap(p), option))
                )
                .map(({ option, index }) =>
                  this.button(form, `➕ ${option}`, 'add', index)
                ),
              3
            )
          : []),
        ...(nested ? [[this.button(form, '➕ Tambah item', 'add')]] : []),
        ...this.toolButtons(channel, form),
        [
          this.button(form, '🗑 Kosongkan', 'clear'),
          this.button(form, '🔙 Kembali', 'back'),
        ],
      ],
      input: nested || items === 'enum' ? undefined : 'add',
    };
  }

  private optionsView(
    channel: Channel,
    form: Form,
    schema: Schema,
    title: string
  ): View {
    const kind = this.kind(schema);
    const target = this.target(schema);
    const element = this.element(schema);
    const value = this.valueAt(form, form.path);
    const options = form.options || [];
    const properties = this.properties(
      options,
      target,
      this.optionKey(schema, form.path)
    );
    const { page, pages, shown } = this.paginate(options, form.optionPage);

    return {
      text: [
        title,
        '',
        `Pilihan dari "${channel.tools[form.tool?.index]?.description}"${
          pages > 1 ? ` (halaman ${page + 1} dari ${pages})` : ''
        }:`,
        kind === 'array'
          ? 'Ketuk pilihan untuk menambahkannya; ketuk lagi untuk menghapusnya.'
          : 'Ketuk pilihan untuk menyimpannya.',
        ...(properties.length > 1
          ? [
              `Yang disimpan adalah ${form.property} dari pilihan. Kalau mau menyimpan bagian lain, ketuk tombol Simpan di bawah.`,
            ]
          : []),
      ],
      keyboard: [
        ...shown.map(({ value: option, index }) => {
          const picked = this.toValue(option.item, target, form.property);
          const saved =
            picked === undefined || typeof picked === 'object'
              ? ''
              : String(picked);
          const added =
            kind === 'array' &&
            Array.isArray(value) &&
            value.some((p) => isEqual(p, element.wrap(picked)));
          return [
            this.button(
              form,
              `${added ? '[x] ' : ''}${option.label}${
                saved && saved !== option.label ? ` (${saved})` : ''
              }`,
              'option',
              index
            ),
          ];
        }),
        ...this.pager(form, page, pages),
        ...(properties.length > 1
          ? [
              properties.map((property, index) =>
                this.button(
                  form,
                  `${
                    property === form.property ? '[x] ' : ''
                  }Simpan ${property}`,
                  'property',
                  index
                )
              ),
            ]
          : []),
        [this.button(form, '🔙 Kembali', 'back')],
      ],
    };
  }

  private paginate<T>(list: T[], page = 0) {
    const pages = Math.max(1, Math.ceil(list.length / pageSize));
    const current = Math.min(Math.max(page, 0), pages - 1);
    return {
      page: current,
      pages,
      shown: list
        .slice(current * pageSize, (current + 1) * pageSize)
        .map((value, index) => ({ value, index: current * pageSize + index })),
    };
  }

  private toolButtons(channel: Channel, form: Form) {
    return channel.tools.map((tool, index) => [
      this.button(form, `🔍 Pilihan: ${tool.description}`, 'tool', index),
    ]);
  }

  private pager(form: Form, page: number, pages: number) {
    return pages > 1
      ? [
          [
            ...(page > 0
              ? [this.button(form, '🔙 Sebelumnya', 'page', page - 1)]
              : []),
            ...(page < pages - 1
              ? [this.button(form, '➡️ Berikutnya', 'page', page + 1)]
              : []),
          ],
        ]
      : [];
  }

  private button(
    form: Form,
    text: string,
    action: string,
    index?: number
  ): TelegramBot.InlineKeyboardButton {
    return {
      text: this.line(text, 60),
      callback_data: [
        this.name,
        action,
        form.version,
        ...(index === undefined ? [] : [index]),
      ].join(':'),
    };
  }

  private postButton(): TelegramBot.InlineKeyboardButton {
    return { text: '🔙 Kembali ke postingan', callback_data: 'post:show' };
  }

  private enter(channel: Channel, form: Form, path: Path) {
    let target = path;
    let schema = this.schemaAt(channel.schema, target);
    while (
      this.kind(schema) === 'object' &&
      this.keys(schema).length === 1 &&
      this.kind(schema.properties[this.keys(schema)[0]]) === 'object'
    ) {
      const key = this.keys(schema)[0];
      if (
        isPlainObject(get(form.settings, target)) &&
        get(form.settings, [...target, key]) === undefined
      ) {
        set(form.settings, [...target, key], {});
      }
      target = [...target, key];
      schema = schema.properties[key];
    }

    this.close(form);
    form.back.push({ path: form.path, page: form.page });
    form.path = target;
    form.page = 0;
  }

  private leave(channel: Channel, form: Form) {
    const item = this.item(channel, form.path);
    if (item && this.empty(get(form.settings, [...item.array, item.index]))) {
      get(form.settings, item.array)?.splice?.(item.index, 1);
    }

    this.pop(form);
  }

  private pop(form: Form) {
    const previous = form.back.pop();
    this.close(form);
    form.path = previous?.path || [];
    form.page = previous?.page || 0;
  }

  private close(form: Form) {
    delete form.view;
    delete form.tool;
    delete form.options;
    delete form.optionPage;
    delete form.property;
  }

  private item(channel: Channel, path: Path) {
    const index = findLastIndex(path, (p) => typeof p === 'number');
    if (index < 0) {
      return undefined;
    }

    for (let i = index + 1; i < path.length; i++) {
      if (
        this.keys(this.schemaAt(channel.schema, path.slice(0, i))).length !== 1
      ) {
        return undefined;
      }
    }

    return { array: path.slice(0, index), index: path[index] as number };
  }

  private empty(value: any): boolean {
    return (
      value === undefined ||
      value === null ||
      value === '' ||
      (isPlainObject(value) && Object.values(value).every((p) => this.empty(p)))
    );
  }

  private async saved(
    context: TelegramBotContext,
    channel: Channel,
    form: Form
  ) {
    const settings = (
      await this._telegramBotService.getDraft(
        context.chatId,
        context.organization.id
      )
    )?.settings?.[form.integration];
    return this.withDefaults(
      channel,
      isPlainObject(settings) ? omit(settings, '__type') : {}
    );
  }

  private withDefaults(channel: Channel, settings: Record<string, any>) {
    const values = providerSettingsDefaults(channel.provider, settings);
    const overrides = providerWebDefaults[channel.provider?.dto?.name] || {};
    for (const [key, value] of Object.entries(overrides)) {
      if (get(settings, key) === undefined) {
        set(values, key, cloneDeep(value));
      }
    }

    return values;
  }

  private schemaAt(schema: Schema | undefined, path: Path) {
    return path.reduce<Schema | undefined>(
      (current, key) =>
        typeof key === 'number' ? current?.items : current?.properties?.[key],
      schema
    );
  }

  private element(schema?: Schema) {
    const leaf = this.leaf(schema?.items);
    return {
      schema: leaf ? this.schemaAt(schema.items, leaf) : schema?.items,
      wrap: (value: any) => (leaf ? set({}, leaf, value) : value),
      unwrap: (value: any) => (leaf ? get(value, leaf) : value),
    };
  }

  private leaf(schema?: Schema): Path | undefined {
    const [key, ...others] = this.keys(schema);
    if (this.kind(schema) !== 'object' || key === undefined || others.length) {
      return undefined;
    }

    const kind = this.kind(schema.properties[key]);
    if (kind === 'object') {
      const rest = this.leaf(schema.properties[key]);
      return rest && [key, ...rest];
    }

    return ['string', 'number', 'enum', 'any'].includes(kind)
      ? [key]
      : undefined;
  }

  private target(schema?: Schema) {
    return this.kind(schema) === 'array' ? this.element(schema).schema : schema;
  }

  private optionKey(schema: Schema | undefined, path: Path) {
    const leaf =
      this.kind(schema) === 'array' ? this.leaf(schema?.items) : undefined;
    return leaf?.at(-1) ?? path.at(-1);
  }

  private valueAt(form: Form, path: Path) {
    return path.length ? get(form.settings, path) : form.settings;
  }

  private keys(schema?: Schema) {
    return Object.keys(schema?.properties || {});
  }

  private kind(schema?: Schema) {
    if (schema?.enum?.length) {
      return 'enum';
    }

    if (schema?.type === 'boolean') {
      return 'boolean';
    }

    if (schema?.type === 'number' || schema?.type === 'integer') {
      return 'number';
    }

    if (schema?.type === 'string') {
      return 'string';
    }

    if (schema?.type === 'array' || schema?.items) {
      return 'array';
    }

    if (schema?.type === 'object' || schema?.properties) {
      return 'object';
    }

    return 'any';
  }

  private isRequired(schema: Schema | undefined, key: string) {
    return !!schema?.required?.includes(key);
  }

  private isRequiredAt(channel: Channel, path: Path) {
    const key = path.at(-1);
    return (
      typeof key === 'string' &&
      this.isRequired(this.schemaAt(channel.schema, path.slice(0, -1)), key)
    );
  }

  private compatible(item: any, target?: Schema) {
    switch (this.kind(target)) {
      case 'object':
        return (
          isPlainObject(item) &&
          this.keys(target).some(
            (key) => item[key] !== undefined && item[key] !== null
          )
        );
      case 'enum':
        return this.coerce(item, target) !== undefined;
      case 'boolean':
      case 'array':
        return false;
      default:
        return isPlainObject(item)
          ? Object.values(item).some((p) =>
              ['string', 'number'].includes(typeof p)
            )
          : ['string', 'number'].includes(typeof item);
    }
  }

  private properties(
    options: { item: any }[],
    target: Schema | undefined,
    key: string | number | undefined
  ) {
    if (!['string', 'number', 'any'].includes(this.kind(target))) {
      return [];
    }

    const wantsId = /\bid\b/i.test(
      `${String(key || '')} ${target?.description || ''}`
    );
    const order = wantsId
      ? [String(key), 'id', 'value', 'name', 'label', 'title']
      : [String(key), 'value', 'name', 'label', 'title', 'id'];
    return sortBy(
      uniq(
        options.flatMap(({ item }) =>
          isPlainObject(item)
            ? Object.keys(item).filter((p) =>
                ['string', 'number'].includes(typeof item[p])
              )
            : []
        )
      ).filter((p) =>
        options.some(
          ({ item }) =>
            isPlainObject(item) && this.coerce(item[p], target) !== undefined
        )
      ),
      (p) => (order.includes(p) ? order.indexOf(p) : order.length)
    ).slice(0, 3);
  }

  private toValue(item: any, target: Schema | undefined, property?: string) {
    if (this.kind(target) === 'object') {
      const value = this.keys(target).reduce((all, key) => {
        const current = isPlainObject(item)
          ? this.coerce(item[key], target.properties[key])
          : undefined;
        return current === undefined ? all : { ...all, [key]: current };
      }, {} as Record<string, any>);
      return Object.keys(value).length ? value : undefined;
    }

    return this.coerce(isPlainObject(item) ? item[property] : item, target);
  }

  private coerce(value: any, schema?: Schema) {
    if (value === undefined || value === null) {
      return undefined;
    }

    switch (this.kind(schema)) {
      case 'string':
        return ['string', 'number'].includes(typeof value)
          ? String(value)
          : undefined;
      case 'number':
        return ['string', 'number'].includes(typeof value) &&
          String(value).trim() &&
          Number.isFinite(Number(value))
          ? Number(value)
          : undefined;
      case 'boolean':
        return typeof value === 'boolean' ? value : undefined;
      case 'enum':
        return schema.enum.find((p) => String(p) === String(value));
      case 'object':
        return isPlainObject(value) ? value : undefined;
      case 'array':
        return Array.isArray(value) ? value : undefined;
      default:
        return value;
    }
  }

  private label(item: any) {
    if (!isPlainObject(item)) {
      return this.line(String(item), 50);
    }

    const value = ['name', 'title', 'label', 'value', 'id']
      .map((key) => item[key])
      .find((p) => ['string', 'number'].includes(typeof p) && String(p).trim());
    return this.line(
      value === undefined ? JSON.stringify(item) : String(value),
      50
    );
  }

  private example(schema?: Schema) {
    if (schema?.format === 'url') {
      return 'https://contoh.com';
    }

    if (this.kind(schema) === 'number') {
      return '10';
    }

    if (this.kind(schema) === 'boolean') {
      return 'yes';
    }

    if (this.kind(schema) === 'any') {
      return '{"warna":"biru"}';
    }

    return 'Halo';
  }

  private constraints(schema: Schema) {
    const between = (
      min: number | undefined,
      max: number | undefined,
      unit: string
    ) => {
      const count = (value: number) => (unit ? `${value} ${unit}` : `${value}`);
      return min !== undefined && max !== undefined
        ? `Antara ${min} sampai ${count(max)}.`
        : min !== undefined
        ? `Minimal ${count(min)}.`
        : max !== undefined
        ? `Maksimal ${count(max)}.`
        : '';
    };

    return [
      this.kind(schema) === 'any'
        ? 'Bisa diisi teks, angka, true atau false, atau JSON.'
        : '',
      this.kind(schema) === 'number'
        ? `Harus berupa angka${
            schema.type === 'integer' ? ' bulat' : ''
          }. ${between(schema.minimum, schema.maximum, '')}`.trim()
        : '',
      between(schema.minLength, schema.maxLength, 'karakter'),
      between(schema.minItems, schema.maxItems, 'item'),
      schema.format === 'url' ? 'Harus berupa URL.' : '',
      schema.pattern ? `Format: ${this.line(schema.pattern, 200)}` : '',
    ].filter(Boolean);
  }

  private display(value: any, max: number): string {
    if (value === undefined || value === null) {
      return '(belum diisi)';
    }

    if (typeof value !== 'object') {
      return this.line(this.leaves(value).join(''), max) || '(kosong)';
    }

    const leaves = this.leaves(value);
    return this.line(
      leaves.length
        ? leaves.join(', ')
        : Array.isArray(value)
        ? '(belum ada item)'
        : '(kosong)',
      max
    );
  }

  private leaves(value: any): string[] {
    if (value === undefined || value === null || value === '') {
      return [];
    }

    if (typeof value === 'boolean') {
      return [value ? 'ya' : 'tidak'];
    }

    if (typeof value !== 'object') {
      return [String(value)];
    }

    return Object.values(value).flatMap((p) => this.leaves(p));
  }

  private title(channel: Channel, path: Path) {
    return [`Pengaturan ${channel.name}`, ...this.crumbs(path)].join(' > ');
  }

  private crumbs(path: Path) {
    return path.reduce<string[]>(
      (all, key) =>
        typeof key === 'number'
          ? [...all.slice(0, -1), `${all.at(-1) || 'item'} ${key + 1}`]
          : [...all, key],
      []
    );
  }

  private errorLines(errors: FieldError[], path: Path) {
    const lines = this.errorList(errors, path);
    return lines.length ? ['', 'Masih perlu diperbaiki:', ...lines] : [];
  }

  private errorList(errors: FieldError[], path: Path) {
    const prefix = path.map(String);
    const lines = uniq(
      errors
        .filter((p) => isEqual(p.path.slice(0, prefix.length), prefix))
        .map((p) => `- ${this.errorText(p, path)}`)
    );

    return [
      ...lines.slice(0, 8),
      ...(lines.length > 8 ? [`dan ${lines.length - 8} lainnya`] : []),
    ];
  }

  private errorText(error: FieldError, path: Path) {
    const property = error.path.at(-1) || '';
    const parents = this.crumbs(
      error.path.slice(path.length, -1).map((p) => (/^\d+$/.test(p) ? +p : p))
    );
    const text = translateError(
      error.message.toLowerCase().startsWith(property.toLowerCase())
        ? error.message
        : `${property}: ${error.message}`
    );
    return [...parents, text].join(' > ');
  }

  private unescape(text: string) {
    return text.replace(/^\\(?=\/)/gm, '');
  }

  private line(text: string, max: number) {
    return this.short(
      String(text || '')
        .replace(/\s+/g, ' ')
        .trim(),
      max
    );
  }

  private short(text: string, max: number) {
    return text.length > max ? `${text.slice(0, max - 3)}...` : text;
  }

  private async clearInput(context: TelegramBotContext) {
    if (
      (await this._telegramBotService.getInput(context.chatId))?.command ===
      this.name
    ) {
      await this._telegramBotService.clearInput(context.chatId);
    }
  }

  private key(context: TelegramBotContext) {
    return `telegramBotSettings:${context.chatId}`;
  }

  private async load(context: TelegramBotContext) {
    const form = JSON.parse(
      (await ioRedis.get(this.key(context))) || 'null'
    ) as Form | null;
    return form?.organization === context.organization.id ? form : null;
  }

  private save(context: TelegramBotContext, form: Form) {
    return ioRedis.set(this.key(context), JSON.stringify(form), 'EX', 86400);
  }

  private async channel(
    context: TelegramBotContext,
    id: string
  ): Promise<Channel> {
    const integration =
      id &&
      (await this._integrationService.getIntegrationById(
        context.organization.id,
        id
      ));
    if (!integration || integration.deletedAt) {
      throw new HttpException(
        'Akun ini sudah tidak ada. Hubungkan ulang atau pilih akun lain.',
        400
      );
    }

    const provider = this._integrationManager.getSocialIntegration(
      integration.providerIdentifier
    );

    return {
      integration,
      provider,
      name: `${integration.customName || integration.name} (${providerName(
        this._integrationManager,
        integration.providerIdentifier
      )})`,
      schema: provider?.dto
        ? (getValidationSchemas()[provider.dto.name] as Schema)
        : undefined,
      rules:
        this._integrationManager.getAllRulesDescription()[
          integration.providerIdentifier
        ] || '',
      tools:
        this._integrationManager.getAllTools()[
          integration.providerIdentifier
        ] || [],
    };
  }
}
