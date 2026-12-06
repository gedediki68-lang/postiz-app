import { HttpException, Injectable } from '@nestjs/common';
import TelegramBot from 'node-telegram-bot-api';
import { Readable } from 'stream';
import { chunk, get, has, lowerCase, set, unset, upperFirst } from 'lodash';
import { telegramBotClient } from '@gitroom/nestjs-libraries/telegram-bot/telegram.bot.client';
import { translateError } from '@gitroom/nestjs-libraries/telegram-bot/telegram.bot.errors';
import {
  TelegramBotCommandInterface,
  TelegramBotContext,
} from '@gitroom/nestjs-libraries/telegram-bot/telegram.bot.command.interface';
import { MediaService } from '@gitroom/nestjs-libraries/database/prisma/media/media.service';
import { TelegramBotService } from '@gitroom/nestjs-libraries/database/prisma/telegram-bot/telegram-bot.service';
import { getValidationSchemas } from '@gitroom/nestjs-libraries/chat/validation.schemas.helper';

type VideoState = {
  type?: string;
  output?: 'vertical' | 'horizontal';
  prompt?: string;
  params: Record<string, any>;
  names: Record<string, string>;
  key?: string;
  path?: string[];
  required?: boolean;
  kind?: 'text' | 'number' | 'choice' | 'media' | 'json';
  schemaType?: string;
  example?: string;
  mediaType?: 'array' | 'object';
  options?: { id: any; name: string }[];
  media?: { id: string; path: string }[];
  min?: number;
  max?: number;
  message?: number;
};

type VideoSchema = {
  schemas: Record<string, any>;
  properties: Record<string, any>;
  required: string[];
};

type VideoQuestion = {
  path: string[];
  key: string;
  label: string;
  property: any;
  required: boolean;
  media?: 'array' | 'object';
};

@Injectable()
export class VideoCommand implements TelegramBotCommandInterface {
  constructor(
    private _mediaService: MediaService,
    private _telegramBotService: TelegramBotService
  ) {}
  name = 'video';
  description = 'Buat video dengan AI';

  async run(context: TelegramBotContext, text: string) {
    const videos = this._mediaService.getVideoOptions();
    if (!videos.length) {
      await telegramBotClient.sendMessage(
        context.chatId,
        'Maaf, fitur buat video dengan AI belum tersedia di server ini.'
      );
      return;
    }

    const state: VideoState = {
      params: {},
      names: {},
      ...(text ? { prompt: text } : {}),
    };
    if (videos.length > 1) {
      await this.step(context, state);
      return;
    }

    await this.select(context, state, videos[0].identifier);
  }

  async input(
    context: TelegramBotContext,
    message: TelegramBot.Message,
    state: Record<string, any>
  ) {
    const video = state as VideoState;
    if (video.kind === 'media') {
      return this.photo(context, message, video);
    }

    if (!['text', 'number', 'json'].includes(video.kind)) {
      await telegramBotClient.sendMessage(
        context.chatId,
        'Lanjutkan dengan mengetuk tombol di atas ya, atau ketik /cancel untuk batal.'
      );
      return;
    }

    const text = (message.text || '').trim();
    let value: any = video.kind === 'number' ? Number(text) : text;
    if (video.kind === 'json' && text) {
      try {
        value = JSON.parse(text);
      } catch (err) {
        await telegramBotClient.sendMessage(
          context.chatId,
          `Format JSON-nya belum benar. Contoh: ${
            video.example || '{}'
          }. Coba kirim lagi ya, atau ketik /cancel untuk batal.`
        );
        return;
      }

      if (
        (video.schemaType === 'array' && !Array.isArray(value)) ||
        (video.schemaType === 'object' &&
          (Array.isArray(value) || !value || typeof value !== 'object'))
      ) {
        await telegramBotClient.sendMessage(
          context.chatId,
          `Jawabannya harus berupa ${
            video.schemaType === 'array' ? 'daftar' : 'objek'
          } JSON. Contoh: ${
            video.example || '{}'
          }. Coba kirim lagi ya, atau ketik /cancel untuk batal.`
        );
        return;
      }
    }

    if (!text || (video.kind === 'number' && !Number.isFinite(value))) {
      await telegramBotClient.sendMessage(
        context.chatId,
        video.kind === 'number'
          ? 'Ketik jawabannya berupa angka ya, contoh: 5. Atau ketik /cancel untuk batal.'
          : 'Ketik jawabannya sebagai pesan teks ya. Atau ketik /cancel untuk batal.'
      );
      return;
    }

    this.assign(video, value);
    return this.step(context, video);
  }

  async callback(
    context: TelegramBotContext,
    data: string,
    query: TelegramBot.CallbackQuery
  ) {
    const [action, value] = data.split(':');
    const messageId = query.message.message_id;
    if (action === 'status') {
      return this.status(context, value, messageId);
    }

    const pending = await this._telegramBotService.getInput(context.chatId);
    const state = (
      pending?.command === this.name && pending.state.message === messageId
        ? pending.state
        : null
    ) as VideoState;
    if (!state) {
      return 'Pengaturan video ini sudah tidak aktif. Ketik /video untuk mulai dari awal ya.';
    }

    if (action === 'cancel') {
      await this._telegramBotService.clearInput(context.chatId);
      await this.reply(
        context,
        'Pembuatan video dibatalkan. Ketik /video kalau mau mulai lagi.',
        messageId
      );
      return;
    }

    if (action === 'type') {
      return this.select(context, state, value, messageId);
    }

    if (action === 'output') {
      state.output = value === 'horizontal' ? 'horizontal' : 'vertical';
      return this.step(context, state, messageId);
    }

    if (action === 'pick' && state.kind === 'choice') {
      const option = state.options?.[+value];
      if (!option) {
        return;
      }
      this.assign(state, option.id);
      state.names[this.pathName(state.path || [state.key])] = option.name;
      return this.step(context, state, messageId);
    }

    if (action === 'skip' && state.key) {
      this.assign(state, null);
      return this.step(context, state, messageId);
    }

    if (action === 'done' && state.kind === 'media') {
      if ((state.media?.length || 0) < state.min) {
        return `Kirim minimal ${state.min} foto dulu ya, baru ketuk Selesai.`;
      }
      this.assign(
        state,
        state.mediaType === 'object'
          ? state.media?.[0] || null
          : state.media || []
      );
      delete state.media;
      return this.step(context, state, messageId);
    }

    if (action === 'back') {
      const video = this.video(state.type);
      const schema = video && this.schema(video);
      const answered = schema
        ? this.questions(schema).filter((p) => has(state.params, p.path))
        : [];
      delete state.media;
      if (answered.length) {
        this.removeParam(state, answered[answered.length - 1].path);
      } else if (state.output) {
        delete state.output;
      } else {
        delete state.type;
      }
      return this.step(context, state, messageId);
    }

    if (action === 'generate') {
      return this.generate(context, state, messageId);
    }
  }

  private video(type: string) {
    return this._mediaService
      .getVideoOptions()
      .find((p) => p.identifier === type);
  }

  private schema(video: { dto: any }): VideoSchema {
    const schemas = getValidationSchemas() as Record<string, any>;
    const schema = this.resolveSchema(schemas[video.dto.name] || {}, schemas);
    return {
      schemas,
      properties: (schema.properties || {}) as Record<string, any>,
      required: (schema.required || []) as string[],
    };
  }

  private resolveSchema(schema: any, schemas: Record<string, any>) {
    let current = schema || {};
    const seen = new Set<string>();
    while (current.$ref && !seen.has(current.$ref)) {
      seen.add(current.$ref);
      const name = String(current.$ref).split('/').pop();
      const target = name && schemas[name];
      if (!target) {
        break;
      }
      const siblings = { ...current };
      delete siblings.$ref;
      current = { ...target, ...siblings };
    }
    return current;
  }

  private mediaType(
    property: any,
    schemas: Record<string, any>
  ): 'array' | 'object' | undefined {
    const resolved = this.resolveSchema(property, schemas);
    const items = this.resolveSchema(resolved.items, schemas);
    if (
      resolved.type === 'array' &&
      items?.properties?.id &&
      items?.properties?.path
    ) {
      return 'array';
    }
    if (
      (resolved.type === 'object' || resolved.properties) &&
      resolved.properties?.id &&
      resolved.properties?.path
    ) {
      return 'object';
    }
    return undefined;
  }

  private questions(
    schema: VideoSchema,
    properties = schema.properties,
    required = schema.required,
    prefix: string[] = [],
    inheritedRequired = true,
    depth = 0
  ): VideoQuestion[] {
    return Object.keys(properties).flatMap((key) => {
      const property = this.resolveSchema(properties[key], schema.schemas);
      const path = [...prefix, key];
      const isRequired = inheritedRequired && required.includes(key);
      const media = this.mediaType(property, schema.schemas);
      if (
        !media &&
        property.type === 'object' &&
        property.properties &&
        Object.keys(property.properties).length &&
        isRequired &&
        depth < 5
      ) {
        return this.questions(
          schema,
          property.properties,
          property.required || [],
          path,
          isRequired,
          depth + 1
        );
      }

      return [
        {
          path,
          key,
          label: path.map((p) => lowerCase(p)).join(' '),
          property,
          required: isRequired,
          ...(media ? { media } : {}),
        },
      ];
    });
  }

  private pathName(path: (string | undefined)[]) {
    return path.filter(Boolean).join('.');
  }

  private assign(state: VideoState, value: any) {
    const path = state.path?.length ? state.path : state.key ? [state.key] : [];
    if (path.length) {
      set(state.params, path, value);
    }
  }

  private removeParam(state: VideoState, path: string[]) {
    unset(state.params, path);
    delete state.names[this.pathName(path)];
    for (let length = path.length - 1; length > 0; length--) {
      const parentPath = path.slice(0, length);
      const parent = get(state.params, parentPath);
      if (
        parent &&
        typeof parent === 'object' &&
        !Array.isArray(parent) &&
        !Object.keys(parent).length
      ) {
        unset(state.params, parentPath);
      }
    }
  }

  private cleanParams(params: Record<string, any>): Record<string, any> {
    const clean = (value: any): any => {
      if (Array.isArray(value)) {
        return value.map(clean);
      }
      if (value && typeof value === 'object') {
        return Object.entries(value).reduce((all, [key, item]) => {
          if (item !== null && item !== undefined) {
            all[key] = clean(item);
          }
          return all;
        }, {} as Record<string, any>);
      }
      return value;
    };
    return clean(params);
  }

  private exampleValue(
    property: any,
    schemas: Record<string, any>,
    depth = 0
  ): any {
    const resolved = this.resolveSchema(property, schemas);
    if (Array.isArray(resolved.enum) && resolved.enum.length) {
      return resolved.enum[0];
    }
    if (depth >= 3) {
      return resolved.type === 'array'
        ? []
        : resolved.type === 'object'
        ? {}
        : 'teks';
    }
    if (resolved.type === 'array') {
      return [this.exampleValue(resolved.items, schemas, depth + 1)];
    }
    if (resolved.type === 'object' && resolved.properties) {
      return Object.keys(resolved.properties)
        .slice(0, 2)
        .reduce((all, key) => {
          all[key] = this.exampleValue(
            resolved.properties[key],
            schemas,
            depth + 1
          );
          return all;
        }, {} as Record<string, any>);
    }
    if (['number', 'integer'].includes(resolved.type)) {
      return 5;
    }
    if (resolved.type === 'boolean') {
      return true;
    }
    return 'teks';
  }

  private example(property: any, schemas: Record<string, any>) {
    return JSON.stringify(this.exampleValue(property, schemas));
  }

  private valueLabel(state: VideoState, question: VideoQuestion, value: any) {
    if (question.media === 'object') {
      return value ? '1 foto' : 'tidak ada';
    }
    if (question.media === 'array') {
      return Array.isArray(value) && value.length
        ? `${value.length} foto`
        : 'tidak ada';
    }
    if (Array.isArray(value) || (value && typeof value === 'object')) {
      return JSON.stringify(value);
    }
    return state.names[this.pathName(question.path)] || String(value);
  }

  private async select(
    context: TelegramBotContext,
    state: VideoState,
    identifier: string,
    edit?: number
  ) {
    if (!this.video(identifier)) {
      return 'Jenis video ini sudah tidak tersedia. Ketik /video untuk melihat pilihan lainnya.';
    }

    try {
      await this._mediaService.generateVideoAllowed(
        context.organization,
        identifier
      );
    } catch (err) {
      if (!(err instanceof HttpException)) {
        throw err;
      }
      await this._telegramBotService.clearInput(context.chatId);
      await this.reply(context, translateError(err.message), edit);
      return;
    }

    if (state.type !== identifier) {
      state.params = {};
      state.names = {};
    }
    state.type = identifier;
    return this.step(context, state, edit);
  }

  private async step(
    context: TelegramBotContext,
    state: VideoState,
    edit?: number
  ): Promise<void> {
    const videos = this._mediaService.getVideoOptions();
    const video = this.video(state.type);
    delete state.key;
    delete state.path;
    delete state.required;
    delete state.kind;
    delete state.schemaType;
    delete state.example;
    delete state.mediaType;
    delete state.options;

    if (!video) {
      return this.show(
        context,
        state,
        'Mau buat video jenis apa? Pilih salah satu di bawah ini:',
        videos.map((p) => [
          { text: p.title, callback_data: `${this.name}:type:${p.identifier}` },
        ]),
        false,
        edit
      );
    }

    if (!state.output) {
      return this.show(
        context,
        state,
        `Pilih format untuk video ${video.title} kamu:`,
        [
          [
            {
              text: '📱 Vertikal (Stories, Reels)',
              callback_data: `${this.name}:output:vertical`,
            },
          ],
          [
            {
              text: '🖥 Horizontal (postingan biasa)',
              callback_data: `${this.name}:output:horizontal`,
            },
          ],
        ],
        videos.length > 1,
        edit
      );
    }

    const schema = this.schema(video);
    const questions = this.questions(schema);
    const question = questions.find((p) => !has(state.params, p.path));
    if (!question) {
      return this.show(
        context,
        state,
        [
          `Semua sudah lengkap, video ${video.title} kamu siap dibuat:`,
          `Format: ${
            state.output === 'horizontal' ? 'Horizontal' : 'Vertikal'
          }`,
          ...questions
            .filter(
              (p) =>
                has(state.params, p.path) && get(state.params, p.path) !== null
            )
            .map((p) =>
              `${upperFirst(p.label)}: ${this.valueLabel(
                state,
                p,
                get(state.params, p.path)
              )}`.slice(0, 300)
            ),
          '',
          'Kalau sudah yakin, ketuk tombol Buat video. Ini memakai 1 kredit AI video.',
        ].join('\n'),
        [[{ text: '🎬 Buat video', callback_data: `${this.name}:generate` }]],
        true,
        edit
      );
    }

    const property = question.property;
    const label = question.label;
    const skip = question.required
      ? []
      : [[{ text: 'Lewati', callback_data: `${this.name}:skip` }]];
    state.key = question.key;
    state.path = question.path;
    state.required = question.required;

    if (
      question.key === 'prompt' &&
      question.path.length === 1 &&
      state.prompt &&
      !['object', 'array'].includes(property.type)
    ) {
      this.assign(state, state.prompt);
      delete state.prompt;
      return this.step(context, state, edit);
    }

    if (question.media) {
      const count = state.media?.length || 0;
      state.kind = 'media';
      state.mediaType = question.media;
      state.min =
        question.media === 'object'
          ? question.required
            ? 1
            : 0
          : property.minItems || 0;
      state.max = question.media === 'object' ? 1 : property.maxItems || 10;
      const amount =
        state.max === 1
          ? 'satu'
          : state.min === state.max
          ? String(state.max)
          : state.min
          ? `antara ${state.min} dan ${state.max}`
          : `maksimal ${state.max}`;
      const rows = count
        ? count >= state.min
          ? [
              [
                {
                  text: '✅ Selesai',
                  callback_data: `${this.name}:done`,
                },
              ],
            ]
          : []
        : !question.required
        ? skip
        : count >= state.min
        ? [
            [
              {
                text: '✅ Lanjut',
                callback_data: `${this.name}:done`,
              },
            ],
          ]
        : [];

      return this.show(
        context,
        state,
        count
          ? `${count} dari ${state.max} foto sudah masuk. Kirim foto lagi atau ketuk Selesai.`
          : `Kirim ${amount} foto untuk ${label} video kamu${
              question.required
                ? state.min
                  ? ''
                  : ', atau ketuk Lanjut kalau tidak mau menambahkan foto'
                : ', atau ketuk Lewati kalau tidak mau pakai'
            }. Ketik /cancel untuk batal.`,
        rows,
        true,
        edit
      );
    }

    let options: { id: any; name: string }[] = Array.isArray(property.enum)
      ? property.enum.map((p: any) => ({ id: p, name: String(p) }))
      : property.type === 'boolean'
      ? [
          { id: true, name: 'Ya' },
          { id: false, name: 'Tidak' },
        ]
      : [];
    const tool = !options.length
      ? video.tools.find((p) =>
          p.output.toLowerCase().includes(lowerCase(question.key))
        )
      : undefined;
    if (tool) {
      try {
        const result = await this._mediaService.videoFunction(
          video.identifier,
          tool.functionName,
          {}
        );
        options = (
          (Object.values(result || {}).find((p) => Array.isArray(p)) ||
            []) as any[]
        )
          .filter((p) => p?.id)
          .slice(0, 60)
          .map((p) => ({ id: p.id, name: String(p.name || p.id) }));
      } catch (err) {
        return this.show(
          context,
          state,
          `Pilihan ${label} tidak bisa dimuat. Coba lagi beberapa saat lagi ya, atau ketik /cancel lalu mulai ulang.`,
          [],
          true,
          edit
        );
      }
    }

    if (options.length) {
      state.kind = 'choice';
      state.options = options;
      return this.show(
        context,
        state,
        `Pilih ${label} untuk video kamu:`,
        [
          ...chunk(
            options.map((p, index) => ({
              text: p.name.slice(0, 40),
              callback_data: `${this.name}:pick:${index}`,
            })),
            2
          ),
          ...skip,
        ],
        true,
        edit
      );
    }

    if (
      property.type === 'object' ||
      property.type === 'array' ||
      (property.properties && !question.media)
    ) {
      state.kind = 'json';
      state.schemaType = property.type === 'array' ? 'array' : 'object';
      state.example = this.example(property, schema.schemas);
      return this.show(
        context,
        state,
        `Ketik ${label} untuk video kamu dalam format JSON, contoh: ${state.example}. Ketik /cancel untuk batal.`,
        skip,
        true,
        edit
      );
    }

    state.kind = ['number', 'integer'].includes(property.type)
      ? 'number'
      : 'text';
    return this.show(
      context,
      state,
      `Ketik ${label} untuk video kamu${
        state.kind === 'number'
          ? ' berupa angka, contoh: 5'
          : question.key === 'prompt'
          ? ', contoh: kucing berlari di taman dengan gaya sinematik'
          : ' sebagai pesan teks'
      }. Ketik /cancel untuk batal.`,
      skip,
      true,
      edit
    );
  }

  private async show(
    context: TelegramBotContext,
    state: VideoState,
    text: string,
    rows: TelegramBot.InlineKeyboardButton[][],
    back: boolean,
    edit?: number
  ) {
    const reply_markup = {
      inline_keyboard: [
        ...rows,
        [
          ...(back
            ? [{ text: '🔙 Kembali', callback_data: `${this.name}:back` }]
            : []),
          { text: '❌ Batal', callback_data: `${this.name}:cancel` },
        ],
      ],
    };

    if (edit) {
      await telegramBotClient
        .editMessageText(text, {
          chat_id: context.chatId,
          message_id: edit,
          reply_markup,
        })
        .catch(() => {});
      state.message = edit;
    } else {
      if (state.message) {
        await telegramBotClient
          .editMessageReplyMarkup(
            { inline_keyboard: [] },
            { chat_id: context.chatId, message_id: state.message }
          )
          .catch(() => {});
      }
      state.message = (
        await telegramBotClient.sendMessage(context.chatId, text, {
          reply_markup,
        })
      ).message_id;
    }

    await this._telegramBotService.setInput(context.chatId, this.name, state);
  }

  private async reply(
    context: TelegramBotContext,
    text: string,
    edit?: number
  ) {
    if (edit) {
      await telegramBotClient
        .editMessageText(text, { chat_id: context.chatId, message_id: edit })
        .catch(() => {});
      return;
    }

    await telegramBotClient.sendMessage(context.chatId, text);
  }

  private async photo(
    context: TelegramBotContext,
    message: TelegramBot.Message,
    state: VideoState
  ) {
    const file =
      message.photo?.at(-1) ||
      (message.document?.mime_type?.startsWith('image/')
        ? message.document
        : undefined);
    if (!file) {
      await telegramBotClient.sendMessage(
        context.chatId,
        'Kirim fotonya sebagai pesan ya, atau gunakan tombol di atas. Ketik /cancel untuk batal.'
      );
      return;
    }

    if (file.file_size >= 20 * 1024 * 1024) {
      await telegramBotClient.sendMessage(
        context.chatId,
        'Ukuran foto yang bisa diterima bot Telegram harus di bawah 20 MB. Kirim foto yang lebih kecil ya, atau unggah lewat dashboard Postiz.'
      );
      return;
    }

    let media: { id: string; path: string };
    try {
      media = await this._mediaService.uploadFromStream(
        context.organization.id,
        Readable.toWeb(telegramBotClient.getFileStream(file.file_id)) as any,
        file.file_size
      );
    } catch (err) {
      const text = (
        err instanceof Error ? err.message : String(err)
      ).toLowerCase();
      if (
        !(err instanceof HttpException) &&
        (text.includes('file is too big') || text.includes('file is too large'))
      ) {
        await telegramBotClient.sendMessage(
          context.chatId,
          'Foto ini terlalu besar untuk diambil bot Telegram. Kirim foto yang lebih kecil ya, atau unggah lewat dashboard Postiz.'
        );
        return;
      }
      if (!(err instanceof HttpException) || err.getStatus() >= 500) {
        throw err;
      }
      await telegramBotClient.sendMessage(
        context.chatId,
        text.includes('too large')
          ? 'Foto ini terlalu besar. Ukuran foto maksimal 10 MB, jadi kecilkan dulu atau kirim foto lain ya.'
          : text.includes('unsupported file type')
          ? 'File ini bukan foto yang didukung. Kirim foto JPG, PNG, GIF, atau WebP ya.'
          : `Foto ini tidak bisa ditambahkan: ${err.message}. Coba kirim ulang atau kirim foto lain ya.`
      );
      return;
    }

    state.media = [...(state.media || []), { id: media.id, path: media.path }];
    if (state.media.length >= state.max) {
      this.assign(
        state,
        state.mediaType === 'object' ? state.media[0] : state.media
      );
      delete state.media;
    }
    return this.step(context, state);
  }

  private async generate(
    context: TelegramBotContext,
    state: VideoState,
    messageId: number
  ) {
    await this._telegramBotService.clearInput(context.chatId);

    try {
      const { jobId } = await this._mediaService.startGenerateVideo(
        context.organization,
        {
          type: state.type,
          output: state.output,
          customParams: this.cleanParams(state.params),
        }
      );
      const text =
        'Video kamu sedang dibuat. Pembuatan video AI biasanya butuh sekitar 5-15 menit, kadang lebih lama saat antre. Ketuk tombol Cek status setelah beberapa menit untuk melihat apakah sudah jadi.';
      const reply_markup = {
        inline_keyboard: [
          [
            {
              text: '🔄 Cek status',
              callback_data: `${this.name}:status:${jobId.slice(
                `video_${context.organization.id}_`.length
              )}`,
            },
          ],
        ],
      };
      await telegramBotClient
        .editMessageText(text, {
          chat_id: context.chatId,
          message_id: messageId,
          reply_markup,
        })
        .catch(() =>
          telegramBotClient
            .sendMessage(context.chatId, text, { reply_markup })
            .catch(() => {})
        );
    } catch (err) {
      const response: any =
        err instanceof HttpException ? err.getResponse() : undefined;
      await this.reply(
        context,
        err instanceof HttpException && err.getStatus() === 402
          ? 'Kredit AI video di akun kamu sudah habis. Isi ulang atau upgrade paketmu di dashboard Postiz dulu ya.'
          : `Video tidak bisa dibuat: ${translateError(
              Array.isArray(response?.message)
                ? response.message.join(', ')
                : err instanceof Error
                ? err.message
                : String(err)
            )}. Ketik /video untuk mencoba lagi.`,
        messageId
      );
    }
  }

  private async status(
    context: TelegramBotContext,
    id: string,
    messageId: number
  ) {
    const job = await this._mediaService
      .getGenerateVideoStatus(
        context.organization,
        `video_${context.organization.id}_${id}`
      )
      .catch((err) => {
        if (err instanceof HttpException && err.getStatus() === 404) {
          return null;
        }
        throw err;
      });
    if (!job) {
      return 'Video ini tidak ditemukan. Mungkin sudah terlalu lama, ketik /video untuk membuat yang baru.';
    }

    if (job.status === 'pending') {
      return 'Video kamu masih dibuat. Pembuatan biasanya butuh sekitar 5-15 menit total, jadi coba cek lagi 2-3 menit lagi ya.';
    }

    const text =
      job.status === 'completed'
        ? 'Yeay, video kamu sudah jadi dan tersimpan di galeri media!'
        : `Video tidak bisa dibuat: ${job.error}. Ketik /video untuk mencoba lagi.`.slice(
            0,
            4000
          );
    const reply_markup =
      job.status === 'completed'
        ? {
            inline_keyboard: [
              [
                {
                  text: '🎬 Lihat video',
                  callback_data: `media:view:${job.id}`,
                },
                {
                  text: '➕ Pakai di postingan',
                  callback_data: `post:addmedia:${job.id}`,
                },
              ],
            ],
          }
        : undefined;
    await telegramBotClient
      .editMessageText(text, {
        chat_id: context.chatId,
        message_id: messageId,
        ...(reply_markup ? { reply_markup } : {}),
      })
      .catch(() =>
        telegramBotClient
          .sendMessage(
            context.chatId,
            text,
            reply_markup ? { reply_markup } : {}
          )
          .catch(() => {})
      );
  }
}
