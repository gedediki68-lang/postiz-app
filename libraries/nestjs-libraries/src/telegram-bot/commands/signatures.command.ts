import { HttpException, Injectable } from '@nestjs/common';
import TelegramBot from 'node-telegram-bot-api';
import { sortBy } from 'lodash';
import { telegramBotClient } from '@gitroom/nestjs-libraries/telegram-bot/telegram.bot.client';
import {
  TelegramBotCommandInterface,
  TelegramBotContext,
} from '@gitroom/nestjs-libraries/telegram-bot/telegram.bot.command.interface';
import { htmlToText } from '@gitroom/nestjs-libraries/telegram-bot/telegram.bot.helpers';
import { SignatureService } from '@gitroom/nestjs-libraries/database/prisma/signatures/signature.service';
import { TelegramBotService } from '@gitroom/nestjs-libraries/database/prisma/telegram-bot/telegram-bot.service';

type Signature = { id: string; content: string; autoAdd: boolean };

@Injectable()
export class SignaturesCommand implements TelegramBotCommandInterface {
  constructor(
    private _signatureService: SignatureService,
    private _telegramBotService: TelegramBotService
  ) {}
  name = 'signatures';
  description = 'Atur tanda tangan postingan';

  async run(context: TelegramBotContext) {
    this.check(context);
    const { text, reply_markup } = this.list(await this.signatures(context), 0);
    await telegramBotClient.sendMessage(context.chatId, text, { reply_markup });
  }

  async callback(
    context: TelegramBotContext,
    data: string,
    query: TelegramBot.CallbackQuery
  ) {
    this.check(context);
    const [action, id] = data.split(':');
    const show = (view: {
      text: string;
      reply_markup: TelegramBot.InlineKeyboardMarkup;
    }) =>
      telegramBotClient
        .editMessageText(view.text, {
          chat_id: context.chatId,
          message_id: query.message.message_id,
          reply_markup: view.reply_markup,
        })
        .catch(() => {});

    if (action === 'add') {
      await this._telegramBotService.setInput(context.chatId, this.name, {
        action: 'add',
      });
      await telegramBotClient.sendMessage(
        context.chatId,
        'Ketik teks untuk tanda tangan barunya ya, contoh: Hormat kami, Tim Toko Barokah. Ketik /cancel untuk batal.'
      );
      return;
    }

    const signatures = await this.signatures(context);
    if (action === 'page') {
      await show(this.list(signatures, parseInt(id) || 0));
      return;
    }

    const signature = signatures.find((p) => p.id === id);
    if (!signature) {
      await show(this.list(signatures, 0));
      return 'Tanda tangan ini sudah tidak ada. Ini daftar terbarunya.';
    }

    if (action === 'edit') {
      await this._telegramBotService.setInput(context.chatId, this.name, {
        action: 'edit',
        id: signature.id,
      });
      await telegramBotClient.sendMessage(
        context.chatId,
        'Ketik teks baru untuk tanda tangan ini ya, contoh: Hormat kami, Tim Toko Barokah. Ketik /cancel untuk batal.'
      );
      return;
    }

    if (action === 'default') {
      await this._signatureService.createOrUpdateSignature(
        context.organization.id,
        { content: signature.content, autoAdd: !signature.autoAdd },
        signature.id
      );
      await show(
        this.view(
          await this.signatures(context),
          signature.id,
          signature.autoAdd
            ? 'Tanda tangan ini tidak akan ditambahkan ke postingan baru lagi.'
            : 'Tanda tangan ini sekarang otomatis ditambahkan ke setiap postingan baru.'
        )
      );
      return;
    }

    if (action === 'delete') {
      await show({
        text: [
          'Hapus tanda tangan ini?',
          '',
          this.text(signature.content, 1000),
        ].join('\n'),
        reply_markup: {
          inline_keyboard: [
            [
              {
                text: '🗑 Ya, hapus',
                callback_data: `${this.name}:confirm:${signature.id}`,
              },
              {
                text: '🔙 Kembali',
                callback_data: `${this.name}:view:${signature.id}`,
              },
            ],
          ],
        },
      });
      return;
    }

    if (action === 'confirm') {
      await this._signatureService.deleteSignature(
        context.organization.id,
        signature.id
      );
      await show(
        this.list(
          signatures.filter((p) => p.id !== signature.id),
          Math.floor(signatures.indexOf(signature) / 8),
          'Tanda tangan berhasil dihapus.'
        )
      );
      return;
    }

    await show(this.view(signatures, signature.id));
  }

  async input(
    context: TelegramBotContext,
    message: TelegramBot.Message,
    state: Record<string, any>
  ) {
    const text = (message.text || '').replace(/\r/g, '');
    if (!text.trim()) {
      await telegramBotClient.sendMessage(
        context.chatId,
        'Kirim tanda tangannya sebagai pesan teks ya, contoh: Hormat kami, Tim Toko Barokah. Ketik /cancel untuk batal.'
      );
      return;
    }

    const signature = (await this.signatures(context)).find(
      (p) => p.id === state.id
    );
    if (state.action === 'edit' && !signature) {
      await this._telegramBotService.clearInput(context.chatId);
      await telegramBotClient.sendMessage(
        context.chatId,
        'Tanda tangan ini sudah tidak ada. Ketik /signatures untuk melihat daftar terbaru ya.'
      );
      return;
    }

    const { id } = await this._signatureService.createOrUpdateSignature(
      context.organization.id,
      { content: text, autoAdd: !!signature?.autoAdd },
      signature?.id
    );
    await this._telegramBotService.clearInput(context.chatId);

    const view = this.view(
      await this.signatures(context),
      id,
      signature
        ? 'Tanda tangan berhasil diubah.'
        : 'Tanda tangan berhasil ditambahkan.'
    );
    await telegramBotClient.sendMessage(context.chatId, view.text, {
      reply_markup: view.reply_markup,
    });
  }

  private check(context: TelegramBotContext) {
    const tier =
      // @ts-ignore
      context.organization.subscription?.subscriptionTier ||
      (!process.env.STRIPE_PUBLISHABLE_KEY ? 'ULTIMATE' : 'FREE');

    if (tier === 'FREE') {
      throw new HttpException(
        'Tanda tangan tidak termasuk di paket gratis. Upgrade paketmu di Postiz dulu ya untuk bisa memakainya.',
        400
      );
    }
  }

  private async signatures(context: TelegramBotContext): Promise<Signature[]> {
    return sortBy(
      await this._signatureService.getSignaturesByOrgId(
        context.organization.id
      ),
      (p) => +new Date(p.createdAt)
    );
  }

  private text(content: string, max: number, line = false) {
    const text = /<p[\s>]/i.test(content || '')
      ? htmlToText(content)
      : (content || '').trim();
    const value = line ? text.replace(/\s+/g, ' ') : text;
    return (
      (value.length > max ? `${value.slice(0, max - 3)}...` : value) ||
      '(kosong)'
    );
  }

  private list(signatures: Signature[], page: number, notice?: string) {
    const pages = Math.max(1, Math.ceil(signatures.length / 8));
    const current = Math.min(Math.max(page, 0), pages - 1);
    const items = signatures.slice(current * 8, current * 8 + 8);

    return {
      text: [
        ...(notice ? [notice, ''] : []),
        ...(signatures.length
          ? [
              `Tanda tangan kamu (${signatures.length}):`,
              '',
              ...items.map(
                (p, index) =>
                  `${current * 8 + index + 1}. ${this.text(
                    p.content,
                    60,
                    true
                  )}${p.autoAdd ? ' (otomatis)' : ''}`
              ),
              ...(pages > 1
                ? ['', `Halaman ${current + 1} dari ${pages}`]
                : []),
              '',
              'Tanda tangan yang bertanda (otomatis) selalu ditambahkan ke setiap postingan baru.',
            ]
          : [
              'Kamu belum punya tanda tangan. Tanda tangan adalah teks yang ditempel di akhir postingan kamu, misalnya ajakan follow atau kontak bisnismu. Yuk tambah satu, ketuk tombol di bawah.',
            ]),
      ].join('\n'),
      reply_markup: {
        inline_keyboard: [
          ...items.map((p, index) => [
            {
              text: `${current * 8 + index + 1}. ${this.text(
                p.content,
                40,
                true
              )}`,
              callback_data: `${this.name}:view:${p.id}`,
            },
          ]),
          [
            ...(current > 0
              ? [
                  {
                    text: '◀️ Sebelumnya',
                    callback_data: `${this.name}:page:${current - 1}`,
                  },
                ]
              : []),
            ...(current < pages - 1
              ? [
                  {
                    text: '▶️ Berikutnya',
                    callback_data: `${this.name}:page:${current + 1}`,
                  },
                ]
              : []),
          ],
          [
            {
              text: '➕ Tambah tanda tangan',
              callback_data: `${this.name}:add`,
            },
          ],
        ].filter((p) => p.length),
      },
    };
  }

  private view(signatures: Signature[], id: string, notice?: string) {
    const index = signatures.findIndex((p) => p.id === id);
    const signature = signatures[index];
    if (!signature) {
      return this.list(signatures, 0, notice);
    }

    return {
      text: [
        ...(notice ? [notice, ''] : []),
        `Tanda tangan ${index + 1} dari ${signatures.length}${
          signature.autoAdd ? ', ditambahkan ke setiap postingan baru' : ''
        }`,
        '',
        this.text(signature.content, 3500),
      ].join('\n'),
      reply_markup: {
        inline_keyboard: [
          [
            { text: '✏️ Ubah', callback_data: `${this.name}:edit:${id}` },
            {
              text: signature.autoAdd
                ? '❌ Matikan otomatis'
                : '✅ Jadikan otomatis',
              callback_data: `${this.name}:default:${id}`,
            },
            { text: '🗑 Hapus', callback_data: `${this.name}:delete:${id}` },
          ],
          [
            {
              text: '🔙 Kembali ke daftar',
              callback_data: `${this.name}:page:${Math.floor(index / 8)}`,
            },
          ],
        ],
      },
    };
  }
}
