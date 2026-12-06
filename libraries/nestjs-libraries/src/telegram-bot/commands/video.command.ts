import { HttpException, Injectable } from '@nestjs/common';
import TelegramBot from 'node-telegram-bot-api';
import { Readable } from 'stream';
import { chunk, lowerCase, pickBy, upperFirst } from 'lodash';
import { telegramBotClient } from '@gitroom/nestjs-libraries/telegram-bot/telegram.bot.client';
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
  kind?: 'text' | 'number' | 'choice' | 'media';
  options?: { id: any; name: string }[];
  media?: { id: string; path: string }[];
  min?: number;
  max?: number;
  message?: number;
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

    if (video.kind !== 'text' && video.kind !== 'number') {
      await telegramBotClient.sendMessage(
        context.chatId,
        'Lanjutkan dengan mengetuk tombol di atas ya, atau ketik /cancel untuk batal.'
      );
      return;
    }

    const text = (message.text || '').trim();
    const value = video.kind === 'number' ? Number(text) : text;
    if (!text || (video.kind === 'number' && !Number.isFinite(value))) {
      await telegramBotClient.sendMessage(
        context.chatId,
        video.kind === 'number'
          ? 'Ketik jawabannya berupa angka ya, contoh: 5. Atau ketik /cancel untuk batal.'
          : 'Ketik jawabannya sebagai pesan teks ya. Atau ketik /cancel untuk batal.'
      );
      return;
    }

    video.params[video.key] = value;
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
      state.params[state.key] = option.id;
      state.names[state.key] = option.name;
      return this.step(context, state, messageId);
    }

    if (action === 'skip' && state.key) {
      state.params[state.key] = null;
      return this.step(context, state, messageId);
    }

    if (action === 'done' && state.kind === 'media') {
      if ((state.media?.length || 0) < state.min) {
        return `Kirim minimal ${state.min} foto dulu ya, baru ketuk Selesai.`;
      }
      state.params[state.key] = state.media || [];
      delete state.media;
      return this.step(context, state, messageId);
    }

    if (action === 'back') {
      const video = this.video(state.type);
      const answered = video
        ? Object.keys(this.schema(video).properties).filter(
            (p) => p in state.params
          )
        : [];
      delete state.media;
      if (answered.length) {
        delete state.params[answered[answered.length - 1]];
        delete state.names[answered[answered.length - 1]];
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

  private schema(video: { dto: any }) {
    const schema: any = getValidationSchemas()[video.dto.name] || {};
    return {
      properties: (schema.properties || {}) as Record<string, any>,
      required: (schema.required || []) as string[],
    };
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
      await this.reply(context, err.message, edit);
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
    delete state.kind;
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

    const { properties, required } = this.schema(video);
    const key = Object.keys(properties).find((p) => !(p in state.params));
    if (!key) {
      return this.show(
        context,
        state,
        [
          `Semua sudah lengkap, video ${video.title} kamu siap dibuat:`,
          `Format: ${
            state.output === 'horizontal' ? 'Horizontal' : 'Vertikal'
          }`,
          ...Object.keys(properties)
            .filter((p) => state.params[p] !== null)
            .map((p) => {
              const value = state.params[p];
              return `${upperFirst(lowerCase(p))}: ${
                !Array.isArray(value)
                  ? state.names[p] || String(value)
                  : value.length
                  ? `${value.length} foto`
                  : 'tidak ada'
              }`.slice(0, 300);
            }),
          '',
          'Kalau sudah yakin, ketuk tombol Buat video. Ini memakai 1 kredit AI video.',
        ].join('\n'),
        [[{ text: '🎬 Buat video', callback_data: `${this.name}:generate` }]],
        true,
        edit
      );
    }

    const property = properties[key];
    const label = lowerCase(key);
    const skip = required.includes(key)
      ? []
      : [[{ text: 'Lewati', callback_data: `${this.name}:skip` }]];
    state.key = key;

    if (
      property.type === 'array' &&
      property.items?.properties?.id &&
      property.items?.properties?.path
    ) {
      const count = state.media?.length || 0;
      state.kind = 'media';
      state.min = property.minItems || 0;
      state.max = property.maxItems || 10;
      return this.show(
        context,
        state,
        count
          ? `${count} dari ${state.max} foto sudah masuk. Kirim foto lagi atau ketuk Selesai.`
          : `Kirim maksimal ${state.max} foto untuk ${label} video kamu${
              state.min ? '' : ', atau ketuk Lewati kalau tidak mau pakai'
            }. Ketik /cancel untuk batal.`,
        count >= state.min
          ? [
              [
                {
                  text: count ? '✅ Selesai' : 'Lewati',
                  callback_data: `${this.name}:done`,
                },
              ],
            ]
          : [],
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
      ? video.tools.find((p) => p.output.toLowerCase().includes(label))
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

    state.kind = ['number', 'integer'].includes(property.type)
      ? 'number'
      : 'text';
    if (key === 'prompt' && state.prompt) {
      state.params[key] = state.prompt;
      delete state.prompt;
      return this.step(context, state, edit);
    }

    return this.show(
      context,
      state,
      `Ketik ${label} untuk video kamu${
        state.kind === 'number'
          ? ' berupa angka, contoh: 5'
          : key === 'prompt'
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

    if (file.file_size > 20 * 1024 * 1024) {
      await telegramBotClient.sendMessage(
        context.chatId,
        'Bot Telegram cuma bisa menerima file sampai 20 MB. Kirim foto yang lebih kecil ya.'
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
      if (!(err instanceof HttpException) || err.getStatus() >= 500) {
        throw err;
      }
      await telegramBotClient.sendMessage(
        context.chatId,
        `Foto ini tidak bisa ditambahkan: ${err.message}. Coba kirim ulang atau kirim foto lain ya.`
      );
      return;
    }

    state.media = [...(state.media || []), { id: media.id, path: media.path }];
    if (state.media.length >= state.max) {
      state.params[state.key] = state.media;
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
          customParams: pickBy(state.params, (p) => p !== null),
        }
      );
      await telegramBotClient
        .editMessageText(
          'Video kamu sedang dibuat, biasanya butuh beberapa menit. Ketuk tombol Cek status untuk melihat apakah sudah jadi.',
          {
            chat_id: context.chatId,
            message_id: messageId,
            reply_markup: {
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
            },
          }
        )
        .catch(() => {});
    } catch (err) {
      const response: any =
        err instanceof HttpException ? err.getResponse() : undefined;
      await this.reply(
        context,
        err instanceof HttpException && err.getStatus() === 402
          ? 'Kredit AI video di akun kamu sudah habis. Isi ulang atau upgrade paketmu di dashboard Postiz dulu ya.'
          : `Video tidak bisa dibuat: ${
              Array.isArray(response?.message)
                ? response.message.join(', ')
                : err instanceof Error
                ? err.message
                : String(err)
            }. Ketik /video untuk mencoba lagi.`,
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
      return 'Video kamu masih dibuat, coba cek lagi sekitar satu menit lagi ya.';
    }

    await telegramBotClient
      .editMessageText(
        job.status === 'completed'
          ? 'Yeay, video kamu sudah jadi!'
          : `Video tidak bisa dibuat: ${job.error}. Ketik /video untuk mencoba lagi.`.slice(
              0,
              4000
            ),
        {
          chat_id: context.chatId,
          message_id: messageId,
          ...(job.status === 'completed'
            ? {
                reply_markup: {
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
                },
              }
            : {}),
        }
      )
      .catch(() => {});
  }
}
