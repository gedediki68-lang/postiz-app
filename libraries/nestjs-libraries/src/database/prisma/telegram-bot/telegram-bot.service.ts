import { HttpException, HttpStatus, Injectable } from '@nestjs/common';
import { TelegramBotRepository } from '@gitroom/nestjs-libraries/database/prisma/telegram-bot/telegram-bot.repository';
import { telegramBotClient } from '@gitroom/nestjs-libraries/telegram-bot/telegram.bot.client';
import { ioRedis } from '@gitroom/nestjs-libraries/redis/redis.service';
import { makeSecureId } from '@gitroom/nestjs-libraries/services/make.secure.id';

export type TelegramBotMedia = {
  id: string;
  path: string;
  thumbnail?: string;
  alt?: string;
};

export type TelegramBotDraft = {
  organization: string;
  values: { id?: string; content: string; media: TelegramBotMedia[] }[];
  selected: string[];
  settings: Record<string, Record<string, any>>;
  tags: { value: string; label: string }[];
  repeat?: number;
  shortLink?: boolean;
  group?: string;
  date?: string;
  message?: number;
};

@Injectable()
export class TelegramBotService {
  private _username: string;

  constructor(private _telegramBotRepository: TelegramBotRepository) {}

  private async username() {
    try {
      this._username =
        this._username || (await telegramBotClient.getMe()).username;
    } catch (err) {}
    return this._username;
  }

  async getLinks(orgId: string, userId: string) {
    return {
      enabled: !!telegramBotClient,
      username: await this.username(),
      links: await this._telegramBotRepository.getLinks(orgId, userId),
    };
  }

  async createLinkCode(orgId: string, userId: string) {
    const username = await this.username();
    if (!username) {
      throw new HttpException(
        'The Telegram bot is not available',
        HttpStatus.BAD_REQUEST
      );
    }

    const code = makeSecureId(32);
    await ioRedis.set(
      `telegramBotLink:${code}`,
      JSON.stringify({ org: orgId, user: userId }),
      'EX',
      600
    );

    return { code, url: `https://t.me/${username}?start=${code}` };
  }

  async connectChat(
    code: string,
    chat: { chatId: string; name?: string; username?: string }
  ) {
    const link = JSON.parse(
      (await ioRedis.get(`telegramBotLink:${code}`)) || 'null'
    ) as { org: string; user: string } | null;
    if (!link) {
      return false;
    }

    await ioRedis.del(`telegramBotLink:${code}`);
    return this._telegramBotRepository.createOrUpdateLink(
      link.org,
      link.user,
      chat
    );
  }

  getLinkByChatId(chatId: string) {
    return this._telegramBotRepository.getLinkByChatId(chatId);
  }

  changeNotifications(chatId: string, notifications: boolean) {
    return this._telegramBotRepository.changeNotifications(
      chatId,
      notifications
    );
  }

  changeOrganization(chatId: string, orgId: string) {
    return this._telegramBotRepository.changeOrganization(chatId, orgId);
  }

  setInput(chatId: string, command: string, state: Record<string, any> = {}) {
    return ioRedis.set(
      `telegramBotInput:${chatId}`,
      JSON.stringify({ command, state }),
      'EX',
      3600
    );
  }

  async getInput(chatId: string) {
    return JSON.parse(
      (await ioRedis.get(`telegramBotInput:${chatId}`)) || 'null'
    ) as { command: string; state: Record<string, any> } | null;
  }

  clearInput(chatId: string) {
    return ioRedis.del(`telegramBotInput:${chatId}`);
  }

  async getDraft(chatId: string, orgId: string) {
    const draft = JSON.parse(
      (await ioRedis.get(`telegramBotPost:${chatId}`)) || 'null'
    ) as TelegramBotDraft | null;
    return draft?.organization === orgId && Array.isArray(draft.values)
      ? draft
      : null;
  }

  saveDraft(chatId: string, draft: TelegramBotDraft) {
    return ioRedis.set(
      `telegramBotPost:${chatId}`,
      JSON.stringify(draft),
      'EX',
      86400
    );
  }

  deleteDraft(chatId: string) {
    return ioRedis.del(`telegramBotPost:${chatId}`);
  }

  deleteLink(orgId: string, userId: string, id: string) {
    return this._telegramBotRepository.deleteLink(orgId, userId, id);
  }

  deleteLinkByChatId(chatId: string) {
    return this._telegramBotRepository.deleteLinkByChatId(chatId);
  }

  sendNotification(orgId: string, message: string) {
    if (!telegramBotClient) {
      return;
    }

    this._telegramBotRepository
      .getNotificationLinks(orgId)
      .then((links) =>
        Promise.all(
          links.map((p) =>
            telegramBotClient.sendMessage(p.chatId, message).catch(() => {})
          )
        )
      )
      .catch(() => {});
  }
}
