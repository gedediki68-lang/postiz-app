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

// The subset of Telegram formatting entities that has an HTML equivalent.
// Bold/underline/link use the tags the web composer produces (and
// sanitizePostContent keeps), the rest is still written out so the draft
// HTML stays faithful even though publishing flattens it.
const entityTags = (
  entity: TelegramBot.MessageEntity
): [string, string] | null => {
  // the typings predate blockquote entities, hence the string comparison
  switch (entity.type as string) {
    case 'bold':
      return ['<strong>', '</strong>'];
    case 'italic':
      return ['<em>', '</em>'];
    case 'underline':
      return ['<u>', '</u>'];
    case 'strikethrough':
      return ['<s>', '</s>'];
    case 'code':
      return ['<code>', '</code>'];
    case 'pre':
      return ['<pre>', '</pre>'];
    case 'blockquote':
    case 'expandable_blockquote':
      return ['<blockquote>', '</blockquote>'];
    case 'text_link':
      return entity.url ? [`<a href="${escape(entity.url)}">`, '</a>'] : null;
    default:
      return null;
  }
};

// Telegram entity offsets count UTF-16 code units, the same units js string
// indexes use, so slicing is direct even with emoji or multibyte characters.
// Entities of a message never overlap partially: one contains the other or
// they are disjoint, so a recursive walk produces correctly nested tags.
const renderEntities = (
  text: string,
  entities: TelegramBot.MessageEntity[]
): string => {
  const sorted = (entities || [])
    .filter((p) => p.length > 0)
    .sort((a, b) => a.offset - b.offset || b.length - a.length);
  const render = (
    start: number,
    end: number,
    list: TelegramBot.MessageEntity[]
  ): string => {
    let html = '';
    let pos = start;
    for (let i = 0; i < list.length; i++) {
      const entity = list[i];
      const from = entity.offset;
      const to = entity.offset + entity.length;
      if (from < pos || from >= end || to > end) {
        continue;
      }

      if (from > pos) {
        html += escape(text.slice(pos, from));
      }

      const inner: TelegramBot.MessageEntity[] = [];
      let j = i + 1;
      for (; j < list.length && list[j].offset < to; j++) {
        if (
          list[j].offset >= from &&
          list[j].offset + list[j].length <= to &&
          list[j].type !== entity.type
        ) {
          inner.push(list[j]);
        }
      }

      const tags = entityTags(entity);
      const content = render(from, to, inner);
      html += tags ? tags[0] + content + tags[1] : content;
      pos = to;
      i = j - 1;
    }

    return html + escape(text.slice(pos, end));
  };

  return render(0, text.length, sorted);
};

export const textToHtml = (
  text: string,
  entities: TelegramBot.MessageEntity[] = []
) => {
  if (!entities?.length) {
    return text
      .split('\n')
      .map((p) => `<p>${escape(p)}</p>`)
      .join('');
  }

  // an entity covering several lines is clipped per line, so every line is
  // a valid standalone <p> and multi-line formatting still applies
  const lines: { start: number; end: number }[] = [];
  let start = 0;
  for (let index = 0; index <= text.length; index++) {
    if (index === text.length || text[index] === '\n') {
      lines.push({ start, end: index });
      start = index + 1;
    }
  }

  return lines
    .map(({ start, end }) => {
      const clipped = entities.flatMap((entity) => {
        const from = Math.max(entity.offset, start);
        const to = Math.min(entity.offset + entity.length, end);
        return to > from
          ? [{ ...entity, offset: from - start, length: to - from }]
          : [];
      });
      return `<p>${renderEntities(text.slice(start, end), clipped)}</p>`;
    })
    .join('');
};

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
