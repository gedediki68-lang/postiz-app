import { Injectable } from '@nestjs/common';
import TelegramBot from 'node-telegram-bot-api';
import { orderBy, uniqBy } from 'lodash';
import { telegramBotClient } from '@gitroom/nestjs-libraries/telegram-bot/telegram.bot.client';
import {
  TelegramBotCommandInterface,
  TelegramBotContext,
} from '@gitroom/nestjs-libraries/telegram-bot/telegram.bot.command.interface';
import {
  formatDate,
  htmlToText,
  providerName,
} from '@gitroom/nestjs-libraries/telegram-bot/telegram.bot.helpers';
import { IntegrationService } from '@gitroom/nestjs-libraries/database/prisma/integrations/integration.service';
import { PostsService } from '@gitroom/nestjs-libraries/database/prisma/posts/posts.service';
import { IntegrationManager } from '@gitroom/nestjs-libraries/integrations/integration.manager';
import { AnalyticsData } from '@gitroom/nestjs-libraries/integrations/social/social.integrations.interface';

const periods = [7, 30, 90];
const pageSize = 8;

type View = { text: string; reply_markup?: TelegramBot.InlineKeyboardMarkup };

const analyticsLabels: Record<string, string> = {
  impressions: 'Tayangan',
  impression: 'Tayangan',
  'page impressions': 'Tayangan halaman',
  'unique impressions': 'Akun berbeda yang melihat',
  views: 'Dilihat',
  view: 'Dilihat',
  'page views': 'Halaman dilihat',
  'media views': 'Media dilihat',
  reach: 'Akun yang melihat',
  engagement: 'Tingkat interaksi',
  interactions: 'Interaksi',
  'posts engagement': 'Interaksi postingan',
  'accounts engaged': 'Akun yang berinteraksi',
  likes: 'Suka',
  like: 'Suka',
  'total likes': 'Total suka',
  'recent likes': 'Suka baru',
  comments: 'Komentar',
  comment: 'Komentar',
  'recent comments': 'Komentar baru',
  shares: 'Dibagikan',
  share: 'Dibagikan',
  'recent shares': 'Baru dibagikan',
  replies: 'Balasan',
  reply: 'Balasan',
  reposts: 'Dibagikan ulang',
  repost: 'Dibagikan ulang',
  retweets: 'Dibagikan ulang',
  retweet: 'Dibagikan ulang',
  quotes: 'Dikutip',
  quote: 'Dikutip',
  bookmarks: 'Disimpan',
  bookmark: 'Disimpan',
  saves: 'Disimpan',
  saved: 'Disimpan',
  reactions: 'Reaksi',
  reaction: 'Reaksi',
  clicks: 'Klik',
  click: 'Klik',
  'clicks by type': 'Klik menurut jenis',
  'outbound clicks': 'Klik ke situs luar',
  'pin clicks': 'Klik pin',
  'pin click rate': 'Rasio klik pin',
  plays: 'Diputar',
  play: 'Diputar',
  followers: 'Pengikut',
  follower: 'Pengikut',
  'follower count': 'Jumlah pengikut',
  'page followers': 'Pengikut halaman',
  following: 'Mengikuti',
  follows: 'Mulai mengikuti',
  'organic followers': 'Pengikut tanpa iklan',
  'paid followers': 'Pengikut dari iklan',
  videos: 'Video',
  video: 'Video',
  notes: 'Total aktivitas',
  note: 'Total aktivitas',
  reblogs: 'Dibagikan ulang',
  reblog: 'Dibagikan ulang',
  favorites: 'Favorit',
  favorite: 'Favorit',
  boosts: 'Dibagikan ulang',
  boost: 'Dibagikan ulang',
  recasts: 'Dibagikan ulang',
  recast: 'Dibagikan ulang',
  score: 'Skor',
  upvotes: 'Suara positif',
  upvote: 'Suara positif',
  downvotes: 'Suara negatif',
  downvote: 'Suara negatif',
  'upvote ratio': 'Rasio suara positif',
  'estimated minutes watched': 'Perkiraan total menit ditonton',
  'average view duration': 'Rata-rata lama menonton',
  'average view percentage': 'Rata-rata bagian video yang ditonton',
  'subscribers gained': 'Pelanggan baru',
  'subscribers lost': 'Pelanggan yang berhenti',
  'profile visits': 'Kunjungan profil',
  'story navigation': 'Navigasi story',
  'average seconds watched': 'Rata-rata detik ditonton',
  'minutes watched': 'Menit ditonton',
  'skip rate': 'Rasio video dilewati',
  'profile activity': 'Aktivitas profil',
  'website clicks': 'Klik situs web',
  'phone calls': 'Panggilan telepon',
  'direction requests': 'Permintaan rute',
  'desktop map views': 'Peta dilihat di desktop',
  'mobile map views': 'Peta dilihat di HP',
  sent: 'Terkirim',
  bounces: 'Gagal terkirim',
  'click type': 'Jenis klik',
  action: 'Tindakan',
  'content type': 'Jenis konten',
  audience: 'Jenis penonton',
  posts: 'Postingan',
  post: 'Postingan',
  carousels: 'Karusel',
  carousel: 'Karusel',
  reels: 'Reels',
  reel: 'Reels',
  stories: 'Story',
  story: 'Story',
  ads: 'Iklan',
  ad: 'Iklan',
  'non followers': 'Bukan pengikut',
  love: 'Cinta',
  haha: 'Haha',
  wow: 'Wow',
  sad: 'Sedih',
  angry: 'Marah',
  'link clicks': 'Klik tautan',
  'photo views': 'Foto dilihat',
  'video plays': 'Video diputar',
  'other clicks': 'Klik lainnya',
  other: 'Lainnya',
  'tap forward': 'Ketuk untuk lanjut',
  'tap back': 'Ketuk untuk kembali',
  exit: 'Keluar',
  'swipe forward': 'Geser untuk lanjut',
  'bio link': 'Tautan di bio',
  call: 'Telepon',
  email: 'Email',
  text: 'Pesan teks',
  directions: 'Rute',
};

@Injectable()
export class AnalyticsCommand implements TelegramBotCommandInterface {
  constructor(
    private _integrationService: IntegrationService,
    private _integrationManager: IntegrationManager,
    private _postsService: PostsService
  ) {}
  name = 'analytics';
  description = 'Lihat statistik akun sosial media';

  async run(context: TelegramBotContext) {
    const { text, reply_markup } = await this.channels(context, 0);
    await telegramBotClient.sendMessage(context.chatId, text, { reply_markup });
  }

  async callback(
    context: TelegramBotContext,
    data: string,
    query: TelegramBot.CallbackQuery
  ) {
    const [action, id, value] = data.split(':');
    const message = {
      chat_id: context.chatId,
      message_id: query.message.message_id,
    };

    if (action === 'page') {
      await this.edit(message, await this.channels(context, +id || 0));
      return;
    }

    if (action === 'post') {
      const sent = await telegramBotClient.sendMessage(
        context.chatId,
        'Memuat statistik postingan ini...'
      );
      await this.edit(
        { chat_id: context.chatId, message_id: sent.message_id },
        await this.post(context, id, 7)
      );
      return;
    }

    if (action === 'pdays') {
      const days = periods.includes(+value) ? +value : 7;
      await this.edit(message, {
        text: `Memuat statistik postingan ini untuk ${days} hari terakhir...`,
      });
      await this.edit(message, await this.post(context, id, days));
      return;
    }

    const integration = (
      await this._integrationService.getIntegrationsList(
        context.organization.id
      )
    ).find((p) => p.id === id);
    if (!integration) {
      return 'Akun ini tidak ditemukan. Mungkin sudah dihapus. Coba pilih akun lain.';
    }

    const provider = providerName(
      this._integrationManager,
      integration.providerIdentifier
    );
    const options = this.days(integration.providerIdentifier);
    if (!options.length) {
      return `${provider} tidak menyediakan statistik akun.`;
    }

    const name = `${integration.customName || integration.name} (${provider})`;
    if (action === 'ch' || action === 'open') {
      const view = {
        text: `Statistik ${name}. Pilih rentang waktunya:`,
        reply_markup: this.keyboard(options, integration.id),
      };

      if (action === 'ch') {
        await telegramBotClient.sendMessage(context.chatId, view.text, {
          reply_markup: view.reply_markup,
        });
        return;
      }

      await this.edit(message, view);
      return;
    }

    if (action !== 'days') {
      return;
    }

    const days = options.includes(+value) ? +value : options[0];
    if (integration.refreshNeeded) {
      await this.edit(message, {
        text: `${name} harus dihubungkan ulang sebelum statistiknya bisa dimuat. Hubungkan ulang akunnya di Postiz, lalu coba lagi.`,
        reply_markup: this.keyboard([], integration.id),
      });
      return;
    }

    await this.edit(message, {
      text: `Memuat statistik ${name} untuk ${days} hari terakhir...`,
    });

    let analytics: AnalyticsData[] | undefined;
    try {
      analytics = await this._integrationService.checkAnalytics(
        context.organization,
        integration.id,
        String(days)
      );
    } catch (err) {
      analytics = undefined;
    }

    await this.edit(message, {
      text: !analytics
        ? `Statistik ${name} belum bisa dimuat. Coba lagi beberapa saat lagi.`
        : !analytics.length
        ? `Belum ada statistik untuk ${name} dalam ${days} hari terakhir. Kalau menurut kamu datanya seharusnya ada, coba hubungkan ulang akunnya.`
        : this.report(
            `Statistik ${name} untuk ${days} hari terakhir:`,
            analytics
          ),
      reply_markup: this.keyboard(options, integration.id, days),
    });
  }

  private async integrations(context: TelegramBotContext) {
    return orderBy(
      (
        await this._integrationService.getIntegrationsList(
          context.organization.id
        )
      ).filter((p) => this.days(p.providerIdentifier).length),
      ['type', 'disabled', 'providerIdentifier', 'name'],
      ['desc', 'asc', 'asc', 'asc']
    );
  }

  private days(identifier: string) {
    const days =
      this._integrationManager
        .getSocialIntegration(identifier)
        ?.analyticsDays?.() || [];
    return periods.filter((p) => days.includes(p));
  }

  private async channels(
    context: TelegramBotContext,
    page: number
  ): Promise<View> {
    const list = await this.integrations(context);
    if (!list.length) {
      const supported = uniqBy(
        (await this._integrationManager.getAllIntegrations()).social
          .filter((p) => p.analyticsDays.length)
          .map((p) => p.name.replace(/\s+/g, ' ')),
        (p) => p.toLowerCase()
      );
      return {
        text: `Belum ada akun sosial media yang bisa menampilkan statistik. Tambahkan akun dengan /connect. Statistik tersedia untuk ${supported.join(
          ', '
        )}.`,
      };
    }

    const pages = Math.ceil(list.length / pageSize);
    const current = Math.min(Math.max(page, 0), pages - 1);
    return {
      text: `Pilih akun untuk melihat statistiknya${
        pages > 1 ? ` (halaman ${current + 1} dari ${pages})` : ''
      }:`,
      reply_markup: {
        inline_keyboard: [
          ...list
            .slice(current * pageSize, (current + 1) * pageSize)
            .map((p) => [
              {
                text: `${p.customName || p.name} (${providerName(
                  this._integrationManager,
                  p.providerIdentifier
                )})${
                  p.refreshNeeded
                    ? ', perlu hubungkan ulang'
                    : p.disabled
                    ? ', nonaktif'
                    : ''
                }`,
                callback_data: `${this.name}:open:${p.id}`,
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
        ].filter((row) => row.length),
      },
    };
  }

  private keyboard(
    days: number[],
    integrationId: string,
    current?: number
  ): TelegramBot.InlineKeyboardMarkup {
    return {
      inline_keyboard: [
        days.map((p) => ({
          text: `${p === current ? '• ' : ''}${p} hari`,
          callback_data: `${this.name}:days:${integrationId}:${p}`,
        })),
        [{ text: '🔙 Semua akun', callback_data: `${this.name}:page:0` }],
      ].filter((row) => row.length),
    };
  }

  private async post(
    context: TelegramBotContext,
    postId: string,
    days: number
  ): Promise<View> {
    const post = await this._postsService.getPostById(
      postId,
      context.organization.id
    );
    if (!post || post.deletedAt) {
      return { text: 'Postingan ini tidak ditemukan. Mungkin sudah dihapus.' };
    }

    const provider = this._integrationManager.getSocialIntegration(
      post.integration.providerIdentifier
    );
    const name = `${
      post.integration.customName || post.integration.name
    } (${providerName(
      this._integrationManager,
      post.integration.providerIdentifier
    )})`;
    const title = `Postingan di ${name}${
      post.state === 'PUBLISHED'
        ? `, terbit ${formatDate(post.publishDate, context.timezone)}`
        : ''
    }:\n${
      htmlToText(post.content, 120).replace(/\s+/g, ' ') || '(tanpa teks)'
    }`;

    if (post.state !== 'PUBLISHED') {
      return {
        text: `${title}\n\n${
          post.state === 'ERROR'
            ? 'Postingan ini gagal terbit, jadi tidak ada statistiknya. Cek postingannya di Postiz kalau mau memperbaikinya.'
            : 'Postingan ini belum terbit. Statistiknya akan tersedia setelah postingan terbit.'
        }`,
      };
    }

    if (post.integration.deletedAt) {
      return {
        text: `${title}\n\nAkun postingan ini sudah dihapus, jadi statistiknya tidak bisa dimuat. Pilih postingan lain kalau perlu.`,
      };
    }

    if (!provider?.postAnalytics) {
      return {
        text: `${title}\n\n${providerName(
          this._integrationManager,
          post.integration.providerIdentifier
        )} tidak menyediakan statistik postingan.`,
      };
    }

    let analytics: AnalyticsData[] | { missing: true } | null;
    try {
      analytics = post.releaseId
        ? await this._postsService.checkPostAnalytics(
            context.organization.id,
            post.id,
            days
          )
        : { missing: true };
    } catch (err) {
      analytics = null;
    }

    const reply_markup = {
      inline_keyboard: [
        periods.map((p) => ({
          text: `${p === days ? '• ' : ''}${p} hari`,
          callback_data: `${this.name}:pdays:${post.id}:${p}`,
        })),
      ],
    };

    if (!analytics) {
      return {
        text: `${title}\n\nStatistik postingan ini belum bisa dimuat. Coba lagi beberapa saat lagi.`,
        reply_markup,
      };
    }

    if (!Array.isArray(analytics)) {
      return {
        text: `${title}\n\nPostingan ini sudah terbit, tetapi Postiz belum tahu ID postingannya di ${providerName(
          this._integrationManager,
          post.integration.providerIdentifier
        )}. Hubungkan postingannya lewat statistik postingan di Postiz untuk melihat datanya.`,
      };
    }

    return {
      text: analytics.length
        ? this.report(`${title}\n\n${days} hari terakhir:`, analytics)
        : `${title}\n\nBelum ada statistik untuk postingan ini dalam ${days} hari terakhir.`,
      reply_markup,
    };
  }

  private report(title: string, analytics: AnalyticsData[]) {
    const lines = [title, ''];
    for (const metric of analytics) {
      const total = Number(metric.total) || 0;
      const previous = Number(metric.previous?.total) || 0;
      const change = previous ? ((total - previous) / previous) * 100 : 0;
      lines.push(
        `${this.label(metric.label)}: ${this.value(total, metric)}${
          previous
            ? ` (${change >= 0 ? '▲' : '▼'} ${
                Math.abs(change) >= 1000
                  ? '>999'
                  : this.fixed(Math.abs(change), 1)
              }% dibanding periode sebelumnya: ${this.value(previous, metric)})`
            : ''
        }`
      );

      for (const breakdown of metric.breakdowns || []) {
        const parts = (breakdown.values || [])
          .map((p) => ({ label: p.label, total: Number(p.total) || 0 }))
          .filter((p) => p.total > 0)
          .sort((a, b) => b.total - a.total);
        const sum = parts.reduce((all, p) => all + p.total, 0);
        if (parts.length) {
          lines.push(
            `  ${this.label(breakdown.label)}: ${parts
              .slice(0, 3)
              .map(
                (p) =>
                  `${this.label(p.label)} ${this.value(
                    p.total,
                    {}
                  )} (${Math.round((p.total / sum) * 100)}%)`
              )
              .join(', ')}`
          );
        }
      }
    }

    const text = lines.join('\n');
    return text.length > 4000 ? `${text.slice(0, 3997)}...` : text;
  }

  private label(label: string) {
    const key = (label || '')
      .toLowerCase()
      .replace(/[_-]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    return analyticsLabels[key] || label;
  }

  private fixed(value: number, digits: number) {
    return new Intl.NumberFormat('id-ID', {
      minimumFractionDigits: digits,
      maximumFractionDigits: digits,
    }).format(value);
  }

  private value(
    value: number,
    metric: Pick<AnalyticsData, 'ratio' | 'average'>
  ) {
    if (metric.ratio) {
      return `${this.fixed(value * 100, 2)}%`;
    }
    if (metric.average) {
      return `${this.fixed(value, 2)}%`;
    }
    return new Intl.NumberFormat('id-ID', { maximumFractionDigits: 2 }).format(
      value
    );
  }

  private edit(message: { chat_id: string; message_id: number }, view: View) {
    return telegramBotClient
      .editMessageText(view.text, {
        ...message,
        reply_markup: view.reply_markup,
      })
      .catch(() => {});
  }
}
