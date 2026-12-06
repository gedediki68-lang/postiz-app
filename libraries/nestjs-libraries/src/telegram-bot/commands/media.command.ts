import { HttpException, Injectable } from '@nestjs/common';
import TelegramBot from 'node-telegram-bot-api';
import { Readable } from 'stream';
import { chunk } from 'lodash';
import mime from 'mime-types';
import { telegramBotClient } from '@gitroom/nestjs-libraries/telegram-bot/telegram.bot.client';
import {
  TelegramBotCommandInterface,
  TelegramBotContext,
} from '@gitroom/nestjs-libraries/telegram-bot/telegram.bot.command.interface';
import { formatDate } from '@gitroom/nestjs-libraries/telegram-bot/telegram.bot.helpers';
import { hasExtension } from '@gitroom/helpers/utils/has.extension';
import { MediaService } from '@gitroom/nestjs-libraries/database/prisma/media/media.service';
import { TelegramBotService } from '@gitroom/nestjs-libraries/database/prisma/telegram-bot/telegram-bot.service';
import { ioRedis } from '@gitroom/nestjs-libraries/redis/redis.service';

const PAGE_SIZE = 9;

@Injectable()
export class MediaCommand implements TelegramBotCommandInterface {
  constructor(
    private _mediaService: MediaService,
    private _telegramBotService: TelegramBotService
  ) {}
  name = 'media';
  description = 'Lihat galeri media kamu';

  async run(context: TelegramBotContext, text: string) {
    const search = text.replace(/\s+/g, ' ').slice(0, 100);
    const { text: list, reply_markup } = await this.list(context, 0, search);
    const { message_id } = await telegramBotClient.sendMessage(
      context.chatId,
      list,
      { reply_markup }
    );

    if (search) {
      await ioRedis.set(this.key(context, message_id), search, 'EX', 86400);
    }
  }

  async input(
    context: TelegramBotContext,
    message: TelegramBot.Message,
    state: Record<string, any>
  ) {
    const file =
      message.photo?.at(-1) ||
      message.video ||
      message.animation ||
      message.document;
    if (!file) {
      await telegramBotClient.sendMessage(
        context.chatId,
        'Kirim foto atau video untuk menyimpannya ke galeri media kamu, contoh: kirim saja satu foto dari HP kamu. Kalau sudah selesai, ketuk tombol Selesai, atau ketik /cancel untuk batal.',
        { reply_markup: this.done() }
      );
      return;
    }

    if (file.file_size > 20 * 1024 * 1024) {
      await telegramBotClient.sendMessage(
        context.chatId,
        'Bot Telegram cuma bisa menerima file sampai 20 MB, jadi file ini tidak masuk. Unggah lewat dashboard Postiz di browser ya, atau kirim file lain yang lebih kecil.',
        { reply_markup: this.done() }
      );
      return;
    }

    try {
      await this._mediaService.uploadFromStream(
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
        `File ini tidak bisa ditambahkan: ${err.message}. Coba kirim file lain ya.`,
        { reply_markup: this.done() }
      );
      return;
    }

    const uploaded = (state.uploaded || 0) + 1;
    await this._telegramBotService.setInput(context.chatId, this.name, {
      uploaded,
    });
    await telegramBotClient.sendMessage(
      context.chatId,
      `Berhasil masuk ke galeri media kamu (total ${uploaded} file). Kirim foto atau video lagi, atau ketuk Selesai kalau sudah.`,
      { reply_markup: this.done() }
    );
  }

  async callback(
    context: TelegramBotContext,
    data: string,
    query: TelegramBot.CallbackQuery
  ) {
    const [action, id] = data.split(':');
    const message = {
      chat_id: context.chatId,
      message_id: query.message.message_id,
    };

    if (action === 'done') {
      const pending = await this._telegramBotService.getInput(context.chatId);
      if (pending?.command === this.name) {
        await this._telegramBotService.clearInput(context.chatId);
      }
    }

    if (action === 'page' || action === 'done') {
      const search =
        action === 'page'
          ? (await ioRedis.get(this.key(context, message.message_id))) || ''
          : '';
      const { text, reply_markup } = await this.list(
        context,
        action === 'page' ? Math.max(0, +id || 0) : 0,
        search
      );
      await telegramBotClient
        .editMessageText(text, { ...message, reply_markup })
        .catch(() => {});
      return;
    }

    if (action === 'upload') {
      await this._telegramBotService.setInput(context.chatId, this.name, {
        uploaded: 0,
      });
      await telegramBotClient.sendMessage(
        context.chatId,
        'Kirim foto atau video yang mau kamu simpan di galeri media, maksimal 20 MB per file, contoh: kirim foto langsung dari HP kamu. Kalau sudah selesai, ketuk tombol Selesai, atau ketik /cancel untuk batal.',
        { reply_markup: this.done() }
      );
      return;
    }

    if (action === 'back') {
      await telegramBotClient
        .deleteMessage(context.chatId, message.message_id)
        .catch(() =>
          telegramBotClient
            .editMessageReplyMarkup({ inline_keyboard: [] }, message)
            .catch(() => {})
        );
      return;
    }

    const media = id && (await this.media(context, id));
    if (!media) {
      return 'File ini sudah tidak ada di galeri media kamu. Ketik /media untuk melihat daftar terbaru.';
    }

    if (action === 'view') {
      await this.send(context, media);
      return;
    }

    if (action === 'delete' || action === 'keep') {
      await telegramBotClient
        .editMessageReplyMarkup(
          action === 'delete'
            ? {
                inline_keyboard: [
                  [
                    {
                      text: '🗑 Ya, hapus',
                      callback_data: `${this.name}:confirm:${media.id}`,
                    },
                    {
                      text: '❌ Batal',
                      callback_data: `${this.name}:keep:${media.id}`,
                    },
                  ],
                ],
              }
            : this.buttons(media.id),
          message
        )
        .catch(() => {});
      return;
    }

    if (action === 'confirm') {
      await this._mediaService.deleteMedia(context.organization.id, media.id);
      await telegramBotClient
        .deleteMessage(context.chatId, message.message_id)
        .catch(() =>
          telegramBotClient
            .editMessageReplyMarkup({ inline_keyboard: [] }, message)
            .catch(() => {})
        );
      return 'File berhasil dihapus dari galeri media kamu.';
    }
  }

  private key(context: TelegramBotContext, messageId: number) {
    return `telegramBotMedia:${context.chatId}:${messageId}`;
  }

  private async media(context: TelegramBotContext, id: string) {
    try {
      return await this._mediaService.getMediaStatus(
        context.organization.id,
        id
      );
    } catch (err) {
      if (err instanceof HttpException) {
        return null;
      }
      throw err;
    }
  }

  private label(media: { originalName?: string; path: string }) {
    return (
      media.originalName ||
      (hasExtension(media.path, 'mp4') ? 'Video' : 'Gambar')
    );
  }

  private done() {
    return {
      inline_keyboard: [
        [{ text: '✅ Selesai', callback_data: `${this.name}:done` }],
      ],
    };
  }

  private buttons(id: string) {
    return {
      inline_keyboard: [
        [
          {
            text: '➕ Pakai di postingan',
            callback_data: `post:addmedia:${id}`,
          },
          { text: '🗑 Hapus', callback_data: `${this.name}:delete:${id}` },
        ],
        [{ text: '🔙 Kembali', callback_data: `${this.name}:back` }],
      ],
    };
  }

  private async list(
    context: TelegramBotContext,
    page: number,
    search: string
  ): Promise<{
    text: string;
    reply_markup: TelegramBot.InlineKeyboardMarkup;
  }> {
    const { pages, results } = await this._mediaService.getMedia(
      context.organization.id,
      Math.floor(page / 2) + 1,
      search
    );
    const start = (page % 2) * PAGE_SIZE;
    const items = results.slice(start, start + PAGE_SIZE);

    if (!items.length && page > 0) {
      return this.list(
        context,
        Math.min(page - 1, Math.max(pages * 2 - 1, 0)),
        search
      );
    }

    const next =
      results.length > start + PAGE_SIZE || Math.floor(page / 2) + 1 < pages;
    const upload = [
      { text: '➕ Unggah media', callback_data: `${this.name}:upload` },
    ];

    if (!items.length) {
      return {
        text: search
          ? `Tidak ada file di galeri media kamu yang cocok dengan "${search}". Ketik /media untuk melihat semuanya.`
          : 'Galeri media kamu masih kosong. Ketuk tombol Unggah media di bawah untuk menambahkan foto atau video.',
        reply_markup: { inline_keyboard: [upload] },
      };
    }

    const navigation = [
      ...(page > 0
        ? [
            {
              text: '◀️ Sebelumnya',
              callback_data: `${this.name}:page:${page - 1}`,
            },
          ]
        : []),
      ...(next
        ? [
            {
              text: '▶️ Berikutnya',
              callback_data: `${this.name}:page:${page + 1}`,
            },
          ]
        : []),
    ];

    return {
      text: [
        `${
          search ? `File yang cocok dengan "${search}"` : 'Galeri media kamu'
        }${page > 0 || next ? `, halaman ${page + 1}` : ''}:`,
        '',
        ...items.map(
          (p, index) =>
            `${page * PAGE_SIZE + index + 1}. ${this.label(p)
              .replace(/\s+/g, ' ')
              .slice(0, 60)} - ${formatDate(p.createdAt, context.timezone)}`
        ),
        '',
        'Ketuk nomor untuk melihat file-nya. Mau cari file? Ketik /media diikuti kata kunci, contoh: /media logo',
      ].join('\n'),
      reply_markup: {
        inline_keyboard: [
          ...chunk(
            items.map((p, index) => ({
              text: String(page * PAGE_SIZE + index + 1),
              callback_data: `${this.name}:view:${p.id}`,
            })),
            3
          ),
          ...(navigation.length ? [navigation] : []),
          upload,
        ],
      },
    };
  }

  private async send(
    context: TelegramBotContext,
    media: { id: string; originalName?: string; path: string; alt?: string }
  ) {
    const caption = [
      this.label(media),
      ...(media.alt ? [`Teks alt: ${media.alt}`] : []),
    ]
      .join('\n')
      .slice(0, 1024);
    const reply_markup = this.buttons(media.id);

    await telegramBotClient
      .sendChatAction(context.chatId, 'upload_document')
      .catch(() => {});
    const file = await this._mediaService.readMediaFile(
      media.path,
      50 * 1024 * 1024
    );
    if (!file) {
      await telegramBotClient.sendMessage(
        context.chatId,
        `${caption}\n\nFile ini tidak bisa dikirim lewat Telegram, buka langsung di Postiz ya: ${media.path}`,
        { reply_markup, disable_web_page_preview: true }
      );
      return;
    }

    const contentType = mime.lookup(media.path) || 'application/octet-stream';
    const method = contentType.startsWith('video/')
      ? 'sendVideo'
      : contentType.startsWith('image/') &&
        contentType !== 'image/gif' &&
        file.length <= 10 * 1024 * 1024
      ? 'sendPhoto'
      : 'sendDocument';
    const options = { caption, reply_markup };
    const fileOptions = {
      filename: media.path.split('/').pop(),
      contentType,
    };

    await telegramBotClient[method](
      context.chatId,
      file,
      options,
      fileOptions
    ).catch((err) => {
      if (method === 'sendDocument') {
        throw err;
      }
      return telegramBotClient.sendDocument(
        context.chatId,
        file,
        options,
        fileOptions
      );
    });
  }
}
