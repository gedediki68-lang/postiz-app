import { Injectable } from '@nestjs/common';
import TelegramBot from 'node-telegram-bot-api';
import { chunk, sortBy } from 'lodash';
import { telegramBotClient } from '@gitroom/nestjs-libraries/telegram-bot/telegram.bot.client';
import {
  TelegramBotCommandInterface,
  TelegramBotContext,
} from '@gitroom/nestjs-libraries/telegram-bot/telegram.bot.command.interface';
import { cut } from '@gitroom/nestjs-libraries/telegram-bot/telegram.bot.helpers';
import { PostsService } from '@gitroom/nestjs-libraries/database/prisma/posts/posts.service';
import { TelegramBotService } from '@gitroom/nestjs-libraries/database/prisma/telegram-bot/telegram-bot.service';

type Tag = { id: string; name: string; color: string };

const colors = [
  { name: 'Merah', value: '#942828' },
  { name: 'Oranye', value: '#c2410c' },
  { name: 'Kuning', value: '#a16207' },
  { name: 'Hijau', value: '#15803d' },
  { name: 'Tosca', value: '#0f766e' },
  { name: 'Biru', value: '#1d4ed8' },
  { name: 'Ungu', value: '#612bd3' },
  { name: 'Merah muda', value: '#be185d' },
  { name: 'Abu-abu', value: '#4b5563' },
];

@Injectable()
export class TagsCommand implements TelegramBotCommandInterface {
  constructor(
    private _postsService: PostsService,
    private _telegramBotService: TelegramBotService
  ) {}
  name = 'tags';
  description = 'Kelola tag postingan kamu';

  async run(context: TelegramBotContext) {
    const { text, reply_markup } = this.list(await this.tags(context), 0);
    await telegramBotClient.sendMessage(context.chatId, text, { reply_markup });
  }

  async callback(
    context: TelegramBotContext,
    data: string,
    query: TelegramBot.CallbackQuery
  ) {
    const [action, id, value] = data.split(':');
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
        'Ketik nama tag baru, misalnya: Promo. Ketik /cancel untuk batal.'
      );
      return;
    }

    if (action === 'new' || action === 'cancel') {
      const pending = await this._telegramBotService.getInput(context.chatId);
      const name =
        pending?.command === this.name && pending.state.action === 'color'
          ? (pending.state.name as string)
          : '';
      if (name) {
        await this._telegramBotService.clearInput(context.chatId);
      }

      const tags = await this.tags(context);
      if (action === 'cancel' || !name) {
        await show(
          this.list(tags, 0, name ? 'Tag belum ditambahkan.' : undefined)
        );
        return action === 'new'
          ? 'Pilihan ini sudah tidak tersedia. Coba buat tag baru lagi.'
          : undefined;
      }

      if (this.exists(tags, name)) {
        await show(this.list(tags, 0));
        return `Tag dengan nama ${cut(name, 100)} sudah ada.`;
      }

      const created = await this._postsService.createTag(
        context.organization.id,
        { name, color: (colors[+id] || colors[0]).value }
      );
      await show(
        this.view(
          [...tags, created],
          created,
          `Tag ${cut(name, 100)} berhasil ditambahkan.`
        )
      );
      return;
    }

    const tags = await this.tags(context);
    if (action === 'page') {
      await show(this.list(tags, parseInt(id) || 0));
      return;
    }

    const tag = tags.find((p) => p.id === id);
    if (!tag) {
      await show(this.list(tags, 0));
      return 'Tag ini sudah tidak ada. Buka /tags lagi untuk memilih tag lain.';
    }

    if (action === 'rename') {
      await this._telegramBotService.setInput(context.chatId, this.name, {
        action: 'rename',
        id: tag.id,
      });
      await telegramBotClient.sendMessage(
        context.chatId,
        `Ketik nama baru untuk tag ${cut(
          tag.name,
          100
        )}, misalnya: Ide konten. Ketik /cancel untuk batal.`
      );
      return;
    }

    if (action === 'color') {
      await show({
        text: `Pilih warna baru untuk tag ${cut(
          tag.name,
          100
        )}. Warna sekarang: ${this.color(tag.color)}.`,
        reply_markup: this.palette(`${this.name}:set:${tag.id}`, {
          text: '🔙 Kembali',
          callback_data: `${this.name}:view:${tag.id}`,
        }),
      });
      return;
    }

    if (action === 'set' && colors[+value]) {
      await this._postsService.editTag(tag.id, context.organization.id, {
        name: tag.name,
        color: colors[+value].value,
      });
      await show(
        this.view(
          tags,
          { ...tag, color: colors[+value].value },
          'Warna tag berhasil diganti.'
        )
      );
      return;
    }

    if (action === 'delete') {
      await show({
        text: `Hapus tag ${cut(
          tag.name,
          100
        )}? Tag ini juga akan dihapus dari semua postingan yang memakainya.`,
        reply_markup: {
          inline_keyboard: [
            [
              {
                text: '🗑 Ya, hapus',
                callback_data: `${this.name}:confirm:${tag.id}`,
              },
              {
                text: '🔙 Kembali',
                callback_data: `${this.name}:view:${tag.id}`,
              },
            ],
          ],
        },
      });
      return;
    }

    if (action === 'confirm') {
      await this._postsService.deleteTag(tag.id, context.organization.id);
      await show(
        this.list(
          tags.filter((p) => p.id !== tag.id),
          this.page(tags, tag),
          `Tag ${cut(tag.name, 100)} berhasil dihapus.`
        )
      );
      return;
    }

    await show(this.view(tags, tag));
  }

  async input(
    context: TelegramBotContext,
    message: TelegramBot.Message,
    state: Record<string, any>
  ) {
    const name = (message.text || '').replace(/\s+/g, ' ').trim();
    if (!name) {
      await telegramBotClient.sendMessage(
        context.chatId,
        'Ketik nama tag sebagai pesan teks, misalnya: Promo. Ketik /cancel untuk batal.'
      );
      return;
    }

    const tags = await this.tags(context);
    const tag = tags.find((p) => p.id === state.id);
    if (state.action === 'rename' && !tag) {
      await this._telegramBotService.clearInput(context.chatId);
      await telegramBotClient.sendMessage(
        context.chatId,
        'Tag ini sudah tidak ada. Buka /tags lagi untuk memilih tag lain.'
      );
      return;
    }

    if (this.exists(tags, name, tag?.id)) {
      await telegramBotClient.sendMessage(
        context.chatId,
        `Tag dengan nama ${cut(
          name,
          100
        )} sudah ada. Ketik nama lain, misalnya: Ide konten. Ketik /cancel untuk batal.`
      );
      return;
    }

    if (tag) {
      await this._postsService.editTag(tag.id, context.organization.id, {
        name,
        color: tag.color,
      });
      await this._telegramBotService.clearInput(context.chatId);
      const { text, reply_markup } = this.view(
        tags,
        { ...tag, name },
        'Nama tag berhasil diganti.'
      );
      await telegramBotClient.sendMessage(context.chatId, text, {
        reply_markup,
      });
      return;
    }

    await this._telegramBotService.setInput(context.chatId, this.name, {
      action: 'color',
      name,
    });
    await telegramBotClient.sendMessage(
      context.chatId,
      `Pilih warna untuk tag ${cut(
        name,
        100
      )}. Kalau mau mengubah namanya, ketik nama baru, misalnya: Ide konten. Ketik /cancel untuk batal.`,
      {
        reply_markup: this.palette(`${this.name}:new`, {
          text: '❌ Batal',
          callback_data: `${this.name}:cancel`,
        }),
      }
    );
  }

  private async tags(context: TelegramBotContext): Promise<Tag[]> {
    return sortBy(
      await this._postsService.getTags(context.organization.id),
      (p) => +new Date(p.createdAt)
    );
  }

  private exists(tags: Tag[], name: string, id?: string) {
    return tags.some(
      (p) => p.id !== id && p.name.toLowerCase() === name.toLowerCase()
    );
  }

  private color(value: string) {
    return (
      colors.find((p) => p.value === (value || '').toLowerCase())?.name ||
      value ||
      'tanpa warna'
    );
  }

  private page(tags: Tag[], tag: Tag) {
    return Math.floor(Math.max(tags.indexOf(tag), 0) / 8);
  }

  private palette(prefix: string, back: TelegramBot.InlineKeyboardButton) {
    return {
      inline_keyboard: [
        ...chunk(
          colors.map((p, index) => ({
            text: p.name,
            callback_data: `${prefix}:${index}`,
          })),
          3
        ),
        [back],
      ],
    };
  }

  private list(tags: Tag[], page: number, notice?: string) {
    const pages = Math.max(1, Math.ceil(tags.length / 8));
    const current = Math.min(Math.max(page, 0), pages - 1);
    const items = tags.slice(current * 8, current * 8 + 8);

    return {
      text: [
        ...(notice ? [notice, ''] : []),
        ...(tags.length
          ? [
              `Tag kamu (${tags.length}):`,
              '',
              ...items.map(
                (p, index) =>
                  `${current * 8 + index + 1}. ${cut(
                    p.name,
                    60
                  )} - ${this.color(p.color)}`
              ),
              ...(pages > 1
                ? ['', `Halaman ${current + 1} dari ${pages}`]
                : []),
            ]
          : [
              'Kamu belum punya tag. Tag memberi label pada postingan di kalender. Tambahkan satu lewat tombol di bawah.',
            ]),
      ].join('\n'),
      reply_markup: {
        inline_keyboard: [
          ...items.map((p, index) => [
            {
              text: `${current * 8 + index + 1}. ${cut(p.name, 40)}`,
              callback_data: `${this.name}:view:${p.id}`,
            },
          ]),
          [
            ...(current > 0
              ? [
                  {
                    text: '🔙 Sebelumnya',
                    callback_data: `${this.name}:page:${current - 1}`,
                  },
                ]
              : []),
            ...(current < pages - 1
              ? [
                  {
                    text: '➡️ Berikutnya',
                    callback_data: `${this.name}:page:${current + 1}`,
                  },
                ]
              : []),
          ],
          [{ text: '➕ Tambah tag', callback_data: `${this.name}:add` }],
        ].filter((p) => p.length),
      },
    };
  }

  private view(tags: Tag[], tag: Tag, notice?: string) {
    return {
      text: [
        ...(notice ? [notice, ''] : []),
        `Tag: ${cut(tag.name, 1000)}`,
        `Warna: ${this.color(tag.color)}`,
      ].join('\n'),
      reply_markup: {
        inline_keyboard: [
          [
            {
              text: '✏️ Ubah nama',
              callback_data: `${this.name}:rename:${tag.id}`,
            },
            {
              text: '🎨 Ganti warna',
              callback_data: `${this.name}:color:${tag.id}`,
            },
            { text: '🗑 Hapus', callback_data: `${this.name}:delete:${tag.id}` },
          ],
          [
            {
              text: '🔙 Kembali ke tag',
              callback_data: `${this.name}:page:${this.page(
                tags,
                tags.find((p) => p.id === tag.id) || tag
              )}`,
            },
          ],
        ],
      },
    };
  }
}
