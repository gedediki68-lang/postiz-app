import TelegramBot from 'node-telegram-bot-api';
import dayjs from 'dayjs';
import utc from 'dayjs/plugin/utc';
import timezone from 'dayjs/plugin/timezone';
import striptags from 'striptags';
import { cloneDeep, escape, get, set, unescape } from 'lodash';
import { IntegrationManager } from '@gitroom/nestjs-libraries/integrations/integration.manager';
import { telegramBotClient } from '@gitroom/nestjs-libraries/telegram-bot/telegram.bot.client';
import { getValidationSchemas } from '@gitroom/nestjs-libraries/chat/validation.schemas.helper';
import {
  getMetadataStorage,
  IS_OPTIONAL,
  ValidationTypes,
} from 'class-validator';
import { SocialProvider } from '@gitroom/nestjs-libraries/integrations/social/social.integrations.interface';

dayjs.extend(utc);
dayjs.extend(timezone);

export const providerName = (
  integrationManager: IntegrationManager,
  identifier: string
) =>
  (
    integrationManager.getSocialIntegration(identifier)?.name || identifier
  ).replace(/\s+/g, ' ');

export const textToHtml = (text: string) =>
  text
    .split('\n')
    .map((p) => `<p>${escape(p)}</p>`)
    .join('');

export const htmlToText = (html: string, max?: number) => {
  const text = unescape(
    striptags(
      (html || '')
        .replace(/<\/p>\s*<p[^>]*>/gi, '\n')
        .replace(/<br\s*\/?>/gi, '\n')
        .replace(/<\/li>\s*<li[^>]*>/gi, '\n')
    )
  ).trim();
  return max && text.length > max ? `${text.slice(0, max - 3)}...` : text;
};

export const cut = (text: string, max: number) =>
  text.length > max ? `${text.slice(0, max - 3)}...` : text;

export const formatDate = (date: string | Date, tz: string) =>
  dayjs.utc(date).tz(tz).format('YYYY-MM-DD HH:mm');

export const parseDate = (text: string, tz: string) => {
  const value = (text || '').trim();
  if (!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(value)) {
    return null;
  }

  const date = dayjs.tz(value, tz);
  return date.isValid() && date.format('YYYY-MM-DD HH:mm') === value
    ? date.utc()
    : null;
};

export const sendLongMessage = async (
  chatId: string,
  text: string,
  options: TelegramBot.SendMessageOptions = {}
) => {
  const parts: string[] = [];
  for (const line of (text || '').split('\n')) {
    const last = parts.length - 1;
    if (last >= 0 && parts[last].length + line.length + 1 <= 4000) {
      parts[last] += `\n${line}`;
    } else {
      parts.push(...(line.match(/[\s\S]{1,4000}/g) || ['']));
    }
  }

  for (const [index, part] of parts.entries()) {
    await telegramBotClient.sendMessage(
      chatId,
      part || ' ',
      index === parts.length - 1 ? options : {}
    );
  }
};

type ProviderSettingsSchema = {
  type?: string;
  enum?: any[];
  properties?: Record<string, ProviderSettingsSchema>;
};

const constructorSettings = (dto: any): Record<string, any> => {
  try {
    return { ...(new dto() || {}) };
  } catch (err) {
    return {};
  }
};

const activeValidation = (
  dto: any,
  key: string,
  settings: Record<string, any>
) => {
  try {
    return getMetadataStorage()
      .getTargetValidationMetadatas(dto, null, false, false)
      .filter(
        (item) =>
          item.propertyName === key &&
          item.type === ValidationTypes.CONDITIONAL_VALIDATION &&
          item.name !== IS_OPTIONAL
      )
      .every((item) => {
        try {
          return !!item.constraints?.[0]?.(settings, get(settings, key));
        } catch (err) {
          return false;
        }
      });
  } catch (err) {
    return true;
  }
};

const preferredEnum = (options: any[]) => {
  const values = (options || []).map(String);
  return values.length === 2 && values.includes('yes') && values.includes('no')
    ? options[values.indexOf('no')]
    : options?.[0];
};

// Mirrors the defaults the web composer registers when a channel is selected:
// constructor/property-initializer values of the provider DTO, then root enum
// and boolean defaults for fields active under the current settings.
// Existing values in `base` always win.
export const providerSettingsDefaults = (
  provider: SocialProvider,
  base: Record<string, any> = {}
) => {
  const values = cloneDeep(base);
  if (!provider?.dto) {
    return values;
  }

  for (const [key, value] of Object.entries(
    constructorSettings(provider.dto)
  )) {
    if (get(values, key) === undefined) {
      set(values, key, cloneDeep(value));
    }
  }

  const schema = getValidationSchemas()[provider.dto.name] as
    | ProviderSettingsSchema
    | undefined;
  for (const [key, property] of Object.entries(schema?.properties || {})) {
    if (
      get(values, key) !== undefined ||
      !activeValidation(provider.dto, key, values)
    ) {
      continue;
    }

    if (property.enum?.length) {
      set(values, key, preferredEnum(property.enum));
    } else if (property.type === 'boolean') {
      set(values, key, false);
    }
  }

  return values;
};
