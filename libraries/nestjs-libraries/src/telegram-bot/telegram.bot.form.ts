import { HttpException } from '@nestjs/common';
import TelegramBot from 'node-telegram-bot-api';
import { sortBy } from 'lodash';
import { validate } from 'class-validator';
import { telegramBotClient } from '@gitroom/nestjs-libraries/telegram-bot/telegram.bot.client';
import { TelegramBotContext } from '@gitroom/nestjs-libraries/telegram-bot/telegram.bot.command.interface';
import { providerName } from '@gitroom/nestjs-libraries/telegram-bot/telegram.bot.helpers';
import { translateError } from '@gitroom/nestjs-libraries/telegram-bot/telegram.bot.errors';
import { TelegramBotService } from '@gitroom/nestjs-libraries/database/prisma/telegram-bot/telegram-bot.service';
import { IntegrationService } from '@gitroom/nestjs-libraries/database/prisma/integrations/integration.service';
import { IntegrationManager } from '@gitroom/nestjs-libraries/integrations/integration.manager';
import { SubscriptionService } from '@gitroom/nestjs-libraries/database/prisma/subscriptions/subscription.service';
import {
  pricing,
  PricingInnerInterface,
} from '@gitroom/nestjs-libraries/database/prisma/subscriptions/pricing';

const pageSize = 8;

export type TelegramBotFormView = {
  text: string;
  reply_markup?: TelegramBot.InlineKeyboardMarkup;
};

export type TelegramBotFormMessage = {
  chat_id: string;
  message_id: number;
};

export type TelegramBotFormState = {
  integrations?: string[];
  picker?: number;
  message?: number;
  [key: string]: any;
};

export type TelegramBotFormIntegration = Awaited<
  ReturnType<IntegrationService['getIntegrationsList']>
>[number];

type TelegramBotFormActionResult = boolean | string | void;

type TelegramBotFormToggle<Form extends TelegramBotFormState> = {
  action: string;
  key: Extract<keyof Form, string>;
  requiresAi?: boolean;
};

type TelegramBotFormOptions<Form extends TelegramBotFormState> = {
  command: string;
  telegramBotService: TelegramBotService;
  integrationService: IntegrationService;
  integrationManager: IntegrationManager;
  subscriptionService: SubscriptionService;
  plan: 'webhooks' | 'autoPost';
  planError: string;
  invalidError: string;
  unavailable: string;
  cancelled: string;
  state?: (state: Record<string, any>) => Form;
  save: (
    context: TelegramBotContext,
    message: TelegramBotFormMessage,
    form: Form
  ) => Promise<string | void>;
  beforeAction?: (
    context: TelegramBotContext,
    message: TelegramBotFormMessage,
    form: Form,
    action: string,
    value?: string
  ) => Promise<TelegramBotFormActionResult>;
  action?: (
    context: TelegramBotContext,
    message: TelegramBotFormMessage,
    form: Form,
    action: string,
    value: string | undefined,
    integrations: TelegramBotFormIntegration[]
  ) => Promise<TelegramBotFormActionResult>;
  toggles?: TelegramBotFormToggle<Form>[];
  checkLimit?: (
    context: TelegramBotContext,
    plan: PricingInnerInterface,
    create: boolean
  ) => Promise<void>;
  picker: {
    empty: string;
    text: (form: Form, page: string) => string;
  };
  view: {
    title: (form: Form) => string;
    target: (form: Form) => string;
    lines?: (form: Form) => string[];
    firstRow?: (form: Form) => TelegramBot.InlineKeyboardButton[];
    rows?: (form: Form) => TelegramBot.InlineKeyboardButton[][];
  };
};

export class TelegramBotForm<Form extends TelegramBotFormState> {
  constructor(private readonly options: TelegramBotFormOptions<Form>) {}

  async form(
    context: TelegramBotContext,
    message: TelegramBotFormMessage,
    action: string,
    value?: string
  ) {
    const pending = await this.options.telegramBotService.getInput(
      context.chatId
    );
    if (
      pending?.command !== this.options.command ||
      pending.state.message !== message.message_id
    ) {
      return this.options.unavailable;
    }

    const form = this.options.state
      ? this.options.state(pending.state)
      : (pending.state as Form);
    if (action === 'cancel') {
      await this.options.telegramBotService.clearInput(context.chatId);
      await this.edit(message, { text: this.options.cancelled });
      return;
    }

    if (action === 'save') {
      return this.options.save(context, message, form);
    }

    const before = await this.options.beforeAction?.(
      context,
      message,
      form,
      action,
      value
    );
    if (before) {
      return typeof before === 'string' ? before : undefined;
    }

    const toggle = this.options.toggles?.find((p) => p.action === action);
    if (
      !process.env.OPENAI_API_KEY &&
      toggle?.requiresAi &&
      !form[toggle.key]
    ) {
      return 'AI belum disetel di server ini, jadi fitur itu belum bisa dipakai.';
    }

    const integrations = await this.integrations(context);
    const custom = await this.options.action?.(
      context,
      message,
      form,
      action,
      value,
      integrations
    );
    if (custom) {
      return typeof custom === 'string' ? custom : undefined;
    }

    const values = form as Record<string, any>;
    if (toggle) {
      values[toggle.key] = !values[toggle.key];
    } else if (action === 'channels' || action === 'page') {
      form.picker = +value || 0;
    } else if (
      action === 'channel' &&
      integrations.some((p) => p.id === value)
    ) {
      form.integrations = form.integrations.includes(value)
        ? form.integrations.filter((p) => p !== value)
        : [...form.integrations, value];
    } else if (action === 'all') {
      form.integrations = [];
      delete form.picker;
    } else if (action === 'done') {
      delete form.picker;
    }

    await this.options.telegramBotService.setInput(
      context.chatId,
      this.options.command,
      form
    );
    await this.edit(
      message,
      form.picker === undefined
        ? await this.formView(context, form, integrations)
        : this.picker(form, integrations)
    );
  }

  async sendForm(context: TelegramBotContext, form: Form) {
    const view = await this.formView(context, form);
    const sent = await telegramBotClient.sendMessage(
      context.chatId,
      view.text,
      {
        reply_markup: view.reply_markup,
        disable_web_page_preview: true,
      }
    );
    await this.options.telegramBotService.setInput(
      context.chatId,
      this.options.command,
      {
        ...form,
        message: sent.message_id,
      }
    );
  }

  async check(context: TelegramBotContext, create = false) {
    if (!process.env.STRIPE_PUBLISHABLE_KEY) {
      return;
    }

    const subscription =
      await this.options.subscriptionService.getSubscriptionByOrganizationId(
        context.organization.id
      );
    const plan = pricing[subscription?.subscriptionTier || 'FREE'];
    if (!plan?.[this.options.plan]) {
      throw new HttpException(this.options.planError, 400);
    }

    await this.options.checkLimit?.(context, plan, create);
  }

  async invalid(value: object) {
    const [error] = await validate(value);
    return error
      ? translateError(
          error.constraints?.IsSafeWebhookUrl ||
            Object.values(error.constraints || {})[0] ||
            this.options.invalidError
        )
      : '';
  }

  async integrations(context: TelegramBotContext) {
    return sortBy(
      (
        await this.options.integrationService.getIntegrationsList(
          context.organization.id
        )
      ).filter((p) => !p.inBetweenSteps),
      (p) => (p.customName || p.name).toLowerCase()
    );
  }

  label(integration: {
    name: string;
    customName?: string | null;
    providerIdentifier: string;
  }) {
    return `${integration.customName || integration.name} (${providerName(
      this.options.integrationManager,
      integration.providerIdentifier
    )})`;
  }

  names(list: TelegramBotFormIntegration[]) {
    return `${list
      .slice(0, 10)
      .map((p) => this.label(p))
      .join(', ')}${
      list.length > 10 ? ` dan ${list.length - 10} lainnya` : ''
    }`;
  }

  async formView(
    context: TelegramBotContext,
    form: Form,
    list?: TelegramBotFormIntegration[],
    note?: string
  ): Promise<TelegramBotFormView> {
    const selected = (list || (await this.integrations(context))).filter((p) =>
      form.integrations.includes(p.id)
    );

    return {
      text: [
        this.options.view.title(form),
        this.options.view.target(form),
        `Akun: ${selected.length ? this.names(selected) : 'semua akun'}`,
        ...(this.options.view.lines?.(form) || []),
        ...(note ? ['', note] : []),
        '',
        'Ubah yang perlu lalu tekan Simpan. Ketik /cancel untuk batal.',
      ].join('\n'),
      reply_markup: {
        inline_keyboard: [
          [
            {
              text: `👥 Akun: ${selected.length || 'semua'}`,
              callback_data: `${this.options.command}:f:channels`,
            },
            ...(this.options.view.firstRow?.(form) || []),
          ],
          ...(this.options.view.rows?.(form) || []),
          [
            {
              text: '✅ Simpan',
              callback_data: `${this.options.command}:f:save`,
            },
            {
              text: '❌ Batal',
              callback_data: `${this.options.command}:f:cancel`,
            },
          ],
        ],
      },
    };
  }

  picker(form: Form, list: TelegramBotFormIntegration[]): TelegramBotFormView {
    const pages = Math.max(Math.ceil(list.length / pageSize), 1);
    const current = Math.min(Math.max(form.picker || 0, 0), pages - 1);

    return {
      text: list.length
        ? this.options.picker.text(
            form,
            pages > 1 ? ` (halaman ${current + 1} dari ${pages})` : ''
          )
        : this.options.picker.empty,
      reply_markup: {
        inline_keyboard: [
          ...list
            .slice(current * pageSize, (current + 1) * pageSize)
            .map((p) => [
              {
                text: `${
                  form.integrations.includes(p.id) ? '✅ ' : ''
                }${this.label(p)}`,
                callback_data: `${this.options.command}:f:channel:${p.id}`,
              },
            ]),
          [
            ...(current > 0
              ? [
                  {
                    text: '« Sebelumnya',
                    callback_data: `${this.options.command}:f:page:${
                      current - 1
                    }`,
                  },
                ]
              : []),
            ...(current < pages - 1
              ? [
                  {
                    text: 'Berikutnya »',
                    callback_data: `${this.options.command}:f:page:${
                      current + 1
                    }`,
                  },
                ]
              : []),
          ],
          [
            {
              text: 'Semua akun',
              callback_data: `${this.options.command}:f:all`,
            },
            {
              text: '✅ Selesai',
              callback_data: `${this.options.command}:f:done`,
            },
          ],
        ].filter((row) => row.length),
      },
    };
  }

  edit(message: TelegramBotFormMessage, view: TelegramBotFormView) {
    return telegramBotClient
      .editMessageText(view.text, {
        ...message,
        reply_markup: view.reply_markup,
        disable_web_page_preview: true,
      })
      .catch(() => {});
  }
}
