import { Module } from '@nestjs/common';
import { TelegramBotManager } from '@gitroom/nestjs-libraries/telegram-bot/telegram.bot.manager';
import { commandList } from '@gitroom/nestjs-libraries/telegram-bot/commands/command.list';

@Module({
  providers: [TelegramBotManager, ...commandList],
})
export class TelegramBotModule {}
