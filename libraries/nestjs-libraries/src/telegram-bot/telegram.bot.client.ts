import TelegramBot from 'node-telegram-bot-api';

const allowedUpdates: any = JSON.stringify(['message', 'callback_query']);

export const telegramBotClient = process.env.TELEGRAM_CONTROL_BOT_TOKEN
  ? new TelegramBot(process.env.TELEGRAM_CONTROL_BOT_TOKEN, {
      polling: {
        autoStart: false,
        params: {
          timeout: 30,
          allowed_updates: allowedUpdates,
        },
      },
      ...(process.env.TELEGRAM_CONTROL_BOT_API_URL
        ? { baseApiUrl: process.env.TELEGRAM_CONTROL_BOT_API_URL }
        : {}),
    })
  : undefined;
