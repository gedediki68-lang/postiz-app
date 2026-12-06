'use client';

import { FC, useCallback, useState } from 'react';
import { useFetch } from '@gitroom/helpers/utils/custom.fetch';
import useSWR from 'swr';
import { Button } from '@gitroom/react/form/button';
import { useToaster } from '@gitroom/react/toaster/toaster';
import { deleteDialog } from '@gitroom/react/helpers/delete.dialog';
import { useT } from '@gitroom/react/translation/get.transation.service.client';
import { getTimezone } from '@gitroom/frontend/components/layout/set.timezone';
import copy from 'copy-to-clipboard';

interface TelegramBotLink {
  id: string;
  name: string | null;
  username: string | null;
  notifications: boolean;
  createdAt: string;
}

interface TelegramBotResponse {
  enabled: boolean;
  username?: string;
  links: TelegramBotLink[];
}

interface TelegramBotLinkCode {
  code: string;
  url: string;
}

const useTelegramBot = () => {
  const fetch = useFetch();

  const load = useCallback(async () => {
    const response = await fetch('/telegram-bot');
    if (!response.ok) {
      throw new Error('Failed to load the Telegram bot');
    }
    return response.json();
  }, [fetch]);

  return useSWR<TelegramBotResponse>('telegram-bot', load);
};

export const TelegramBotComponent: FC = () => {
  const fetch = useFetch();
  const toaster = useToaster();
  const t = useT();
  const { data, error, isValidating, mutate } = useTelegramBot();
  const [loading, setLoading] = useState(false);
  const [linkCode, setLinkCode] = useState<TelegramBotLinkCode | null>(null);
  const links = data?.links || [];
  const command = linkCode ? `/start ${linkCode.code}` : '';

  const refresh = useCallback(() => {
    mutate();
  }, [mutate]);

  const connect = useCallback(async () => {
    setLoading(true);
    try {
      const response = await fetch('/telegram-bot/link', {
        method: 'POST',
      });
      if (!response.ok) {
        throw new Error('Could not create the Telegram link code');
      }
      setLinkCode(await response.json());
    } catch {
      toaster.show(
        t(
          'telegram_bot_could_not_connect',
          'Could not connect Telegram, please try again'
        ),
        'warning'
      );
    } finally {
      setLoading(false);
    }
  }, [fetch, toaster, t]);

  const copyCommand = useCallback(() => {
    copy(command);
    toaster.show(
      t('telegram_bot_command_copied', 'Command copied to clipboard'),
      'success'
    );
  }, [command, toaster, t]);

  const disconnect = useCallback(
    (link: TelegramBotLink) => async () => {
      if (
        !(await deleteDialog(
          t(
            'are_you_sure_disconnect_telegram',
            'Are you sure you want to disconnect this Telegram account?'
          ),
          t('yes_disconnect', 'Yes, disconnect')
        ))
      ) {
        return;
      }
      try {
        const response = await fetch(`/telegram-bot/${link.id}`, {
          method: 'DELETE',
        });
        if (!response.ok) {
          throw new Error('Could not disconnect the Telegram account');
        }
        toaster.show(
          t('telegram_bot_disconnected', 'Telegram account disconnected'),
          'success'
        );
        mutate();
      } catch {
        toaster.show(
          t(
            'telegram_bot_could_not_disconnect',
            'Could not disconnect the Telegram account'
          ),
          'warning'
        );
      }
    },
    [fetch, mutate, toaster, t]
  );

  return (
    <div className="flex flex-col">
      <h3 className="text-[20px]">{t('telegram_bot', 'Telegram Bot')}</h3>
      <div className="text-textItemBlur mt-[4px]">
        {t(
          'telegram_bot_description',
          'Control Postiz from Telegram: create and schedule posts, list your channels and receive publish notifications.'
        )}
      </div>
      {!data && !error && (
        <div className="my-[16px] mt-[16px] bg-sixth border-fifth border rounded-[4px] p-[24px] mobile:p-[12px]">
          <div className="animate-pulse">{t('loading', 'Loading...')}</div>
        </div>
      )}
      {!data && !!error && (
        <div className="my-[16px] mt-[16px] bg-sixth border-fifth border rounded-[4px] p-[24px] mobile:p-[12px] flex items-center justify-between gap-[24px] mobile:flex-col mobile:items-stretch mobile:gap-[12px]">
          <div className="text-[14px]">
            {t(
              'telegram_bot_could_not_load',
              'Could not load the Telegram bot settings'
            )}
          </div>
          <Button onClick={refresh} loading={isValidating}>
            {t('try_again', 'Try again')}
          </Button>
        </div>
      )}
      {!!data && !data.enabled && (
        <div className="my-[16px] mt-[16px] bg-sixth border-fifth border rounded-[4px] p-[24px] mobile:p-[12px] flex flex-col">
          <div className="text-[14px]">
            {t(
              'telegram_bot_not_configured',
              'The Telegram bot is not configured on this server'
            )}
          </div>
          <div className="text-[12px] text-textItemBlur">
            {t(
              'telegram_bot_not_configured_description',
              'The server administrator must set {{variable}} to enable it',
              { variable: 'TELEGRAM_CONTROL_BOT_TOKEN' }
            )}
          </div>
        </div>
      )}
      {!!data?.enabled && (
        <div className="my-[16px] mt-[16px] bg-sixth border-fifth border rounded-[4px] p-[24px] mobile:p-[12px] flex flex-col gap-[24px]">
          <div className="flex items-center justify-between gap-[24px] mobile:flex-col mobile:items-stretch mobile:gap-[12px]">
            <div className="flex flex-col flex-1">
              {!!data.username && (
                <div className="text-[14px]">@{data.username}</div>
              )}
              <div className="text-[12px] text-textItemBlur">
                {t(
                  'telegram_bot_connect_description',
                  'Link your Telegram account to the bot with a one-time code'
                )}
              </div>
            </div>
            <Button onClick={connect} loading={loading}>
              {t('connect_telegram', 'Connect Telegram')}
            </Button>
          </div>
          {!!linkCode && (
            <div className="flex flex-col gap-[16px]">
              <div className="flex flex-wrap gap-[8px]">
                <a
                  className="cursor-pointer px-[16px] h-[36px] bg-[#612BD3] hover:bg-[#5520CB] text-white transition-colors rounded-[8px] text-[13px] font-[600] flex items-center gap-[6px]"
                  href={linkCode.url}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  <svg
                    width="13"
                    height="13"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <path d="M18 13v6a2 2 0 01-2 2H5a2 2 0 01-2-2V8a2 2 0 012-2h6" />
                    <polyline points="15 3 21 3 21 9" />
                    <line x1="10" y1="14" x2="21" y2="3" />
                  </svg>
                  {t('open_in_telegram', 'Open in Telegram')}
                </a>
              </div>
              <div className="flex flex-col gap-[6px]">
                <div className="text-[14px]">
                  {t(
                    'telegram_bot_send_command',
                    'Or send this command to the bot'
                  )}
                </div>
                <pre className="bg-newBgColorInner border border-newBorder rounded-[8px] p-[16px] text-[13px] whitespace-pre-wrap break-all overflow-x-auto leading-[1.6]">
                  {command}
                </pre>
              </div>
              <div className="flex flex-wrap gap-[8px]">
                <button
                  type="button"
                  onClick={copyCommand}
                  className="cursor-pointer px-[16px] h-[36px] bg-btnSimple hover:bg-boxHover transition-colors rounded-[8px] text-[13px] font-[600] flex items-center gap-[6px]"
                >
                  <svg
                    width="14"
                    height="14"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
                    <path d="M5 15H4a2 2 0 01-2-2V4a2 2 0 012-2h9a2 2 0 012 2v1" />
                  </svg>
                  {t('copy', 'Copy')}
                </button>
              </div>
              <div className="text-[12px] text-textItemBlur">
                {t(
                  'telegram_bot_code_expires',
                  'The code expires in 10 minutes'
                )}
              </div>
            </div>
          )}
        </div>
      )}
      {(!!data?.enabled || !!links.length) && (
        <div className="my-[16px] mt-[16px] bg-sixth border-fifth border rounded-[4px] p-[24px] mobile:p-[12px] flex flex-col gap-[24px]">
          <div className="flex items-center justify-between gap-[24px]">
            <div className="mt-[4px]">
              {t('telegram_bot_linked_accounts', 'Linked Telegram accounts')}
            </div>
            <button
              type="button"
              onClick={refresh}
              disabled={isValidating}
              className="cursor-pointer px-[16px] h-[36px] bg-btnSimple hover:bg-boxHover transition-colors rounded-[8px] text-[13px] font-[600] flex items-center gap-[6px] disabled:opacity-50 disabled:pointer-events-none"
            >
              <svg
                width="14"
                height="14"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M21.5 2v6h-6" />
                <path d="M21.34 15.57a10 10 0 11-.57-8.38L21.5 8" />
              </svg>
              {t('refresh', 'Refresh')}
            </button>
          </div>
          {!links.length ? (
            <div className="text-textItemBlur">
              {t(
                'telegram_bot_no_linked_accounts',
                'No Telegram accounts linked yet'
              )}
            </div>
          ) : (
            <div className="flex flex-col gap-[16px]">
              {links.map((link) => (
                <div
                  key={link.id}
                  className="flex items-center justify-between gap-[12px] p-[12px] border border-fifth rounded-[4px]"
                >
                  <div className="flex-1 min-w-0">
                    <div className="text-[14px] font-bold truncate">
                      {link.name ||
                        t('telegram_bot_account', 'Telegram account')}
                    </div>
                    {!!link.username && (
                      <div className="text-textItemBlur text-[12px] truncate">
                        @{link.username}
                      </div>
                    )}
                    <div className="text-textItemBlur text-[12px]">
                      {t('telegram_bot_linked_on', 'Linked on')}{' '}
                      {new Date(link.createdAt).toLocaleDateString(undefined, {
                        timeZone: getTimezone(),
                      })}
                    </div>
                  </div>
                  <Button onClick={disconnect(link)}>
                    {t('disconnect', 'Disconnect')}
                  </Button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
