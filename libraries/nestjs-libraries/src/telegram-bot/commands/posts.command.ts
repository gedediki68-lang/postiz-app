import { HttpException, Injectable } from '@nestjs/common';
import TelegramBot from 'node-telegram-bot-api';
import { chunk, uniqBy } from 'lodash';
import dayjs from 'dayjs';
import utc from 'dayjs/plugin/utc';
import { telegramBotClient } from '@gitroom/nestjs-libraries/telegram-bot/telegram.bot.client';
import {
  TelegramBotCommandInterface,
  TelegramBotContext,
} from '@gitroom/nestjs-libraries/telegram-bot/telegram.bot.command.interface';
import {
  formatDate,
  htmlToText,
  parseDate,
  providerName,
} from '@gitroom/nestjs-libraries/telegram-bot/telegram.bot.helpers';
import { PostsService } from '@gitroom/nestjs-libraries/database/prisma/posts/posts.service';
import { IntegrationManager } from '@gitroom/nestjs-libraries/integrations/integration.manager';
import { TelegramBotService } from '@gitroom/nestjs-libraries/database/prisma/telegram-bot/telegram-bot.service';
import { ioRedis } from '@gitroom/nestjs-libraries/redis/redis.service';
import { PostListStateFilter } from '@gitroom/nestjs-libraries/dtos/posts/get.posts.list.dto';
import { expandPostsList } from '@gitroom/helpers/utils/posts.list.minify';

dayjs.extend(utc);

type Thread = Awaited<ReturnType<PostsService['getPostsRecursively']>>;

type Search = { keywords: string; cursors: number[] };

type ListView = {
  title: string;
  empty: string;
  posts: any[];
  back: string;
  prev: string;
  next: string;
  top: TelegramBot.InlineKeyboardButton[][];
  bottom: TelegramBot.InlineKeyboardButton[][];
};

const limit = 10;

const filters: Record<
  string,
  {
    name: string;
    title: string;
    empty: string;
    state?: PostListStateFilter;
  }
> = {
  upcoming: {
    name: 'Akan datang',
    title: 'Postingan yang akan datang',
    empty:
      'Belum ada postingan yang akan datang. Kirim pesan teks, foto, atau video ke sini untuk membuat postingan baru.',
    state: 'scheduled',
  },
  drafts: {
    name: 'Draf',
    title: 'Draf',
    empty:
      'Belum ada draf. Saat menulis postingan, pilih Simpan sebagai draf, lalu drafnya akan muncul di sini.',
    state: 'draft',
  },
  published: {
    name: 'Terbit',
    title: 'Postingan yang sudah terbit',
    empty:
      'Belum ada postingan yang terbit. Jadwalkan atau terbitkan postingan pertamamu, lalu hasilnya akan muncul di sini.',
    state: 'published',
  },
  failed: {
    name: 'Gagal',
    title: 'Postingan gagal dalam 30 hari terakhir',
    empty:
      'Tidak ada postingan yang gagal dalam 30 hari terakhir. Kalau nanti ada yang gagal, kamu bisa memperbaikinya dari sini.',
  },
};

const states: Record<string, string> = {
  QUEUE: 'Terjadwal',
  DRAFT: 'Draf',
  PUBLISHED: 'Terbit',
  ERROR: 'Gagal',
};

const excerpt = (html: string) => {
  const text = htmlToText(html).replace(/\s+/g, ' ');
  return (
    (text.length > 60 ? `${text.slice(0, 57)}...` : text) || '(tanpa teks)'
  );
};

const parseJson = (value: string | null) => {
  try {
    return JSON.parse(value || 'null');
  } catch (err) {
    return null;
  }
};

@Injectable()
export class PostsCommand implements TelegramBotCommandInterface {
  constructor(
    private _postsService: PostsService,
    private _integrationManager: IntegrationManager,
    private _telegramBotService: TelegramBotService
  ) {}
  name = 'posts';
  description = 'Lihat dan kelola postingan kamu';

  async run(context: TelegramBotContext, text: string) {
    const filter = text.toLowerCase();
    const { text: list, reply_markup } = await this.postsList(
      context,
      Object.keys(filters).includes(filter) ? filter : 'upcoming',
      0
    );
    await telegramBotClient.sendMessage(context.chatId, list, { reply_markup });
  }

  async search(context: TelegramBotContext, keywords: string) {
    const search: Search = { keywords, cursors: [0] };
    const { text, reply_markup } = await this.searchList(context, search, 0, 0);
    const { message_id } = await telegramBotClient.sendMessage(
      context.chatId,
      text,
      { reply_markup }
    );
    await this.saveSearch(context, message_id, search);
  }

  async callback(
    context: TelegramBotContext,
    data: string,
    query: TelegramBot.CallbackQuery
  ) {
    const [action, id, back = 'upcoming.0'] = data.split(':');
    const message = {
      chat_id: context.chatId,
      message_id: query.message.message_id,
    };

    if (action === 'list') {
      return this.showList(context, id, message);
    }

    const thread = await this.thread(context, id);
    const [post] = thread;
    if (!post) {
      await this.showList(context, back, message);
      return 'Postingan ini sudah tidak ada.';
    }

    if (action === 'schedule' && post.state === 'DRAFT') {
      const error = await this.validate(context, thread);
      if (error) {
        throw new HttpException(
          `Draf ini belum bisa dijadwalkan di ${post.integration.name}: ${error}\n\nKetuk Edit untuk memperbaikinya, lalu jadwalkan lagi.`,
          400
        );
      }
    }

    if (
      action === 'reschedule' ||
      (action === 'schedule' &&
        post.state === 'DRAFT' &&
        !dayjs.utc(post.publishDate).isAfter(dayjs.utc()))
    ) {
      await this._telegramBotService.setInput(context.chatId, this.name, {
        id: post.id,
        back,
        message: message.message_id,
        schedule: action === 'schedule',
      });
      await telegramBotClient.sendMessage(
        context.chatId,
        `${
          action === 'schedule'
            ? 'Tanggal draf ini sudah lewat. Kapan mau diterbitkan?'
            : post.state === 'DRAFT'
            ? 'Mau dipindah ke tanggal berapa? Postingan tetap berstatus draf.'
            : post.state === 'PUBLISHED'
            ? `Postingan ini sudah terbit. Kalau dijadwalkan ulang, postingan akan diterbitkan lagi di ${post.integration.name}. Kapan mau diterbitkan?`
            : 'Kapan postingan ini mau diterbitkan?'
        } Ketik tanggal dan jam dengan format YYYY-MM-DD HH:mm, contohnya ${this.example(
          context
        )}. Zona waktu kamu: ${context.timezone}. Ketik /cancel untuk batal.`
      );
      return;
    }

    if (action === 'confirm') {
      await this._postsService.deletePost(context.organization.id, post.group);
      await this.showList(context, back, message);
      return 'Postingan berhasil dihapus.';
    }

    const status =
      action === 'draft' && (post.state === 'QUEUE' || post.state === 'ERROR')
        ? 'draft'
        : action === 'schedule' && post.state === 'DRAFT'
        ? 'schedule'
        : '';
    if (status) {
      await this._postsService.changePostStatus(
        context.organization.id,
        post.id,
        status
      );
      post.state = status === 'draft' ? 'DRAFT' : 'QUEUE';
    }

    const { text, reply_markup } = await this.item(
      context,
      thread,
      back,
      action === 'delete'
    );
    await telegramBotClient
      .editMessageText(text, {
        ...message,
        reply_markup,
        disable_web_page_preview: true,
      })
      .catch(() => {});

    return status === 'draft'
      ? 'Postingan dipindahkan ke draf.'
      : status === 'schedule'
      ? 'Postingan berhasil dijadwalkan.'
      : '';
  }

  async input(
    context: TelegramBotContext,
    message: TelegramBot.Message,
    state: Record<string, any>
  ) {
    const date = parseDate(message.text, context.timezone);
    if (!date || !date.isAfter(dayjs.utc())) {
      await telegramBotClient.sendMessage(
        context.chatId,
        `${
          date ? 'Tanggal itu sudah lewat.' : 'Format tanggalnya belum benar.'
        } Ketik tanggal dan jam di masa depan dengan format YYYY-MM-DD HH:mm, contohnya ${this.example(
          context
        )}. Zona waktu kamu: ${context.timezone}. Ketik /cancel untuk batal.`
      );
      return;
    }

    await this._telegramBotService.clearInput(context.chatId);
    const [post] = await this.thread(context, state.id);
    if (!post) {
      throw new HttpException('Postingan ini sudah tidak ada.', 400);
    }

    await this._postsService.changeDate(
      context.organization.id,
      post.id,
      date.format('YYYY-MM-DDTHH:mm:ss'),
      'schedule'
    );
    const schedule = state.schedule && post.state === 'DRAFT';
    if (schedule) {
      await this._postsService.changePostStatus(
        context.organization.id,
        post.id,
        'schedule'
      );
    }

    const thread = await this.thread(context, post.id);
    if (thread.length && state.message) {
      const { text, reply_markup } = await this.item(
        context,
        thread,
        state.back
      );
      await telegramBotClient
        .editMessageText(text, {
          chat_id: context.chatId,
          message_id: state.message,
          reply_markup,
          disable_web_page_preview: true,
        })
        .catch(() => {});
    }

    await telegramBotClient.sendMessage(
      context.chatId,
      `${
        schedule
          ? 'Postingan dijadwalkan untuk'
          : post.state === 'DRAFT'
          ? 'Draf dipindahkan ke'
          : 'Jadwal postingan diubah ke'
      } ${formatDate(date.toDate(), context.timezone)} (${context.timezone}).`
    );
  }

  private example(context: TelegramBotContext) {
    return formatDate(
      dayjs.utc().add(1, 'day').startOf('hour').toDate(),
      context.timezone
    );
  }

  private async thread(context: TelegramBotContext, id: string) {
    if (!id) {
      return [] as Thread;
    }

    const posts = await this._postsService.getPostsRecursively(
      id,
      true,
      context.organization.id,
      true
    );
    return posts[0]?.parentPostId ? ([] as Thread) : posts;
  }

  private async validate(context: TelegramBotContext, thread: Thread) {
    const [result] = await this._postsService.validatePosts(
      context.organization.id,
      [
        {
          integration: { id: thread[0].integrationId },
          value: thread.map((p) => ({
            content: p.content,
            image: parseJson(p.image) || [],
          })),
          settings: parseJson(thread[0].settings) || {},
        },
      ]
    );

    return result.emptyContent
      ? 'Postingan harus berisi minimal satu huruf atau satu gambar.'
      : !result.valid
      ? result.settingsError || 'Perbaiki dulu pengaturannya'
      : result.errors !== true
      ? result.errors
      : result.tooLong
      ? `Maksimal ${result.maximumCharacters} karakter`
      : '';
  }

  private async failure(context: TelegramBotContext, post: Thread[number]) {
    const date = post.publishDate.toISOString();
    const found = (
      await this._postsService.getPosts(context.organization.id, {
        startDate: date,
        endDate: date,
        customer: undefined,
      })
    ).find((p) => p.id === post.id);
    return found?.error || 'Terjadi kesalahan saat menerbitkan postingan ini.';
  }

  private async item(
    context: TelegramBotContext,
    [post, ...comments]: Thread,
    back: string,
    confirm = false
  ) {
    const provider = providerName(
      this._integrationManager,
      post.integration.providerIdentifier
    );
    const media = (parseJson(post.image) || []).length;
    const error =
      post.state === 'ERROR' ? await this.failure(context, post) : '';
    const info = [
      `Akun: ${
        post.integration.customName || post.integration.name
      } (${provider})`,
      `Status: ${states[post.state] || post.state}`,
      `Tanggal: ${formatDate(post.publishDate, context.timezone)} (${
        context.timezone
      })`,
      ...(post.intervalInDays
        ? [
            `Berulang setiap ${
              post.intervalInDays === 1 ? 'hari' : `${post.intervalInDays} hari`
            }`,
          ]
        : []),
      ...(media ? [`Media: ${media}`] : []),
      ...(post.releaseURL || '')
        .split(',')
        .filter((p) => p.startsWith('http'))
        .map((p) => `Tautan terbit: ${p}`),
      ...(error ? [`Kesalahan: ${error}`] : []),
      `Pratinjau: ${process.env.FRONTEND_URL}/p/${post.id}?share=true`,
    ].join('\n');
    const question = !confirm
      ? ''
      : post.state === 'PUBLISHED'
      ? `Hapus postingan ini? Postingan hanya dihapus dari Postiz, yang sudah terbit tetap ada di ${provider}.`
      : 'Hapus postingan ini? Aksi ini tidak bisa dibatalkan.';
    const content = [
      htmlToText(post.content) || '(tanpa teks)',
      ...comments.map(
        (p, index) =>
          `Komentar ${index + 1}:\n${htmlToText(p.content) || '(tanpa teks)'}`
      ),
    ].join('\n\n');
    const max = 4096 - info.length - question.length - 4;
    const action = (name: string) => `${this.name}:${name}:${post.id}:${back}`;

    return {
      text: [
        info,
        content.length > max ? `${content.slice(0, max - 3)}...` : content,
        question,
      ]
        .filter((p) => p)
        .join('\n\n'),
      reply_markup: {
        inline_keyboard: confirm
          ? [
              [
                { text: '🗑 Ya, hapus', callback_data: action('confirm') },
                { text: '❌ Batal', callback_data: action('open') },
              ],
            ]
          : [
              [
                { text: '✏️ Edit', callback_data: `post:edit:${post.id}` },
                { text: 'Salin', callback_data: `post:copy:${post.id}` },
              ],
              [
                {
                  text: '📅 Jadwal ulang',
                  callback_data: action('reschedule'),
                },
                ...(post.state === 'DRAFT'
                  ? [
                      {
                        text: '📅 Jadwalkan',
                        callback_data: action('schedule'),
                      },
                    ]
                  : post.state !== 'PUBLISHED'
                  ? [
                      {
                        text: '📝 Pindah ke draf',
                        callback_data: action('draft'),
                      },
                    ]
                  : []),
              ],
              [
                ...(post.state === 'PUBLISHED'
                  ? [
                      {
                        text: '📊 Analitik',
                        callback_data: `analytics:post:${post.id}`,
                      },
                    ]
                  : []),
                { text: '🗑 Hapus', callback_data: action('delete') },
              ],
              [
                {
                  text: '🔙 Kembali ke daftar',
                  callback_data: `${this.name}:list:${back}`,
                },
              ],
            ],
      },
    };
  }

  private async showList(
    context: TelegramBotContext,
    back: string,
    message: { chat_id: string; message_id: number }
  ) {
    const view = await this.list(context, back, message.message_id);
    if (!view) {
      return 'Pencarian ini sudah tidak tersimpan. Ketik /search lagi ya.';
    }

    await telegramBotClient
      .editMessageText(view.text, {
        ...message,
        reply_markup: view.reply_markup,
      })
      .catch(() => {});
  }

  private async list(
    context: TelegramBotContext,
    back: string,
    message: number
  ) {
    const [, filter, page, batch, part] =
      (back || '').match(
        /^(?:(upcoming|drafts|published|failed)\.(\d+)|search\.(\d+)\.(\d+))$/
      ) || [];
    if (!batch) {
      return this.postsList(context, filter || 'upcoming', +page || 0);
    }

    const search: Search = JSON.parse(
      (await ioRedis.get(this.searchKey(context, message))) || 'null'
    );
    if (!search) {
      return null;
    }

    const view = await this.searchList(context, search, +batch, +part);
    await this.saveSearch(context, message, search);
    return view;
  }

  private async postsList(
    context: TelegramBotContext,
    filter: string,
    page: number
  ) {
    const { posts, total, current } = filters[filter].state
      ? await this.byState(context, filters[filter].state, page)
      : await this.failed(context, page);
    const pages = Math.ceil(total / limit);

    return this.view(context, {
      title: `${filters[filter].title} (${context.timezone})${
        pages > 1 ? `, halaman ${current + 1} dari ${pages}` : ''
      }`,
      empty: filters[filter].empty,
      posts,
      back: `${filter}.${current}`,
      prev: current > 0 ? `${filter}.${current - 1}` : '',
      next: current + 1 < pages ? `${filter}.${current + 1}` : '',
      top: chunk(
        [
          ...Object.keys(filters).map((p) => ({
            text: p === filter ? `[${filters[p].name}]` : filters[p].name,
            callback_data: `${this.name}:list:${p}.0`,
          })),
          { text: '🔍 Cari', callback_data: 'search:ask' },
        ],
        3
      ),
      bottom: [],
    });
  }

  private async byState(
    context: TelegramBotContext,
    state: PostListStateFilter,
    page: number
  ) {
    const load = async (page: number) =>
      expandPostsList(
        await this._postsService.getPostsList(context.organization.id, {
          state,
          page,
          limit,
        })
      );

    let data = await load(page);
    if (!data.posts.length && page > 0 && data.total) {
      data = await load(Math.ceil(data.total / limit) - 1);
    }

    return { posts: data.posts, total: data.total, current: data.page };
  }

  private async failed(context: TelegramBotContext, page: number) {
    const posts = uniqBy(
      (
        await this._postsService.getPosts(context.organization.id, {
          startDate: dayjs.utc().subtract(30, 'day').format(),
          endDate: dayjs.utc().add(30, 'day').format(),
          customer: undefined,
        })
      )
        .filter((p) => p.state === 'ERROR')
        .sort((a, b) => +new Date(b.publishDate) - +new Date(a.publishDate)),
      'id'
    );
    const current = Math.min(
      page,
      Math.max(Math.ceil(posts.length / limit) - 1, 0)
    );

    return {
      posts: posts.slice(current * limit, (current + 1) * limit),
      total: posts.length,
      current,
    };
  }

  private async searchList(
    context: TelegramBotContext,
    search: Search,
    batch: number,
    part: number
  ) {
    const current = Math.min(batch, search.cursors.length - 1);
    const result = await this._postsService.searchPosts(
      context.organization.id,
      { keywords: search.keywords, cursor: search.cursors[current] }
    );
    if (result.hasMore) {
      search.cursors[current + 1] = result.cursor;
    }

    const last = Math.max(Math.ceil(result.posts.length / limit) - 1, 0);
    const page = current === batch ? Math.min(part, last) : 0;
    const keywords =
      search.keywords.length > 50
        ? `${search.keywords.slice(0, 47)}...`
        : search.keywords;

    return this.view(context, {
      title: `Postingan yang cocok dengan "${keywords}" (${context.timezone})`,
      empty:
        current || page
          ? 'Tidak ada postingan lagi.'
          : `Tidak ada postingan yang cocok dengan "${keywords}".`,
      posts: result.posts.slice(page * limit, (page + 1) * limit),
      back: `search.${current}.${page}`,
      prev: page
        ? `search.${current}.${page - 1}`
        : current
        ? `search.${current - 1}.99`
        : '',
      next:
        page < last
          ? `search.${current}.${page + 1}`
          : result.hasMore
          ? `search.${current + 1}.0`
          : '',
      top: [],
      bottom: [[{ text: '🔍 Pencarian baru', callback_data: 'search:ask' }]],
    });
  }

  private view(context: TelegramBotContext, list: ListView) {
    return {
      text: list.posts.length
        ? [
            `${list.title}:`,
            '',
            ...list.posts.map(
              (p, index) =>
                `${index + 1}. ${formatDate(
                  p.publishDate,
                  context.timezone
                )} - ${p.integration?.name} - ${
                  states[p.state] || p.state
                }: ${excerpt(p.content)}`
            ),
          ].join('\n')
        : list.empty,
      reply_markup: {
        inline_keyboard: [
          ...list.top,
          ...chunk(
            list.posts.map((p, index) => ({
              text: String(index + 1),
              callback_data: `${this.name}:open:${p.id}:${list.back}`,
            })),
            3
          ),
          [
            ...(list.prev
              ? [
                  {
                    text: 'Sebelumnya',
                    callback_data: `${this.name}:list:${list.prev}`,
                  },
                ]
              : []),
            ...(list.next
              ? [
                  {
                    text: 'Berikutnya',
                    callback_data: `${this.name}:list:${list.next}`,
                  },
                ]
              : []),
          ],
          ...list.bottom,
        ].filter((row) => row.length),
      },
    };
  }

  private searchKey(context: TelegramBotContext, message: number) {
    return `telegramBotSearch:${context.chatId}:${message}`;
  }

  private saveSearch(
    context: TelegramBotContext,
    message: number,
    search: Search
  ) {
    return ioRedis.set(
      this.searchKey(context, message),
      JSON.stringify(search),
      'EX',
      86400
    );
  }
}
