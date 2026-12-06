import { HttpException, Injectable } from '@nestjs/common';
import TelegramBot from 'node-telegram-bot-api';
import { Readable } from 'stream';
import { chunk } from 'lodash';
import mime from 'mime-types';
import { telegramBotClient } from '@gitroom/nestjs-libraries/telegram-bot/telegram.bot.client';
import { translateError } from '@gitroom/nestjs-libraries/telegram-bot/telegram.bot.errors';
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
const TELEGRAM_FILE_LIMIT = 20 * 1024 * 1024;
const ALT_TEXT_LIMIT = 1000;

@Injectable()
export class MediaCommand implements TelegramBotCommandInterface {
  constructor(
    private _mediaService: MediaService,
    private _telegramBotService: TelegramBotService
  ) {}
  name = 'media';
  description = 'Lihat galeri media kamu';

  async run(context: TelegramBotContext, text: string) {
    const search = text.replace(/\s+/g, ' ').trim().slice(0, 100);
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
    if (state.action === 'alt') {
      return this.altInput(context, message, state);
    }

    const file =
      message.photo?.at(-1) ||
      message.video ||
      message.animation ||
      message.document;
    if (!file) {
      const unsupported = message.sticker
        ? 'Stiker'
        : message.voice
        ? 'Pesan suara'
        : message.audio
        ? 'File audio'
        : message.video_note
        ? 'Video bulat'
        : '';
      await telegramBotClient.sendMessage(
        context.chatId,
        unsupported
          ? `${unsupported} belum bisa disimpan ke galeri media lewat bot. Kirim foto atau video biasa, contoh: pilih foto dari galeri HP kamu lalu kirim. Dokumen gambar JPG, PNG, atau WebP juga bisa. Ketuk Selesai kalau sudah, atau ketik /cancel untuk batal.`
          : 'Kirim foto atau video untuk menyimpannya ke galeri media kamu, contoh: kirim saja satu foto dari HP kamu. Kalau sudah selesai, ketuk tombol Selesai, atau ketik /cancel untuk batal.',
        { reply_markup: this.done() }
      );
      return;
    }

    if (file.file_size >= TELEGRAM_FILE_LIMIT) {
      await telegramBotClient.sendMessage(
        context.chatId,
        'Ukuran file yang bisa diterima bot Telegram harus di bawah 20 MB, jadi file ini tidak masuk. Unggah lewat dashboard Postiz di browser ya, atau kirim file lain yang lebih kecil.',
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
      if (!(err instanceof HttpException)) {
        const telegramError = this.telegramFileError(err);
        if (telegramError) {
          await telegramBotClient.sendMessage(context.chatId, telegramError, {
            reply_markup: this.done(),
          });
          return;
        }
      }

      if (!(err instanceof HttpException) || err.getStatus() >= 500) {
        throw err;
      }

      await telegramBotClient.sendMessage(
        context.chatId,
        this.uploadError(err),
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

  private async altInput(
    context: TelegramBotContext,
    message: TelegramBot.Message,
    state: Record<string, any>
  ) {
    const alt = (message.text || '').replace(/\s+/g, ' ').trim();
    if (!alt) {
      await telegramBotClient.sendMessage(
        context.chatId,
        'Ketik teks alt sebagai pesan teks ya, contoh: Kucing oranye duduk di meja kayu sambil melihat kamera. Ketik /cancel untuk batal.'
      );
      return;
    }

    if (alt.length > ALT_TEXT_LIMIT) {
      await telegramBotClient.sendMessage(
        context.chatId,
        `Teks alt ini terlalu panjang. Buat maksimal ${ALT_TEXT_LIMIT} karakter, contoh: Kucing oranye duduk di meja kayu sambil melihat kamera. Ketik /cancel untuk batal.`
      );
      return;
    }

    const media = await this.saveAlt(context, state.id, alt);
    if (!media) {
      await this._telegramBotService.clearInput(context.chatId);
      await telegramBotClient.sendMessage(
        context.chatId,
        'File ini sudah tidak bisa diubah. Ketik /media untuk membuka galeri terbaru, lalu pilih file yang masih ada.'
      );
      return;
    }

    await this._telegramBotService.clearInput(context.chatId);
    await this.finishAlt(
      context,
      media,
      state,
      'Teks alt berhasil disimpan. Sekarang teks ini akan ikut saat file dipakai di postingan.'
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

    if (action === 'altcancel') {
      const pending = await this._telegramBotService.getInput(context.chatId);
      if (pending?.command === this.name && pending.state?.action === 'alt') {
        await this._telegramBotService.clearInput(context.chatId);
      }
      await telegramBotClient
        .editMessageText(
          'Pengaturan teks alt dibatalkan. Ketuk tombol Teks alt di file kamu kalau mau mengisinya.',
          {
            ...message,
            reply_markup: { inline_keyboard: [] },
          }
        )
        .catch(() => {});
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

    if (action === 'alt') {
      const prompt = await telegramBotClient.sendMessage(
        context.chatId,
        [
          `Ketik teks alt untuk "${this.label(media)
            .replace(/\s+/g, ' ')
            .slice(0, 120)}".`,
          'Contoh: Kucing oranye duduk di meja kayu sambil melihat kamera.',
          'Teks alt membantu orang yang memakai pembaca layar memahami isi file.',
          ...(media.alt ? [`Teks alt saat ini: ${media.alt}`] : []),
          `Maksimal ${ALT_TEXT_LIMIT} karakter. Ketik /cancel untuk batal.`,
        ].join('\n'),
        {
          reply_markup: {
            inline_keyboard: [
              ...(media.alt
                ? [
                    [
                      {
                        text: '🗑 Hapus teks alt',
                        callback_data: `${this.name}:altclear:${media.id}`,
                      },
                    ],
                  ]
                : []),
              [
                {
                  text: '❌ Batal',
                  callback_data: `${this.name}:altcancel`,
                },
              ],
            ],
          },
        }
      );
      await this._telegramBotService.setInput(context.chatId, this.name, {
        action: 'alt',
        id: media.id,
        mediaMessage: message.message_id,
        prompt: prompt.message_id,
      });
      return;
    }

    if (action === 'altclear') {
      const pending = await this._telegramBotService.getInput(context.chatId);
      if (
        pending?.command !== this.name ||
        pending.state?.action !== 'alt' ||
        pending.state?.id !== media.id
      ) {
        return 'Pengaturan teks alt ini sudah tidak aktif. Buka file-nya lagi lewat /media ya.';
      }

      const updated = await this.saveAlt(context, media.id, '');
      if (!updated) {
        await this._telegramBotService.clearInput(context.chatId);
        return 'File ini sudah tidak bisa diubah. Ketik /media untuk membuka galeri terbaru.';
      }

      await this._telegramBotService.clearInput(context.chatId);
      await this.finishAlt(
        context,
        updated,
        pending.state,
        'Teks alt berhasil dihapus. File ini tetap bisa dipakai di postingan.'
      );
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

  private telegramFileError(err: any) {
    const text = (
      err instanceof Error ? err.message : String(err)
    ).toLowerCase();
    if (
      text.includes('file is too big') ||
      text.includes('file is too large')
    ) {
      return 'File ini terlalu besar untuk diambil bot Telegram (maksimal 20 MB). Unggah lewat dashboard Postiz di browser ya, atau kirim file lain yang lebih kecil.';
    }
    if (
      text.includes('invalid file_id') ||
      text.includes('wrong file_id') ||
      text.includes('file not found')
    ) {
      return 'File ini tidak bisa diambil dari Telegram. Kirim ulang file-nya sebagai foto atau video baru ya.';
    }
    return null;
  }

  private uploadError(err: HttpException) {
    const text = err.message.toLowerCase();
    if (text.includes('too large')) {
      return 'File ini terlalu besar. Gambar maksimal 10 MB dan file yang dikirim lewat bot Telegram maksimal 20 MB. Kecilkan file-nya atau unggah lewat dashboard Postiz, lalu coba lagi.';
    }
    if (text.includes('unsupported file type')) {
      return 'Jenis file ini belum didukung. Kirim foto JPG, PNG, GIF, atau WebP, atau video MP4. Kalau kamu mengirim dokumen, pastikan isinya memang salah satu format itu.';
    }
    if (text.includes('failed to read file')) {
      return 'File ini tidak bisa dibaca. Coba kirim ulang file-nya, atau unggah lewat dashboard Postiz ya.';
    }
    return `File ini tidak bisa ditambahkan: ${translateError(
      err.message
    )}. Coba kirim file lain atau unggah lewat dashboard Postiz.`;
  }

  private async saveAlt(context: TelegramBotContext, id: string, alt: string) {
    try {
      return await this._mediaService.saveMediaInformation(
        context.organization.id,
        {
          id,
          alt,
          thumbnail: undefined,
          thumbnailTimestamp: undefined,
        }
      );
    } catch (err) {
      if (
        (err instanceof HttpException && err.getStatus() < 500) ||
        (err as any)?.code === 'P2025'
      ) {
        return null;
      }
      throw err;
    }
  }

  private async finishAlt(
    context: TelegramBotContext,
    media: { id: string; originalName?: string; path: string; alt?: string },
    state: Record<string, any>,
    text: string
  ) {
    const edited = state.prompt
      ? await telegramBotClient
          .editMessageText(text, {
            chat_id: context.chatId,
            message_id: state.prompt,
            reply_markup: { inline_keyboard: [] },
          })
          .then(() => true)
          .catch(() => false)
      : false;
    if (!edited) {
      await telegramBotClient.sendMessage(context.chatId, text);
    }

    if (state.mediaMessage) {
      await this.refreshMedia(context, media, state.mediaMessage);
    }
  }

  private async refreshMedia(
    context: TelegramBotContext,
    media: { id: string; originalName?: string; path: string; alt?: string },
    messageId: number
  ) {
    const edited = await telegramBotClient
      .editMessageCaption(this.caption(media), {
        chat_id: context.chatId,
        message_id: messageId,
        reply_markup: this.buttons(media.id),
      })
      .then(() => true)
      .catch(() => false);
    if (edited) {
      return;
    }

    const deleted = await telegramBotClient
      .deleteMessage(context.chatId, messageId)
      .then(() => true)
      .catch(() => false);
    if (deleted) {
      await this.send(context, media);
    }
  }

  private caption(media: {
    originalName?: string;
    path: string;
    alt?: string;
  }) {
    return [this.label(media), ...(media.alt ? [`Teks alt: ${media.alt}`] : [])]
      .join('\n')
      .slice(0, 1024);
  }

  private escapeSearch(search: string) {
    return search.replace(/[\\%_]/g, '\\$&');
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
        [{ text: '✏️ Teks alt', callback_data: `${this.name}:alt:${id}` }],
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
      this.escapeSearch(search)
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
    const caption = this.caption(media);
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

    let sent = await telegramBotClient[method](
      context.chatId,
      file,
      options,
      fileOptions
    )
      .then(() => true)
      .catch(() => false);
    if (!sent && method !== 'sendDocument') {
      sent = await telegramBotClient
        .sendDocument(context.chatId, file, options, fileOptions)
        .then(() => true)
        .catch(() => false);
    }

    if (!sent) {
      await telegramBotClient.sendMessage(
        context.chatId,
        `${caption}\n\nFile ini tidak bisa dikirim lewat Telegram, buka langsung di Postiz ya: ${media.path}`,
        { reply_markup, disable_web_page_preview: true }
      );
    }
  }
}
