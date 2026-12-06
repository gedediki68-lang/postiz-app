import { HttpException, Injectable } from '@nestjs/common';
import TelegramBot from 'node-telegram-bot-api';
import { Readable } from 'stream';
import { chunk, omit } from 'lodash';
import dayjs from 'dayjs';
import utc from 'dayjs/plugin/utc';
import timezone from 'dayjs/plugin/timezone';
import { telegramBotClient } from '@gitroom/nestjs-libraries/telegram-bot/telegram.bot.client';
import {
  TelegramBotCommandInterface,
  TelegramBotContext,
} from '@gitroom/nestjs-libraries/telegram-bot/telegram.bot.command.interface';
import {
  cut,
  formatDate,
  htmlToText,
  parseDate,
  providerName,
  providerSettingsDefaults,
  sendLongMessage,
  textToHtml,
} from '@gitroom/nestjs-libraries/telegram-bot/telegram.bot.helpers';
import { translateError } from '@gitroom/nestjs-libraries/telegram-bot/telegram.bot.errors';
import { PostsService } from '@gitroom/nestjs-libraries/database/prisma/posts/posts.service';
import { IntegrationService } from '@gitroom/nestjs-libraries/database/prisma/integrations/integration.service';
import { IntegrationManager } from '@gitroom/nestjs-libraries/integrations/integration.manager';
import { MediaService } from '@gitroom/nestjs-libraries/database/prisma/media/media.service';
import { SignatureService } from '@gitroom/nestjs-libraries/database/prisma/signatures/signature.service';
import { ShortLinkService } from '@gitroom/nestjs-libraries/short-linking/short.link.service';
import {
  TelegramBotDraft,
  TelegramBotMedia,
  TelegramBotService,
} from '@gitroom/nestjs-libraries/database/prisma/telegram-bot/telegram-bot.service';
import { makeId } from '@gitroom/nestjs-libraries/services/make.is';

dayjs.extend(utc);
dayjs.extend(timezone);

type View = 'main' | 'parts' | 'options' | 'settings';
type Publish = 'now' | 'slot' | 'time' | 'draft' | 'update';
type Integration = Awaited<
  ReturnType<IntegrationService['getIntegrationsList']>
>[number];

const MAX_CHANNELS = 80;
const MAX_PARTS = 20;
const TAGS_PER_PAGE = 8;

@Injectable()
export class PostCommand implements TelegramBotCommandInterface {
  constructor(
    private _postsService: PostsService,
    private _integrationService: IntegrationService,
    private _integrationManager: IntegrationManager,
    private _mediaService: MediaService,
    private _signatureService: SignatureService,
    private _shortLinkService: ShortLinkService,
    private _telegramBotService: TelegramBotService
  ) {}
  name = 'post';
  description = 'Buat postingan';

  async run(context: TelegramBotContext, text: string) {
    if (text) {
      return this.compose(context, {}, text);
    }

    const draft = await this.load(context);
    if (draft) {
      return this.render(context, draft, 'main', true);
    }

    await telegramBotClient.sendMessage(
      context.chatId,
      'Kirim teks, foto, atau video untuk postinganmu. Contoh teks: Diskon 20% sampai Minggu!'
    );
  }

  message(context: TelegramBotContext, message: TelegramBot.Message) {
    return this.receive(context, message, {});
  }

  async input(
    context: TelegramBotContext,
    message: TelegramBot.Message,
    state: Record<string, any>
  ) {
    if (state.action === 'time') {
      return this.pickTime(context, message, state);
    }

    if (state.action === 'repeat') {
      return this.pickRepeat(context, message, state);
    }

    if (state.action === 'delay') {
      return this.pickDelay(context, message, state);
    }

    return this.receive(context, message, state);
  }

  async callback(
    context: TelegramBotContext,
    data: string,
    query: TelegramBot.CallbackQuery
  ) {
    const [action, id, extra] = data.split(':');
    if (action === 'show') {
      const draft = await this.load(context);
      if (!draft) {
        return 'Belum ada postingan yang sedang dibuat. Kirim teks, foto, atau video untuk membuatnya. Contoh teks: Diskon 20% sampai Minggu!';
      }

      return this.render(context, draft, 'main', true);
    }

    if (action === 'edit' || action === 'copy') {
      return this.open(context, id, action === 'copy', extra === 'yes');
    }

    if (action === 'addmedia') {
      return this.addMedia(context, id);
    }

    const draft = await this.load(context);
    if (!draft || draft.message !== query.message?.message_id) {
      return draft
        ? 'Pesan ini sudah tidak bisa dipakai. Ketuk tombol di pesan postinganmu yang paling terakhir.'
        : 'Postingan ini sudah tidak ada. Kirim teks, foto, atau video baru. Contoh teks: Diskon 20% sampai Minggu!';
    }

    if (action === 'main' || action === 'parts' || action === 'settings') {
      return this.render(context, draft, action);
    }

    if (action === 'options') {
      return this.render(context, draft, 'options', false, +id || 0);
    }

    if (action === 'toggle' || action === 'all') {
      if (draft.group) {
        return 'Akun tujuan postingan yang sudah dibuat tidak bisa diganti. Buat postingan baru kalau mau memakai akun lain.';
      }

      const all = (await this.integrations(context))
        .slice(0, MAX_CHANNELS)
        .map((p) => p.id);
      if (action === 'toggle' && !all.includes(id)) {
        return 'Akun ini sudah tidak tersedia. Pilih akun lain yang masih aktif.';
      }

      draft.selected =
        action === 'all'
          ? all.every((p) => draft.selected.includes(p))
            ? []
            : all
          : draft.selected.includes(id)
          ? draft.selected.filter((p) => p !== id)
          : [...draft.selected, id];
      return this.render(context, draft, 'main');
    }

    if (action === 'add') {
      if (draft.values.length >= MAX_PARTS) {
        return `Satu postingan paling banyak ${MAX_PARTS} bagian. Hapus bagian yang tidak perlu dulu.`;
      }

      await this._telegramBotService.setInput(context.chatId, this.name, {
        action: 'add',
      });
      await telegramBotClient.sendMessage(
        context.chatId,
        `Kirim teks, foto, atau video untuk bagian ${
          draft.values.length + 1
        }. Contoh teks: Ini lanjutannya. Ketik /cancel untuk batal.`
      );
      return;
    }

    if (
      ['text', 'clear', 'clearok', 'remove', 'removeok', 'delay'].includes(
        action
      )
    ) {
      return this.changePart(context, draft, action, +id - 1);
    }

    if (action === 'cancel') {
      await telegramBotClient
        .editMessageReplyMarkup(
          {
            inline_keyboard: [
              [
                {
                  text: draft.group
                    ? '✅ Ya, berhenti mengedit'
                    : '🗑 Ya, buang postingan',
                  callback_data: `${this.name}:cancelok`,
                },
                { text: '🔙 Kembali', callback_data: `${this.name}:main` },
              ],
            ],
          },
          { chat_id: context.chatId, message_id: draft.message }
        )
        .catch(() => {});
      return;
    }

    if (action === 'cancelok') {
      await this._telegramBotService.deleteDraft(context.chatId);
      await this.clearInput(context);
      await telegramBotClient
        .editMessageText(
          draft.group
            ? 'Kamu berhenti mengedit. Postingan tidak berubah. Buka lagi postingan itu kalau masih mau mengedit.'
            : 'Draf postingan dibuang. Kirim teks, foto, atau video baru untuk membuat postingan lain. Contoh teks: Diskon 20% sampai Minggu!',
          { chat_id: context.chatId, message_id: draft.message }
        )
        .catch(() => {});
      return;
    }

    if (['tag', 'repeat', 'short', 'sign'].includes(action)) {
      return this.changeOption(context, draft, action, id, +extra || 0);
    }

    if (!draft.selected.length) {
      return 'Pilih minimal satu akun dulu ya — ketuk nama akunnya di daftar.';
    }

    if (action === 'time') {
      await this._telegramBotService.setInput(context.chatId, this.name, {
        action: 'time',
        index: await this.part(context),
      });
      await telegramBotClient.sendMessage(
        context.chatId,
        `Kapan postingan ini mau diterbitkan? Ketik tanggal dan jam dalam format YYYY-MM-DD HH:mm. Contoh: 2026-12-25 14:30 (zona waktu kamu: ${context.timezone}). Ketik /cancel untuk batal.`
      );
      return;
    }

    if (
      action === 'now' ||
      action === 'slot' ||
      action === 'draft' ||
      (action === 'update' && draft.group)
    ) {
      return this.publish(context, draft, action, undefined, true);
    }

    if (
      action === 'publishok' &&
      ['now', 'slot', 'time'].includes(id) &&
      draft.group
    ) {
      const compact = /^\d{12}$/.test(extra || '') ? extra : '';
      return this.publish(
        context,
        draft,
        id as Publish,
        compact
          ? `${compact.slice(0, 4)}-${compact.slice(4, 6)}-${compact.slice(
              6,
              8
            )}T${compact.slice(8, 10)}:${compact.slice(10, 12)}:00`
          : undefined,
        true,
        true
      );
    }
  }

  private async load(
    context: TelegramBotContext
  ): Promise<TelegramBotDraft | null> {
    const draft = await this._telegramBotService.getDraft(
      context.chatId,
      context.organization.id
    );
    return (
      draft && {
        ...draft,
        values: draft.values.length
          ? draft.values.map((p) => ({
              ...p,
              content: p.content || '',
              media: p.media || [],
            }))
          : [{ content: '', media: [] }],
        selected: draft.selected || [],
        settings: draft.settings || {},
        tags: draft.tags || [],
      }
    );
  }

  private async integrations(context: TelegramBotContext) {
    return (
      await this._integrationService.getIntegrationsList(
        context.organization.id
      )
    ).filter((p) => !p.disabled && !p.inBetweenSteps && !p.refreshNeeded);
  }

  private label(integration: Integration) {
    return `${integration.customName || integration.name} (${providerName(
      this._integrationManager,
      integration.providerIdentifier
    )})`;
  }

  private cut(text: string, max = 60) {
    return cut(text, max);
  }

  private every(days: number) {
    return days === 1 ? 'setiap hari' : `setiap ${days} hari`;
  }

  private async part(context: TelegramBotContext) {
    const input = await this._telegramBotService.getInput(context.chatId);
    return input?.command === this.name ? +input.state?.index || 0 : 0;
  }

  private async focus(context: TelegramBotContext, index: number) {
    if (index > 0) {
      await this._telegramBotService.setInput(context.chatId, this.name, {
        action: 'compose',
        index,
      });
      return;
    }

    await this.clearInput(context);
  }

  private async clearInput(context: TelegramBotContext) {
    const input = await this._telegramBotService.getInput(context.chatId);
    if (input?.command === this.name) {
      await this._telegramBotService.clearInput(context.chatId);
    }
  }

  private async signature(context: TelegramBotContext) {
    const content = (
      (
        await this._signatureService.getDefaultSignature(
          context.organization.id
        )
      )?.content || ''
    ).replace(/\r/g, '');
    if (!content.trim()) {
      return '';
    }

    return /<p[\s>]/i.test(content) ? content : textToHtml(content);
  }

  private async create(context: TelegramBotContext): Promise<TelegramBotDraft> {
    return {
      organization: context.organization.id,
      values: [{ content: await this.signature(context), media: [] }],
      selected: [],
      settings: {},
      tags: [],
    };
  }

  private async receive(
    context: TelegramBotContext,
    message: TelegramBot.Message,
    state: Record<string, any>
  ) {
    const file =
      message.photo?.at(-1) ||
      message.video ||
      message.animation ||
      message.document;
    const raw = message.text || message.caption || '';
    const text = raw.trim();
    if (!text && !file) {
      await telegramBotClient.sendMessage(
        context.chatId,
        'Kirim teks, foto, atau video untuk postinganmu. Contoh teks: Diskon 20% sampai Minggu!'
      );
      return;
    }

    if (file?.file_size > 20 * 1024 * 1024) {
      await telegramBotClient.sendMessage(
        context.chatId,
        'Bot Telegram hanya bisa menerima file sampai 20 MB. Unggah file ini lewat dashboard Postiz, lalu lanjutkan postinganmu.'
      );
      return;
    }

    let media: TelegramBotMedia | undefined;
    if (file) {
      const { id, path } = await this._mediaService
        .uploadFromStream(
          context.organization.id,
          Readable.toWeb(telegramBotClient.getFileStream(file.file_id)) as any,
          file.file_size
        )
        .catch((err) => {
          throw err instanceof HttpException && err.getStatus() < 500
            ? new HttpException(
                `${translateError(err.message).replace(
                  /\.?$/,
                  '.'
                )} Kirim foto (JPG, PNG, GIF, WebP) atau video MP4.`,
                400
              )
            : err;
        });
      media = { id, path };
    }

    // entity offsets refer to the untrimmed text, so they shift by the
    // whitespace the trim removes from the start (clipping handles the rest)
    const entities = message.text ? message.entities : message.caption_entities;
    const lead = raw.length - raw.trimStart().length;
    await this.compose(
      context,
      state,
      text,
      media,
      false,
      lead
        ? (entities || []).map((p) => ({ ...p, offset: p.offset - lead }))
        : entities
    );
  }

  private async compose(
    context: TelegramBotContext,
    state: Record<string, any>,
    text: string,
    media?: TelegramBotMedia,
    fresh = false,
    entities: TelegramBot.MessageEntity[] = []
  ) {
    const existing = await this.load(context);
    const draft = existing || (await this.create(context));
    const add = !!existing && state.action === 'add';
    if (add && draft.values.length >= MAX_PARTS) {
      await this.clearInput(context);
      throw new HttpException(
        `Satu postingan paling banyak ${MAX_PARTS} bagian. Hapus bagian yang tidak perlu dulu.`,
        400
      );
    }

    if (add) {
      draft.values.push({ content: '', media: [] });
    }

    const index = add
      ? draft.values.length - 1
      : Math.min(+state.index || 0, draft.values.length - 1);
    const part = draft.values[index];
    if (media && !part.media.some((p) => p.id === media.id)) {
      part.media.push(media);
    }

    if (text) {
      const html = textToHtml(text, entities);
      const signature = index ? '' : await this.signature(context);
      part.content =
        signature &&
        part.content.endsWith(signature) &&
        !html.endsWith(signature)
          ? html + signature
          : html;
    }

    await this.focus(context, index);
    await this.render(
      context,
      draft,
      'main',
      fresh || add || !existing || !!text
    );
  }

  private async addMedia(context: TelegramBotContext, mediaId: string) {
    const media = await this._mediaService
      .getMediaStatus(context.organization.id, mediaId)
      .catch((): null => null);
    if (!media) {
      return 'Media ini sudah tidak ada. Pilih media lain atau unggah ulang.';
    }

    if (this._mediaService.toUploadStatus(media).status === 'failed') {
      return 'Media ini tidak bisa dipakai karena pemrosesannya gagal. Pilih media lain atau unggah ulang.';
    }

    const input = await this._telegramBotService.getInput(context.chatId);
    await this.compose(
      context,
      input?.command === this.name &&
        ['add', 'compose'].includes(input.state?.action)
        ? input.state
        : {},
      '',
      {
        id: media.id,
        path: media.path,
        ...(media.thumbnail ? { thumbnail: media.thumbnail } : {}),
        ...(media.alt ? { alt: media.alt } : {}),
      },
      true
    );
    return 'Media ditambahkan ke postinganmu. Lanjutkan mengedit atau pilih akun tujuan.';
  }

  private async open(
    context: TelegramBotContext,
    postId: string,
    copy: boolean,
    confirmed: boolean
  ) {
    const post = await this._postsService
      .getPost(context.organization.id, postId)
      .catch((): null => null);
    const root = post?.posts?.[0];
    if (!root) {
      return 'Postingan ini sudah tidak ada. Buat postingan baru dengan mengirim teks, foto, atau video. Contoh teks: Diskon 20% sampai Minggu!';
    }

    if (root.parentPostId) {
      return 'Ini komentar. Buka postingan utamanya, lalu ubah dari sana.';
    }

    const current = await this.load(context);
    if (
      current &&
      !confirmed &&
      current.values.some((p) => htmlToText(p.content) || p.media.length)
    ) {
      await telegramBotClient.sendMessage(
        context.chatId,
        'Kamu sedang membuat draf lain. Membuka postingan ini akan menggantikan draf itu.',
        {
          reply_markup: {
            inline_keyboard: [
              [
                {
                  text: '🔄 Ganti',
                  callback_data: `${this.name}:${
                    copy ? 'copy' : 'edit'
                  }:${postId}:yes`,
                },
                { text: '📝 Postinganku', callback_data: `${this.name}:show` },
              ],
            ],
          },
        }
      );
      return;
    }

    // the other channels of the same batch share the edit: their content is
    // the same in practice, so the composer holds one copy and publish writes
    // it back to every channel with that channel's own ids and settings
    const batch =
      !copy && post.group
        ? await this._postsService
            .getPostsByGroup(context.organization.id, post.group)
            .catch((): null => null)
        : null;
    const siblings = (batch?.siblings || []).filter(
      (p) => p?.integration && p.integration !== post.integration
    );

    const draft: TelegramBotDraft = {
      organization: context.organization.id,
      values: post.posts.map((p, index) => ({
        ...(copy ? {} : { id: p.id }),
        content: /<p[\s>]/i.test(p.content || '')
          ? p.content
          : (p.content || '')
              .split('\n')
              .map((line) => `<p>${line}</p>`)
              .join(''),
        media: (p.image || [])
          .filter((m: any) => m?.path)
          .map((m: any) => ({
            id: m.id || makeId(10),
            path: m.path,
            ...(m.thumbnail ? { thumbnail: m.thumbnail } : {}),
            ...(m.alt ? { alt: m.alt } : {}),
            ...(m.thumbnailTimestamp !== undefined
              ? { thumbnailTimestamp: m.thumbnailTimestamp }
              : {}),
          })),
        ...(copy || !p.delay ? {} : { delay: p.delay }),
        // the row of every channel this part belongs to, so a part that is
        // removed or added keeps the other channels' rows matched correctly
        ...(copy
          ? {}
          : {
              ids: Object.fromEntries(
                [
                  [post.integration, p.id],
                  ...siblings.map((s) => [s.integration, s.posts[index]?.id]),
                ].filter(([, id]) => id)
              ),
            }),
      })),
      selected: [post.integration, ...siblings.map((p) => p.integration)],
      settings: Object.fromEntries(
        [post, ...siblings].map((p) => [
          p.integration,
          omit(p.settings || {}, ['__type', 'automationId']),
        ])
      ),
      tags: ((root as any).tags || []).map((p: any) => ({
        value: p.tag.name,
        label: p.tag.name,
      })),
      ...(root.intervalInDays ? { repeat: root.intervalInDays } : {}),
      ...(copy
        ? {}
        : {
            group: post.group,
            date: dayjs.utc(root.publishDate).format('YYYY-MM-DDTHH:mm:ss'),
          }),
    };

    await this.clearInput(context);
    await this.render(context, draft, 'main', true);
  }

  private async changePart(
    context: TelegramBotContext,
    draft: TelegramBotDraft,
    action: string,
    index: number
  ) {
    if (!draft.values[index] || (action.startsWith('remove') && !index)) {
      return 'Bagian ini tidak bisa diubah. Kembali ke daftar bagian dan pilih bagian lain.';
    }

    if (action === 'text') {
      await this._telegramBotService.setInput(context.chatId, this.name, {
        action: 'compose',
        index,
      });
      await telegramBotClient.sendMessage(
        context.chatId,
        `Kirim teks baru untuk bagian ${
          index + 1
        }. Contoh: Ini teks penggantinya. Ketik /cancel untuk batal.`
      );
      return;
    }

    if (action === 'delay') {
      if (!index) {
        return 'Bagian pertama terbit bersama postingan utama, jadi tidak bisa diberi jeda. Atur jeda untuk bagian berikutnya saja.';
      }

      await this._telegramBotService.setInput(context.chatId, this.name, {
        action: 'delay',
        index,
        focus: await this.part(context),
      });
      await telegramBotClient.sendMessage(
        context.chatId,
        `Berapa menit jeda bagian ${
          index + 1
        } setelah bagian sebelumnya terbit? Ketik angka 0 sampai 43200 (0 berarti tanpa jeda). Contoh: 30. Ketik /cancel untuk batal.`
      );
      return;
    }

    if (action === 'clear' || action === 'remove') {
      await telegramBotClient
        .editMessageReplyMarkup(
          {
            inline_keyboard: [
              [
                {
                  text:
                    action === 'clear'
                      ? `🗑 Ya, hapus media ${index + 1}`
                      : `🗑 Ya, hapus bagian ${index + 1}`,
                  callback_data: `${this.name}:${action}ok:${index + 1}`,
                },
                { text: '🔙 Kembali', callback_data: `${this.name}:parts` },
              ],
            ],
          },
          { chat_id: context.chatId, message_id: draft.message }
        )
        .catch(() => {});
      return;
    }

    if (action === 'clearok') {
      draft.values[index].media = [];
    } else {
      draft.values.splice(index, 1);
      const input = await this._telegramBotService.getInput(context.chatId);
      if (
        input?.command === this.name &&
        input.state?.action === 'compose' &&
        input.state.index >= index
      ) {
        await this.focus(
          context,
          input.state.index === index ? 0 : input.state.index - 1
        );
      }
    }

    return this.render(context, draft, 'parts');
  }

  private async changeOption(
    context: TelegramBotContext,
    draft: TelegramBotDraft,
    action: string,
    id: string,
    page: number
  ) {
    if (action === 'tag') {
      const tag = (
        await this._postsService.getTags(context.organization.id)
      ).find((p) => p.id === id);
      if (!tag) {
        await this.render(context, draft, 'options', false, page);
        return 'Tag ini sudah tidak ada. Pilih tag lain yang masih tersedia.';
      }

      draft.tags = draft.tags.some((p) => p.label === tag.name)
        ? draft.tags.filter((p) => p.label !== tag.name)
        : [...draft.tags, { value: tag.name, label: tag.name }];
      return this.render(context, draft, 'options', false, page);
    }

    if (action === 'repeat' && id === 'custom') {
      await this._telegramBotService.setInput(context.chatId, this.name, {
        action: 'repeat',
        index: await this.part(context),
      });
      await telegramBotClient.sendMessage(
        context.chatId,
        'Mau diulang setiap berapa hari? Ketik angka 1 sampai 365. Contoh: 7. Ketik /cancel untuk batal.'
      );
      return;
    }

    if (action === 'repeat') {
      const days = Math.min(Math.max(Math.floor(+id || 0), 0), 365);
      if (days) {
        draft.repeat = days;
      } else {
        delete draft.repeat;
      }
    }

    if (action === 'short') {
      if (context.organization.shortlink !== 'ASK') {
        return 'Tautan pendek mengikuti pengaturan organisasi. Ubah pengaturan organisasi di dashboard Postiz kalau perlu.';
      }

      draft.shortLink = !draft.shortLink;
    }

    if (action === 'sign') {
      const signature = await this.signature(context);
      if (!signature) {
        return 'Kamu belum punya tanda tangan bawaan. Buat dulu di dashboard Postiz, lalu coba lagi.';
      }

      const [part] = draft.values;
      part.content = part.content.endsWith(signature)
        ? part.content.slice(0, -signature.length)
        : part.content + signature;
    }

    return this.render(context, draft, 'options');
  }

  private async pickTime(
    context: TelegramBotContext,
    message: TelegramBot.Message,
    state: Record<string, any>
  ) {
    const draft = await this.load(context);
    if (!draft) {
      await this.clearInput(context);
      await telegramBotClient.sendMessage(
        context.chatId,
        'Postingan ini sudah tidak ada. Kirim teks, foto, atau video baru. Contoh teks: Diskon 20% sampai Minggu!'
      );
      return;
    }

    const date = parseDate(message.text || '', context.timezone);
    if (!date || !date.isAfter(dayjs())) {
      const example = dayjs()
        .tz(context.timezone)
        .add(1, 'day')
        .format('YYYY-MM-DD HH:mm');
      await telegramBotClient.sendMessage(
        context.chatId,
        date
          ? `Waktu itu sudah lewat. Ketik tanggal dan jam di masa depan. Contoh: ${example}. Ketik /cancel untuk batal.`
          : `Tanggal atau jamnya belum benar. Ketik dengan format YYYY-MM-DD HH:mm. Contoh: ${example} (zona waktu kamu: ${context.timezone}). Ketik /cancel untuk batal.`
      );
      return;
    }

    await this.focus(context, +state.index || 0);
    return this.publish(
      context,
      draft,
      'time',
      date.format('YYYY-MM-DDTHH:mm:ss'),
      false
    );
  }

  private async pickRepeat(
    context: TelegramBotContext,
    message: TelegramBot.Message,
    state: Record<string, any>
  ) {
    const draft = await this.load(context);
    if (!draft) {
      await this.clearInput(context);
      await telegramBotClient.sendMessage(
        context.chatId,
        'Postingan ini sudah tidak ada. Kirim teks, foto, atau video baru. Contoh teks: Diskon 20% sampai Minggu!'
      );
      return;
    }

    const text = (message.text || '').trim();
    const days = /^\d{1,3}$/.test(text) ? +text : 0;
    if (!days || days > 365) {
      await telegramBotClient.sendMessage(
        context.chatId,
        'Ketik angka dari 1 sampai 365. Contoh: 7. Ketik /cancel untuk batal.'
      );
      return;
    }

    draft.repeat = days;
    await this.focus(context, +state.index || 0);
    await this.render(context, draft, 'options', true);
  }

  private async pickDelay(
    context: TelegramBotContext,
    message: TelegramBot.Message,
    state: Record<string, any>
  ) {
    const draft = await this.load(context);
    const index = +state.index || 0;
    if (!draft || !draft.values[index]) {
      await this.clearInput(context);
      await telegramBotClient.sendMessage(
        context.chatId,
        'Postingan ini sudah tidak ada. Kirim teks, foto, atau video baru. Contoh teks: Diskon 20% sampai Minggu!'
      );
      return;
    }

    const text = (message.text || '').trim();
    const minutes = /^\d{1,5}$/.test(text) ? +text : -1;
    if (minutes < 0 || minutes > 43200) {
      await telegramBotClient.sendMessage(
        context.chatId,
        'Ketik angka dari 0 sampai 43200 menit (0 berarti tanpa jeda). Contoh: 30. Ketik /cancel untuk batal.'
      );
      return;
    }

    if (minutes) {
      (draft.values[index] as { delay?: number }).delay = minutes;
    } else {
      delete (draft.values[index] as { delay?: number }).delay;
    }

    await this.focus(context, +state.focus || 0);
    await this.render(context, draft, 'parts', true);
  }

  private async publish(
    context: TelegramBotContext,
    draft: TelegramBotDraft,
    action: Publish,
    picked: string | undefined,
    inline: boolean,
    confirmed = false
  ) {
    const integrations = (await this.integrations(context)).filter((p) =>
      draft.selected.includes(p.id)
    );
    if (!integrations.length) {
      throw new HttpException(
        draft.group
          ? 'Akun postingan ini nonaktif atau harus dihubungkan ulang. Perbaiki dulu di Postiz, lalu coba lagi.'
          : 'Pilih minimal satu akun dulu ya — ketuk nama akunnya di daftar.',
        400
      );
    }

    const existing = draft.group
      ? await this._postsService
          .getPost(context.organization.id, draft.values[0]?.id)
          .catch((): null => null)
      : undefined;
    if (draft.group && !existing?.posts?.length) {
      throw new HttpException(
        'Postingan ini sudah tidak ada, jadi tidak bisa diubah. Buat postingan baru dengan mengirim teks, foto, atau video. Contoh teks: Diskon 20% sampai Minggu!',
        400
      );
    }

    const state = existing?.posts[0].state;
    const date =
      action === 'now'
        ? dayjs.utc().format('YYYY-MM-DDTHH:mm:ss')
        : picked ||
          (existing && (action === 'draft' || action === 'update')
            ? dayjs
                .utc(existing.posts[0].publishDate)
                .format('YYYY-MM-DDTHH:mm:ss')
            : await this._postsService.findFreeDateTime(
                context.organization.id
              ));
    if (
      action === 'update' &&
      state === 'QUEUE' &&
      !dayjs.utc(date).isAfter(dayjs.utc())
    ) {
      throw new HttpException(
        'Waktu terbit postingan ini sudah lewat. Pilih waktu baru atau simpan sebagai draf.',
        400
      );
    }

    const type =
      action === 'now'
        ? 'now'
        : action === 'draft' || (action === 'update' && state === 'DRAFT')
        ? 'draft'
        : action === 'update' && state !== 'QUEUE'
        ? 'update'
        : 'schedule';

    // every channel of the batch keeps its own rows, group and settings: the
    // parts match each channel's rows by the per-channel ids the draft
    // carries, with the opened channel's id and the position as fallback
    const batch = existing?.group
      ? await this._postsService
          .getPostsByGroup(context.organization.id, existing.group)
          .catch((): null => null)
      : null;
    const chains = new Map(
      [...(batch?.siblings || []), existing]
        .filter((p) => p?.integration)
        .map((p) => [p.integration, p] as const)
    );

    const posts = integrations.map((p) => {
      const chain = chains.get(p.id);
      const opened = !!existing && p.id === existing.integration;
      return {
        integration: { id: p.id },
        group: chain?.group || makeId(10),
        settings: {
          ...providerSettingsDefaults(
            this._integrationManager.getSocialIntegration(p.providerIdentifier),
            draft.settings?.[p.id] || {}
          ),
          __type: p.providerIdentifier,
        },
        value: draft.values.map((v, index) => {
          const own = (v as { ids?: Record<string, string> }).ids?.[p.id];
          const old = own
            ? chain?.posts.find((o) => o.id === own)
            : opened
            ? chain?.posts.find((o) => o.id === v.id)
            : chain?.posts?.[index];
          return {
            ...(old ? { id: old.id } : {}),
            content: v.content,
            delay: (v as { delay?: number }).delay ?? old?.delay ?? 0,
            image: v.media,
          };
        }),
      };
    });

    const errors = (
      await this._postsService.validatePosts(context.organization.id, posts)
    )
      .map((p) => ({
        id: p.id,
        name: p.name,
        error: p.emptyContent
          ? 'Postingan harus berisi minimal satu karakter atau satu gambar. Tambahkan isi dulu.'
          : type === 'draft'
          ? ''
          : !p.valid
          ? translateError(p.settingsError || 'Perbaiki pengaturan akun ini')
          : p.errors !== true
          ? translateError(p.errors)
          : p.tooLong
          ? `Maksimal ${p.maximumCharacters} karakter. Kurangi teksnya.`
          : '',
      }))
      .filter((p) => p.error);

    if (errors.length) {
      await sendLongMessage(
        context.chatId,
        [
          'Postingan ini belum bisa diterbitkan di:',
          ...errors.map((p) => `- ${p.name}: ${p.error}`),
          '',
          draft.group
            ? 'Perbaiki pengaturannya atau ubah postingannya, lalu coba lagi.'
            : 'Perbaiki pengaturan akun yang bermasalah, hapus centang akunnya, atau ubah postingannya, lalu coba lagi.',
        ].join('\n'),
        {
          reply_markup: {
            inline_keyboard: [
              ...chunk(
                errors.map((p) => ({
                  text: this.cut(`⚙️ ${p.name}`),
                  callback_data: `settings:open:${p.id}`,
                })),
                2
              ),
              [
                {
                  text: '📝 Lihat postingan',
                  callback_data: `${this.name}:show`,
                },
              ],
            ],
          },
        }
      );
      return;
    }

    if (
      !confirmed &&
      state === 'PUBLISHED' &&
      ['now', 'slot', 'time'].includes(action)
    ) {
      const compact =
        action === 'time' ? dayjs.utc(date).format('YYYYMMDDHHmm') : '';
      const text = 'Postingan ini sudah pernah terbit. Terbitkan lagi?';
      const reply_markup = {
        inline_keyboard: [
          [
            {
              text: '✅ Ya',
              callback_data: `${this.name}:publishok:${action}${
                compact ? `:${compact}` : ''
              }`,
            },
            { text: '❌ Batal', callback_data: `${this.name}:main` },
          ],
        ],
      };
      const edited =
        draft.message &&
        (await telegramBotClient
          .editMessageText(text, {
            chat_id: context.chatId,
            message_id: draft.message,
            reply_markup,
          })
          .then(() => true)
          .catch(() => false));
      if (!edited) {
        await telegramBotClient.sendMessage(context.chatId, text, {
          reply_markup,
        });
      }
      return;
    }

    const preference = context.organization.shortlink;
    const shortLink =
      preference !== 'NO' &&
      (preference === 'YES' || !!draft.shortLink) &&
      this._shortLinkService.askShortLinkedin(
        draft.values.map((p) => p.content)
      );

    let body: Awaited<ReturnType<PostsService['mapTypeToPost']>>;
    try {
      body = await this._postsService.mapTypeToPost(
        {
          type,
          date,
          shortLink,
          tags: draft.tags,
          ...(draft.repeat ? { inter: draft.repeat } : {}),
          posts,
        } as any,
        context.organization.id
      );
    } catch (err: any) {
      const message = err?.getResponse?.()?.message || err?.message;
      throw new HttpException(
        `Postingan ini belum bisa disimpan: ${
          (Array.isArray(message) ? message[0] : message) ||
          'kesalahan yang tidak diketahui'
        }. Periksa postingannya, lalu coba lagi.`,
        400
      );
    }

    const created = await this._postsService.createPost(
      context.organization.id,
      body,
      'TELEGRAM',
      !!existing
    );

    await this._telegramBotService.deleteDraft(context.chatId);
    await this.clearInput(context);

    const when = `${formatDate(date, context.timezone)} (${context.timezone})`;
    const text = [
      type === 'now'
        ? 'Postingan kamu sedang diterbitkan di:'
        : type === 'update'
        ? state === 'PUBLISHED'
          ? 'Postingan kamu diperbarui di Postiz, tapi tidak diterbitkan ulang:'
          : 'Postingan kamu diperbarui, tapi tidak diterbitkan ulang:'
        : type === 'draft'
        ? `Postingan kamu ${
            existing ? 'diperbarui dan ' : ''
          }disimpan sebagai draf untuk ${when} di:`
        : existing
        ? `Postingan kamu diperbarui dan dijadwalkan untuk ${when} di:`
        : `Postingan kamu dijadwalkan untuk ${when} di:`,
      ...created.map(
        (p) =>
          `- ${integrations.find((i) => i.id === p.integration)?.name}: ${
            process.env.FRONTEND_URL
          }/p/${p.postId}?share=true`
      ),
    ].join('\n');

    const reply_markup = {
      inline_keyboard:
        type === 'now'
          ? []
          : chunk(
              created.map((p) => ({
                text: this.cut(
                  `✏️ Ubah ${
                    integrations.find((i) => i.id === p.integration)?.name
                  }`
                ),
                callback_data: `${this.name}:edit:${p.postId}`,
              })),
              2
            ),
    };

    const edited =
      inline &&
      text.length <= 4000 &&
      (await telegramBotClient
        .editMessageText(text, {
          chat_id: context.chatId,
          message_id: draft.message,
          disable_web_page_preview: true,
          reply_markup,
        })
        .then(() => true)
        .catch((err) => /not modified/i.test(err?.message || '')));
    if (edited) {
      return;
    }

    await telegramBotClient
      .editMessageReplyMarkup(
        { inline_keyboard: [] },
        { chat_id: context.chatId, message_id: draft.message }
      )
      .catch(() => {});
    await sendLongMessage(context.chatId, text, {
      disable_web_page_preview: true,
      reply_markup,
    });
  }

  private async render(
    context: TelegramBotContext,
    draft: TelegramBotDraft,
    view: View = 'main',
    fresh = false,
    page = 0
  ) {
    const all = await this.integrations(context);
    const root = draft.group && draft.values[0]?.id;
    const state = draft.group
      ? (root && (await this._postsService.getPostState(root))?.state) ||
        'DELETED'
      : '';
    const input = await this._telegramBotService.getInput(context.chatId);
    const { lines, inline_keyboard } =
      view === 'options'
        ? await this.options(context, draft, page)
        : view === 'parts'
        ? this.parts(draft)
        : view === 'settings'
        ? this.settings(draft, all)
        : this.main(draft, all, state);

    const text = (
      view === 'options'
        ? lines
        : [
            ...this.summary(context, draft, all, state),
            '',
            ...(input?.command === this.name && input.state?.action === 'add'
              ? [
                  `Teks atau media berikutnya akan menjadi bagian ${
                    draft.values.length + 1
                  }.`,
                ]
              : input?.command === this.name &&
                input.state?.action === 'compose' &&
                input.state.index > 0
              ? [
                  `Teks dan media baru akan masuk ke bagian ${
                    input.state.index + 1
                  }.`,
                ]
              : []),
            ...lines,
          ]
    )
      .join('\n')
      .slice(0, 4096);

    if (draft.message && !fresh) {
      const edited = await telegramBotClient
        .editMessageText(text, {
          chat_id: context.chatId,
          message_id: draft.message,
          reply_markup: { inline_keyboard },
        })
        .then(() => true)
        .catch((err) => /not modified/i.test(err?.message || ''));
      if (edited) {
        await this._telegramBotService.saveDraft(context.chatId, draft);
        return;
      }
    }

    draft.message = (
      await telegramBotClient.sendMessage(context.chatId, text, {
        reply_markup: { inline_keyboard },
      })
    ).message_id;
    await this._telegramBotService.saveDraft(context.chatId, draft);
  }

  private summary(
    context: TelegramBotContext,
    draft: TelegramBotDraft,
    all: Integration[],
    state: string
  ) {
    const date = draft.date
      ? `${formatDate(draft.date, context.timezone)} (${context.timezone})`
      : '';
    const max =
      draft.values.length > 1
        ? Math.max(80, Math.floor(2000 / draft.values.length))
        : 1500;
    const selected = all.filter((p) => draft.selected.includes(p.id));
    const links = this._shortLinkService.askShortLinkedin(
      draft.values.map((p) => p.content)
    );
    const preference = context.organization.shortlink;

    return [
      !draft.group
        ? 'Postingan baru'
        : state === 'DRAFT'
        ? `Mengedit draf untuk ${date}`
        : state === 'QUEUE'
        ? `Mengedit postingan terjadwal untuk ${date}`
        : state === 'PUBLISHED'
        ? `Mengedit postingan yang terbit pada ${date}. Terbit sekarang, Slot berikutnya, dan Pilih waktu akan menerbitkannya lagi.`
        : state === 'ERROR'
        ? `Mengedit postingan yang gagal terbit pada ${date}`
        : 'Mengedit postingan yang sudah tidak ada',
      ...draft.values.flatMap((p, index) => [
        '',
        `${draft.values.length > 1 ? `Bagian ${index + 1}: ` : ''}${
          htmlToText(p.content, max) || '(belum ada teks)'
        }`,
        ...(p.media.length ? [`Media: ${p.media.length}`] : []),
        ...(index && (p as { delay?: number }).delay
          ? [`Jeda: ${this.delayText(p)} setelah bagian sebelumnya`]
          : []),
      ]),
      '',
      this.cut(
        `${draft.group ? 'Akun' : 'Akun tujuan'}: ${
          selected.map((p) => this.label(p)).join(', ') ||
          'belum ada yang dipilih'
        }`,
        300
      ),
      ...(draft.tags.length
        ? [this.cut(`Tag: ${draft.tags.map((p) => p.label).join(', ')}`, 300)]
        : []),
      ...(draft.repeat ? [`Berulang ${this.every(draft.repeat)}`] : []),
      ...(links
        ? [
            `Tautan pendek: ${
              preference === 'YES' || (preference !== 'NO' && draft.shortLink)
                ? 'aktif'
                : 'nonaktif'
            }`,
          ]
        : []),
    ];
  }

  private main(draft: TelegramBotDraft, all: Integration[], state: string) {
    const parts = [
      { text: '➕ Tambah bagian', callback_data: `${this.name}:add` },
      { text: '✏️ Ubah bagian', callback_data: `${this.name}:parts` },
      { text: '⚙️ Opsi', callback_data: `${this.name}:options:0` },
    ];

    if (draft.group) {
      const integration = all.find((p) => draft.selected.includes(p.id));
      return {
        lines: [
          'Kirim teks atau media baru untuk mengubah postingan, lalu tekan Perbarui. Contoh teks: Diskon 20% sampai Minggu!',
          ...(draft.selected.length > 1
            ? [
                'Postingan ini terbit di beberapa akun sekaligus. Perubahan kamu berlaku untuk semuanya.',
              ]
            : []),
        ],
        inline_keyboard: [
          ...(integration
            ? [
                [
                  {
                    text: this.cut(`⚙️ ${integration.name}`),
                    callback_data: `settings:open:${integration.id}`,
                  },
                ],
              ]
            : []),
          parts,
          [
            { text: '🔄 Perbarui', callback_data: `${this.name}:update` },
            ...(state === 'DRAFT' || state === 'PUBLISHED'
              ? []
              : [
                  {
                    text: '📝 Simpan sebagai draf',
                    callback_data: `${this.name}:draft`,
                  },
                ]),
          ],
          [
            { text: '✈️ Terbit sekarang', callback_data: `${this.name}:now` },
            { text: '⏰ Slot berikutnya', callback_data: `${this.name}:slot` },
            { text: '📅 Pilih waktu', callback_data: `${this.name}:time` },
          ],
          [{ text: '❌ Batal', callback_data: `${this.name}:cancel` }],
        ],
      };
    }

    const listed = all.slice(0, MAX_CHANNELS);
    const selected = listed.filter((p) => draft.selected.includes(p.id));
    const inline = listed.length + selected.length + 9 <= 100;

    return {
      lines: [
        listed.length
          ? 'Pilih akun tujuan, lalu tentukan kapan postingan diterbitkan.'
          : 'Belum ada akun yang bisa dipakai. Tambahkan akun dulu dengan /connect.',
        ...(all.length > listed.length
          ? [
              `Hanya ${MAX_CHANNELS} akun pertama dari total ${all.length} akun yang ditampilkan.`,
            ]
          : []),
      ],
      inline_keyboard: [
        ...listed.map((p) => [
          {
            text: this.cut(
              `${draft.selected.includes(p.id) ? '[x]' : '[ ]'} ${this.label(
                p
              )}`
            ),
            callback_data: `${this.name}:toggle:${p.id}`,
          },
          ...(inline && draft.selected.includes(p.id)
            ? [{ text: '⚙️ Atur', callback_data: `settings:open:${p.id}` }]
            : []),
        ]),
        ...(listed.length
          ? [
              [
                {
                  text:
                    selected.length === listed.length
                      ? '❌ Hapus centang'
                      : '✅ Pilih semua',
                  callback_data: `${this.name}:all`,
                },
                ...(!inline && selected.length
                  ? [
                      {
                        text: '⚙️ Atur akun',
                        callback_data: `${this.name}:settings`,
                      },
                    ]
                  : []),
              ],
            ]
          : []),
        parts,
        ...(listed.length
          ? [
              [
                {
                  text: '✈️ Terbit sekarang',
                  callback_data: `${this.name}:now`,
                },
                {
                  text: '⏰ Slot berikutnya',
                  callback_data: `${this.name}:slot`,
                },
              ],
              [
                { text: '📅 Pilih waktu', callback_data: `${this.name}:time` },
                {
                  text: '📝 Simpan sebagai draf',
                  callback_data: `${this.name}:draft`,
                },
              ],
            ]
          : []),
        [{ text: '❌ Batal', callback_data: `${this.name}:cancel` }],
      ],
    };
  }

  private parts(draft: TelegramBotDraft) {
    return {
      lines: [
        'Bagian kedua dan seterusnya akan terbit sebagai komentar atau utas. Pilih bagian yang mau kamu ubah.',
      ],
      inline_keyboard: [
        ...draft.values.flatMap((p, index) =>
          chunk(
            [
              {
                text: `✏️ Teks ${index + 1}`,
                callback_data: `${this.name}:text:${index + 1}`,
              },
              ...(index
                ? [
                    {
                      text: `⏱ Jeda ${index + 1}${this.delayLabel(p)}`,
                      callback_data: `${this.name}:delay:${index + 1}`,
                    },
                  ]
                : []),
              ...(p.media.length
                ? [
                    {
                      text: `🗑 Media ${index + 1}`,
                      callback_data: `${this.name}:clear:${index + 1}`,
                    },
                  ]
                : []),
              ...(index
                ? [
                    {
                      text: `🗑 Bagian ${index + 1}`,
                      callback_data: `${this.name}:remove:${index + 1}`,
                    },
                  ]
                : []),
            ],
            3
          )
        ),
        [
          ...(draft.values.length < MAX_PARTS
            ? [{ text: '➕ Tambah bagian', callback_data: `${this.name}:add` }]
            : []),
          { text: '🔙 Kembali', callback_data: `${this.name}:main` },
        ],
      ],
    };
  }

  private delayText(part: TelegramBotDraft['values'][number]) {
    const delay = (part as { delay?: number }).delay || 0;
    if (!delay) {
      return '';
    }

    const hours = Math.floor(delay / 60);
    const minutes = delay % 60;
    return hours
      ? `${hours} jam${minutes ? ` ${minutes} mnt` : ''}`
      : `${delay} mnt`;
  }

  private delayLabel(part: TelegramBotDraft['values'][number]) {
    const text = this.delayText(part);
    return text ? ` (${text})` : '';
  }

  private settings(draft: TelegramBotDraft, all: Integration[]) {
    return {
      lines: ['Pilih akun yang pengaturannya mau kamu ubah.'],
      inline_keyboard: [
        ...chunk(
          all
            .filter((p) => draft.selected.includes(p.id))
            .slice(0, MAX_CHANNELS)
            .map((p) => ({
              text: this.cut(this.label(p)),
              callback_data: `settings:open:${p.id}`,
            })),
          2
        ),
        [{ text: '🔙 Kembali', callback_data: `${this.name}:main` }],
      ],
    };
  }

  private async options(
    context: TelegramBotContext,
    draft: TelegramBotDraft,
    page: number
  ) {
    const tags = await this._postsService.getTags(context.organization.id);
    const pages = Math.ceil(tags.length / TAGS_PER_PAGE);
    const current = Math.max(Math.min(page, pages - 1), 0);
    const signature = await this.signature(context);
    const preference = context.organization.shortlink;
    const custom = !!draft.repeat && ![1, 7, 30].includes(draft.repeat);

    return {
      lines: [
        'Opsi postingan kamu',
        '',
        this.cut(
          `Tag: ${
            draft.tags.map((p) => p.label).join(', ') ||
            (tags.length ? 'belum ada' : 'belum ada. Buat tag dengan /tags')
          }`,
          600
        ),
        `Pengulangan: ${draft.repeat ? this.every(draft.repeat) : 'nonaktif'}`,
        `Tautan pendek: ${
          preference === 'YES'
            ? 'aktif, sesuai pengaturan organisasi'
            : preference === 'NO'
            ? 'nonaktif, sesuai pengaturan organisasi'
            : draft.shortLink
            ? 'aktif'
            : 'nonaktif'
        }`,
        ...(signature
          ? [
              `Tanda tangan: ${
                draft.values[0].content.endsWith(signature)
                  ? 'aktif'
                  : 'nonaktif'
              }`,
            ]
          : []),
        '',
        'Ketuk tag untuk menambah atau menghapusnya.',
      ],
      inline_keyboard: [
        ...chunk(
          tags
            .slice(current * TAGS_PER_PAGE, (current + 1) * TAGS_PER_PAGE)
            .map((p) => ({
              text: this.cut(
                `${
                  draft.tags.some((t) => t.label === p.name) ? '[x]' : '[ ]'
                } ${p.name}`
              ),
              callback_data: `${this.name}:tag:${p.id}:${current}`,
            })),
          2
        ),
        ...(pages > 1
          ? [
              [
                ...(current > 0
                  ? [
                      {
                        text: 'Sebelumnya',
                        callback_data: `${this.name}:options:${current - 1}`,
                      },
                    ]
                  : []),
                ...(current < pages - 1
                  ? [
                      {
                        text: 'Berikutnya',
                        callback_data: `${this.name}:options:${current + 1}`,
                      },
                    ]
                  : []),
              ],
            ]
          : []),
        ...chunk(
          [
            ...[
              [0, 'Tidak berulang'],
              [1, 'Harian'],
              [7, 'Mingguan'],
              [30, 'Bulanan'],
            ].map(([days, label]) => ({
              text: `${(draft.repeat || 0) === days ? '[x] ' : ''}${label}`,
              callback_data: `${this.name}:repeat:${days}`,
            })),
            {
              text: custom
                ? `[x] Setiap ${draft.repeat} hari`
                : 'Atur jumlah hari',
              callback_data: `${this.name}:repeat:custom`,
            },
          ],
          3
        ),
        ...(preference === 'ASK' || signature
          ? [
              [
                ...(preference === 'ASK'
                  ? [
                      {
                        text: `🔗 Tautan pendek: ${
                          draft.shortLink ? 'aktif' : 'nonaktif'
                        }`,
                        callback_data: `${this.name}:short`,
                      },
                    ]
                  : []),
                ...(signature
                  ? [
                      {
                        text: `✍️ Tanda tangan: ${
                          draft.values[0].content.endsWith(signature)
                            ? 'aktif'
                            : 'nonaktif'
                        }`,
                        callback_data: `${this.name}:sign`,
                      },
                    ]
                  : []),
              ],
            ]
          : []),
        [
          {
            text: '📦 Simpan sebagai set',
            callback_data: 'sets:save',
          },
        ],
        [{ text: '🔙 Kembali', callback_data: `${this.name}:main` }],
      ],
    };
  }
}
