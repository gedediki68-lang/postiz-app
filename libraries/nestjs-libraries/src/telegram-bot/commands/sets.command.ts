import { HttpException, Injectable } from '@nestjs/common';
import TelegramBot from 'node-telegram-bot-api';
import { uniq } from 'lodash';
import dayjs from 'dayjs';
import utc from 'dayjs/plugin/utc';
import { telegramBotClient } from '@gitroom/nestjs-libraries/telegram-bot/telegram.bot.client';
import {
  TelegramBotCommandInterface,
  TelegramBotContext,
} from '@gitroom/nestjs-libraries/telegram-bot/telegram.bot.command.interface';
import {
  cut,
  htmlToText,
  providerName,
  textToHtml,
} from '@gitroom/nestjs-libraries/telegram-bot/telegram.bot.helpers';
import { SetsService } from '@gitroom/nestjs-libraries/database/prisma/sets/sets.service';
import { IntegrationService } from '@gitroom/nestjs-libraries/database/prisma/integrations/integration.service';
import { IntegrationManager } from '@gitroom/nestjs-libraries/integrations/integration.manager';
import {
  TelegramBotDraft,
  TelegramBotService,
} from '@gitroom/nestjs-libraries/database/prisma/telegram-bot/telegram-bot.service';
import { makeId } from '@gitroom/nestjs-libraries/services/make.is';

dayjs.extend(utc);

type PostSet = { id: string; name: string; content: string };

@Injectable()
export class SetsCommand implements TelegramBotCommandInterface {
  constructor(
    private _setsService: SetsService,
    private _integrationService: IntegrationService,
    private _integrationManager: IntegrationManager,
    private _telegramBotService: TelegramBotService
  ) {}
  name = 'sets';
  description = 'Pakai dan kelola set postingan tersimpan';

  async run(context: TelegramBotContext) {
    this.check(context);
    const { text, reply_markup } = await this.list(
      context,
      await this.sets(context),
      0
    );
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

    if (action === 'save') {
      await this.content(context, await this.draft(context));
      await this._telegramBotService.setInput(context.chatId, this.name, {
        action: 'save',
      });
      await telegramBotClient.sendMessage(
        context.chatId,
        'Ketik nama untuk set baru, misalnya: Promo akhir bulan. Ketik /cancel untuk batal.'
      );
      return;
    }

    const sets = await this.sets(context);
    if (action === 'page') {
      await show(await this.list(context, sets, parseInt(id) || 0));
      return;
    }

    const set = sets.find((p) => p.id === id);
    if (!set) {
      await show(await this.list(context, sets, 0));
      return 'Set ini sudah tidak ada. Buka /sets lagi untuk memilih set lain.';
    }

    if (action === 'use' && (await this.draft(context))) {
      await show({
        text: `Kamu sedang menulis postingan. Isi set ${cut(
          set.name,
          100
        )} akan menggantikan postingan itu.`,
        reply_markup: {
          inline_keyboard: [
            [
              {
                text: '🔄 Ganti postinganku',
                callback_data: `${this.name}:load:${set.id}`,
              },
              {
                text: '🔙 Kembali',
                callback_data: `${this.name}:view:${set.id}`,
              },
            ],
          ],
        },
      });
      return;
    }

    if (action === 'use' || action === 'load') {
      const { draft, missing } = await this.toDraft(context, set);
      await this._telegramBotService.saveDraft(context.chatId, draft);
      await show({
        text: [
          `Set ${cut(set.name, 100)} sekarang menjadi postingan kamu.`,
          ...this.unavailable(missing),
          'Buka postingannya untuk cek ulang dan pilih waktu terbit.',
        ].join('\n'),
        reply_markup: {
          inline_keyboard: [
            [{ text: '📝 Lihat postingan', callback_data: 'post:show' }],
          ],
        },
      });
      return;
    }

    if (action === 'rename') {
      await this._telegramBotService.setInput(context.chatId, this.name, {
        action: 'rename',
        id: set.id,
      });
      await telegramBotClient.sendMessage(
        context.chatId,
        `Ketik nama baru untuk set ${cut(
          set.name,
          100
        )}, misalnya: Promo Ramadan. Ketik /cancel untuk batal.`
      );
      return;
    }

    if (action === 'update') {
      await this.content(context, await this.draft(context));
      await show({
        text: `Ganti akun, pengaturan, dan teks di set ${cut(
          set.name,
          100
        )} dengan postingan yang sedang kamu tulis?`,
        reply_markup: {
          inline_keyboard: [
            [
              {
                text: '✅ Ya, ganti',
                callback_data: `${this.name}:write:${set.id}`,
              },
              {
                text: '🔙 Kembali',
                callback_data: `${this.name}:view:${set.id}`,
              },
            ],
          ],
        },
      });
      return;
    }

    if (action === 'write') {
      const content = await this.content(context, await this.draft(context));
      await this._setsService.createSet(context.organization.id, {
        id: set.id,
        name: set.name,
        content,
      });
      await show(
        await this.view(
          context,
          sets.map((p) => (p.id === set.id ? { ...p, content } : p)),
          set.id,
          'Set berhasil diperbarui dengan postingan kamu.'
        )
      );
      return;
    }

    if (action === 'delete') {
      await show({
        text: `Hapus set ${cut(
          set.name,
          100
        )}? Tindakan ini tidak bisa dibatalkan.`,
        reply_markup: {
          inline_keyboard: [
            [
              {
                text: '🗑 Ya, hapus',
                callback_data: `${this.name}:confirm:${set.id}`,
              },
              {
                text: '🔙 Kembali',
                callback_data: `${this.name}:view:${set.id}`,
              },
            ],
          ],
        },
      });
      return;
    }

    if (action === 'confirm') {
      await this._setsService.deleteSet(context.organization.id, set.id);
      await show(
        await this.list(
          context,
          sets.filter((p) => p.id !== set.id),
          Math.floor(sets.indexOf(set) / 8),
          `Set ${cut(set.name, 100)} berhasil dihapus.`
        )
      );
      return;
    }

    await show(await this.view(context, sets, set.id));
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
        'Ketik nama set sebagai pesan teks, misalnya: Promo akhir bulan. Ketik /cancel untuk batal.'
      );
      return;
    }

    await this._telegramBotService.clearInput(context.chatId);
    const set = (await this.sets(context)).find((p) => p.id === state.id);
    if (state.action === 'rename' && !set) {
      await telegramBotClient.sendMessage(
        context.chatId,
        'Set ini sudah tidak ada. Buka /sets lagi untuk memilih set lain.'
      );
      return;
    }

    const { id } = await this._setsService.createSet(context.organization.id, {
      ...(set ? { id: set.id } : {}),
      name,
      content: set
        ? set.content
        : await this.content(context, await this.draft(context)),
    });

    const view = await this.view(
      context,
      await this.sets(context),
      id,
      set
        ? 'Nama set berhasil diganti.'
        : 'Set berhasil disimpan dan siap dipakai.'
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
        'Set tidak tersedia di paket gratis. Upgrade paket kamu di Postiz dulu, lalu coba lagi.',
        400
      );
    }
  }

  private sets(context: TelegramBotContext): Promise<PostSet[]> {
    return this._setsService.getSets(context.organization.id);
  }

  private draft(context: TelegramBotContext) {
    return this._telegramBotService.getDraft(
      context.chatId,
      context.organization.id
    );
  }

  private async integrations(context: TelegramBotContext) {
    return (
      await this._integrationService.getIntegrationsList(
        context.organization.id
      )
    ).filter((p) => !p.disabled && !p.inBetweenSteps && !p.refreshNeeded);
  }

  private unavailable(count: number) {
    return count
      ? [
          count === 1
            ? '1 akun di set ini tidak tersedia lagi.'
            : `${count} akun di set ini tidak tersedia lagi.`,
        ]
      : [];
  }

  private parse(content: string) {
    let value: any;
    try {
      value = JSON.parse(content);
    } catch (err) {}

    const posts: any[] = (
      Array.isArray(value?.posts) ? value.posts : []
    ).filter((p: any) => p && typeof p === 'object');
    const values: TelegramBotDraft['values'] = (
      Array.isArray(posts[0]?.value) ? posts[0].value : []
    )
      .filter((p: any) => p && typeof p === 'object')
      .map((p: any) => ({
        content:
          typeof p.content !== 'string'
            ? ''
            : /<p[\s>]/i.test(p.content)
            ? p.content
            : textToHtml(p.content),
        media: (Array.isArray(p.image)
          ? p.image
          : Array.isArray(p.media)
          ? p.media
          : []
        )
          .filter(
            (m: any) => typeof m?.id === 'string' && typeof m?.path === 'string'
          )
          .map((m: any) => ({
            id: m.id,
            path: m.path,
            ...(m.thumbnail ? { thumbnail: m.thumbnail } : {}),
            ...(m.alt ? { alt: m.alt } : {}),
          })),
      }));

    return {
      posts,
      ids: uniq(
        posts.map((p) => p.integration?.id).filter((p) => typeof p === 'string')
      ) as string[],
      values,
      tags: (Array.isArray(value?.tags) ? value.tags : [])
        .filter(
          (p: any) =>
            typeof p?.value === 'string' && typeof p?.label === 'string'
        )
        .map((p: any) => ({
          value: p.value,
          label: p.label,
        })) as TelegramBotDraft['tags'],
      inter:
        typeof value?.inter === 'number' && value.inter > 0
          ? (value.inter as number)
          : undefined,
    };
  }

  private async toDraft(context: TelegramBotContext, set: PostSet) {
    const { posts, ids, values, tags, inter } = this.parse(set.content);
    const integrations = await this.integrations(context);
    const selected = ids.filter((id) => integrations.some((p) => p.id === id));

    const draft: TelegramBotDraft = {
      organization: context.organization.id,
      values: values.length ? values : [{ content: '', media: [] }],
      selected,
      settings: Object.fromEntries(
        selected.map((id) => [
          id,
          posts.find((p) => p.integration?.id === id)?.settings || {},
        ])
      ),
      tags,
      ...(inter ? { repeat: inter } : {}),
    };

    return { draft, missing: ids.length - selected.length };
  }

  private async content(
    context: TelegramBotContext,
    draft: TelegramBotDraft | null
  ) {
    if (!draft) {
      throw new HttpException(
        'Kamu belum menulis postingan. Kirim teks, foto, atau video dulu untuk membuat postingan, lalu simpan sebagai set.',
        400
      );
    }

    const integrations = await this.integrations(context);
    const selected = draft.selected.filter((id) =>
      integrations.some((p) => p.id === id)
    );
    if (!selected.length) {
      throw new HttpException(
        'Pilih minimal satu akun di postingan kamu, lalu coba simpan sebagai set lagi.',
        400
      );
    }

    if (
      !draft.values.length ||
      draft.values.some((p) => !htmlToText(p.content) && !p.media?.length)
    ) {
      throw new HttpException(
        'Postingan kamu masih kosong. Tambahkan minimal satu huruf atau satu gambar, lalu coba lagi.',
        400
      );
    }

    const group = makeId(10);
    const value = draft.values.map((p) => {
      const media = (p.media || []).map(({ id, path, alt, thumbnail }) => ({
        id,
        path,
        alt,
        thumbnail,
      }));
      return {
        id: makeId(10),
        content: p.content,
        delay: 0,
        image: media,
        media,
      };
    });

    return JSON.stringify({
      type: 'draft',
      ...(draft.repeat ? { inter: draft.repeat } : {}),
      tags: draft.tags || [],
      shortLink: !!draft.shortLink,
      date: draft.date || dayjs.utc().format('YYYY-MM-DDTHH:mm:ss'),
      posts: selected.map((integration) => {
        const { automationId, ...settings } =
          draft.settings?.[integration] || {};
        return {
          integration: { id: integration },
          group,
          automationId: automationId || '',
          settings,
          value,
        };
      }),
    });
  }

  private async list(
    context: TelegramBotContext,
    sets: PostSet[],
    page: number,
    notice?: string
  ) {
    const draft = await this.draft(context);
    const pages = Math.max(1, Math.ceil(sets.length / 8));
    const current = Math.min(Math.max(page, 0), pages - 1);
    const items = sets.slice(current * 8, current * 8 + 8);

    return {
      text: [
        ...(notice ? [notice, ''] : []),
        ...(sets.length
          ? [
              `Set kamu (${sets.length}):`,
              '',
              ...items.map(
                (p, index) => `${current * 8 + index + 1}. ${cut(p.name, 80)}`
              ),
              ...(pages > 1
                ? ['', `Halaman ${current + 1} dari ${pages}`]
                : []),
              '',
              'Buka salah satu set untuk membuat postingan baru darinya.',
            ]
          : [
              'Kamu belum punya set. Set menyimpan akun, pengaturan, dan teks postingan supaya bisa kamu pakai lagi.',
              draft
                ? 'Simpan postingan yang sedang kamu tulis sebagai set lewat tombol di bawah.'
                : 'Tulis postingan dulu, lalu simpan di sini sebagai set.',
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
          ...(draft
            ? [
                [
                  {
                    text: '📦 Simpan postingan jadi set',
                    callback_data: `${this.name}:save`,
                  },
                ],
              ]
            : []),
        ].filter((p) => p.length),
      },
    };
  }

  private async view(
    context: TelegramBotContext,
    sets: PostSet[],
    id: string,
    notice?: string
  ) {
    const index = sets.findIndex((p) => p.id === id);
    const set = sets[index];
    if (!set) {
      return this.list(context, sets, 0, notice);
    }

    const { ids, values, tags, inter } = this.parse(set.content);
    const integrations = await this.integrations(context);
    const channels = ids
      .map((p) => integrations.find((i) => i.id === p))
      .filter((p) => p);
    const media = values.reduce((all, p) => all + p.media.length, 0);
    const draft = await this.draft(context);

    return {
      text: [
        ...(notice ? [notice, ''] : []),
        `Set: ${cut(set.name, 200)}`,
        `Akun: ${
          channels
            .map(
              (p) =>
                `${p.customName || p.name} (${providerName(
                  this._integrationManager,
                  p.providerIdentifier
                )})`
            )
            .join(', ') || 'tidak ada'
        }`,
        ...this.unavailable(ids.length - channels.length),
        ...(tags.length ? [`Tag: ${tags.map((p) => p.label).join(', ')}`] : []),
        ...(inter ? [`Berulang setiap ${inter} hari`] : []),
        '',
        htmlToText(values[0]?.content, 1500) || '(tanpa teks)',
        ...(values.length > 1 ? [`Utas: ${values.length} bagian`] : []),
        ...(media ? [`Media: ${media}`] : []),
      ]
        .join('\n')
        .slice(0, 4000),
      reply_markup: {
        inline_keyboard: [
          [
            { text: '📦 Pakai', callback_data: `${this.name}:use:${set.id}` },
            {
              text: '✏️ Ubah nama',
              callback_data: `${this.name}:rename:${set.id}`,
            },
            { text: '🗑 Hapus', callback_data: `${this.name}:delete:${set.id}` },
          ],
          ...(draft
            ? [
                [
                  {
                    text: '🔄 Ganti isi dengan postinganku',
                    callback_data: `${this.name}:update:${set.id}`,
                  },
                ],
              ]
            : []),
          [
            {
              text: '🔙 Kembali ke set',
              callback_data: `${this.name}:page:${Math.floor(index / 8)}`,
            },
          ],
        ],
      },
    };
  }
}
