import { PrismaRepository } from '@gitroom/nestjs-libraries/database/prisma/prisma.service';
import { Injectable } from '@nestjs/common';

@Injectable()
export class TelegramBotRepository {
  constructor(private _telegramBotLink: PrismaRepository<'telegramBotLink'>) {}

  getLinks(orgId: string, userId: string) {
    return this._telegramBotLink.model.telegramBotLink.findMany({
      where: { organizationId: orgId, userId, deletedAt: null },
      select: {
        id: true,
        name: true,
        username: true,
        notifications: true,
        createdAt: true,
      },
      orderBy: { createdAt: 'asc' },
    });
  }

  getNotificationLinks(orgId: string) {
    return this._telegramBotLink.model.telegramBotLink.findMany({
      where: {
        organizationId: orgId,
        notifications: true,
        deletedAt: null,
        organization: { deletedAt: null },
        user: {
          deletedAt: null,
          activated: true,
          organizations: {
            some: { organizationId: orgId, disabled: false },
          },
        },
      },
      select: { chatId: true },
    });
  }

  getLinkByChatId(chatId: string) {
    return this._telegramBotLink.model.telegramBotLink.findFirst({
      where: { chatId, deletedAt: null },
    });
  }

  createOrUpdateLink(
    orgId: string,
    userId: string,
    chat: { chatId: string; name?: string; username?: string }
  ) {
    const values = {
      organizationId: orgId,
      userId,
      name: chat.name || null,
      username: chat.username || null,
      deletedAt: null as Date | null,
    };

    return this._telegramBotLink.model.telegramBotLink.upsert({
      where: { chatId: chat.chatId },
      update: values,
      create: { ...values, chatId: chat.chatId },
      select: { id: true, organization: { select: { name: true } } },
    });
  }

  changeNotifications(chatId: string, notifications: boolean) {
    return this._telegramBotLink.model.telegramBotLink.updateMany({
      where: { chatId, deletedAt: null },
      data: { notifications },
    });
  }

  changeOrganization(chatId: string, orgId: string) {
    return this._telegramBotLink.model.telegramBotLink.updateMany({
      where: { chatId, deletedAt: null },
      data: { organizationId: orgId },
    });
  }

  deleteLink(orgId: string, userId: string, id: string) {
    return this._telegramBotLink.model.telegramBotLink.updateMany({
      where: { id, organizationId: orgId, userId, deletedAt: null },
      data: { deletedAt: new Date() },
    });
  }

  deleteLinkByChatId(chatId: string) {
    return this._telegramBotLink.model.telegramBotLink.updateMany({
      where: { chatId, deletedAt: null },
      data: { deletedAt: new Date() },
    });
  }
}
