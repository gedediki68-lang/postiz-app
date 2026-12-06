import TelegramBot from 'node-telegram-bot-api';
import { Organization, Role, TelegramBotLink, User } from '@prisma/client';

export interface TelegramBotContext {
  chatId: string;
  from: TelegramBot.User;
  link?: TelegramBotLink;
  user?: User;
  organization?: Organization;
  role?: Role;
  timezone?: string;
}

export interface TelegramBotCommandInterface {
  name: string;
  description: string;
  unlinked?: boolean;
  hidden?: boolean;
  run(context: TelegramBotContext, text: string): Promise<void>;
  callback?(
    context: TelegramBotContext,
    data: string,
    query: TelegramBot.CallbackQuery
  ): Promise<string | void>;
  message?(
    context: TelegramBotContext,
    message: TelegramBot.Message
  ): Promise<void>;
  input?(
    context: TelegramBotContext,
    message: TelegramBot.Message,
    state: Record<string, any>
  ): Promise<void>;
}
