'use client';

import { FC, useCallback, useEffect, useRef, useState } from 'react';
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

const linkWatchTime = 120000;
const linkPollInterval = 5000;

const useTelegramBot = (waitingForLink: boolean) => {
  const fetch = useFetch();

  const load = useCallback(async () => {
    const response = await fetch('/telegram-bot');
    if (!response.ok) {
      throw new Error('Failed to load the Telegram bot');
    }
    return response.json();
  }, [fetch]);

  return useSWR<TelegramBotResponse>('telegram-bot', load, {
    refreshInterval: waitingForLink ? linkPollInterval : 0,
    refreshWhenHidden: false,
    refreshWhenOffline: false,
  });
};

export const TelegramBotComponent: FC = () => {
  const fetch = useFetch();
  const toaster = useToaster();
  const t = useT();
  const [watching, setWatching] = useState(false);
  const { data, error, isValidating, mutate } = useTelegramBot(watching);
  const [loading, setLoading] = useState(false);
  const [linkCode, setLinkCode] = useState<TelegramBotLinkCode | null>(null);
  const snapshot = useRef<string[]>([]);
  const links = data?.links || [];
  const command = linkCode ? `/start ${linkCode.code}` : '';

  const refresh = useCallback(() => {
    mutate();
  }, [mutate]);

  // a freshly generated code is watched for two minutes, so the linked
  // account appears in the list without a manual refresh
  useEffect(() => {
    if (!watching) {
      return;
    }
    const timeout = setTimeout(() => setWatching(false), linkWatchTime);
    return () => clearTimeout(timeout);
  }, [watching, linkCode]);

  useEffect(() => {
    if (!watching || !data?.links) {
      return;
    }
    const linked = data.links.find(
      (link) => !snapshot.current.includes(link.id)
    );
    if (linked) {
      setWatching(false);
      setLinkCode(null);
      toaster.show(
        t('telegram_bot_account_linked', 'Telegram account linked'),
        'success'
      );
    }
  }, [data?.links, watching, toaster, t]);

  const connect = useCallback(async () => {
    setLoading(true);
    try {
      const response = await fetch('/telegram-bot/link', {
        method: 'POST',
      });
      if (!response.ok) {
        throw new Error('Could not create the Telegram link code');
      }
      snapshot.current = (data?.links || []).map((link) => link.id);
      setLinkCode(await response.json());
      setWatching(true);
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
  }, [fetch, data, toaster, t]);

  const dismiss = useCallback(() => {
    setLinkCode(null);
    setWatching(false);
  }, []);

  const copyCommand = useCallback(() => {
    copy(command);
    toaster.show(
      t('telegram_bot_command_copied', 'Command copied to clipboard'),
      'success'
    );
  }, [command, toaster, t]);

  const copyLink = useCallback(() => {
    if (!linkCode) {
      return;
    }
    copy(linkCode.url);
    toaster.show(
      t('telegram_bot_link_copied', 'Link copied to clipboard'),
      'success'
    );
  }, [linkCode, toaster, t]);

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
            <div className="flex flex-col gap-[16px] border border-fifth rounded-[8px] p-[16px] mobile:p-[12px]">
              <div className="flex items-start justify-between gap-[12px]">
                <div className="flex flex-col gap-[4px]">
                  <div className="text-[14px] font-[600]">
                    {t(
                      'telegram_bot_link_account_title',
                      'Link your Telegram account'
                    )}
                  </div>
                  <div className="text-[12px] text-textItemBlur">
                    {t(
                      'telegram_bot_code_expires',
                      'The code expires in 10 minutes'
                    )}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={dismiss}
                  aria-label={t('close', 'Close')}
                  className="cursor-pointer w-[28px] h-[28px] flex items-center justify-center rounded-[8px] hover:bg-boxHover transition-colors text-textItemBlur"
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
                    <line x1="18" y1="6" x2="6" y2="18" />
                    <line x1="6" y1="6" x2="18" y2="18" />
                  </svg>
                </button>
              </div>
              <div className="flex flex-col gap-[8px]">
                <div className="text-[13px]">
                  {t(
                    'telegram_bot_deep_link_hint',
                    'Open the bot with this link, the code is filled in automatically'
                  )}
                </div>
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
                  <button
                    type="button"
                    onClick={copyLink}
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
                    {t('telegram_bot_copy_link', 'Copy link')}
                  </button>
                </div>
              </div>
              <div className="flex flex-col gap-[8px]">
                <div className="text-[13px]">
                  {t(
                    'telegram_bot_manual_command_hint',
                    'Already chatting with the bot? Telegram can drop the code from the link, in that case copy this command and send it to the bot manually'
                  )}
                </div>
                <div className="flex items-center gap-[8px] mobile:flex-col mobile:items-stretch">
                  <pre className="flex-1 bg-newBgColorInner border border-newBorder rounded-[8px] p-[16px] text-[13px] whitespace-pre-wrap break-all overflow-x-auto leading-[1.6]">
                    {command}
                  </pre>
                  <button
                    type="button"
                    onClick={copyCommand}
                    className="cursor-pointer px-[16px] h-[36px] bg-btnSimple hover:bg-boxHover transition-colors rounded-[8px] text-[13px] font-[600] flex items-center justify-center gap-[6px] shrink-0"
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
              </div>
              {watching && (
                <div className="flex items-center gap-[8px] text-[12px] text-textItemBlur">
                  <span className="w-[8px] h-[8px] rounded-full bg-green-500 animate-pulse shrink-0" />
                  {t(
                    'telegram_bot_waiting_for_link',
                    'Waiting for the account to link, this list refreshes automatically'
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      )}
      {(!!data?.enabled || !!links.length) && (
        <div className="my-[16px] mt-[16px] bg-sixth border-fifth border rounded-[4px] p-[24px] mobile:p-[12px] flex flex-col gap-[24px]">
          <div className="flex items-center justify-between gap-[12px]">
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
            <>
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
                        {new Date(link.createdAt).toLocaleDateString(
                          undefined,
                          {
                            timeZone: getTimezone(),
                          }
                        )}
                      </div>
                      <div
                        className="flex items-center gap-[4px] text-[12px] cursor-default"
                        data-tooltip-id="tooltip"
                        data-tooltip-content={t(
                          'telegram_bot_notifications_hint',
                          'Turn notifications on or off with the /notifications command in Telegram'
                        )}
                      >
                        {link.notifications ? (
                          <>
                            <svg
                              width="12"
                              height="12"
                              viewBox="0 0 24 24"
                              fill="none"
                              stroke="currentColor"
                              strokeWidth="2"
                              strokeLinecap="round"
                              strokeLinejoin="round"
                              className="text-green-500"
                            >
                              <path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9" />
                              <path d="M13.73 21a2 2 0 0 1-3.46 0" />
                            </svg>
                            <span className="text-green-500">
                              {t(
                                'telegram_bot_notifications_on',
                                'Notifications on'
                              )}
                            </span>
                          </>
                        ) : (
                          <>
                            <svg
                              width="12"
                              height="12"
                              viewBox="0 0 24 24"
                              fill="none"
                              stroke="currentColor"
                              strokeWidth="2"
                              strokeLinecap="round"
                              strokeLinejoin="round"
                              className="text-textItemBlur"
                            >
                              <path d="M13.73 21a2 2 0 0 1-3.46 0" />
                              <path d="M18.63 13A17.89 17.89 0 0 1 18 8" />
                              <path d="M6.26 6.26A5.86 5.86 0 0 0 6 8c0 7-3 9-3 9h14" />
                              <path d="M18 8a6 6 0 0 0-9.33-5" />
                              <line x1="1" y1="1" x2="23" y2="23" />
                            </svg>
                            <span className="text-textItemBlur">
                              {t(
                                'telegram_bot_notifications_off',
                                'Notifications off'
                              )}
                            </span>
                          </>
                        )}
                      </div>
                    </div>
                    <Button onClick={disconnect(link)}>
                      {t('disconnect', 'Disconnect')}
                    </Button>
                  </div>
                ))}
              </div>
              <div className="text-[12px] text-textItemBlur -mt-[8px]">
                {t(
                  'telegram_bot_notifications_hint',
                  'Turn notifications on or off with the /notifications command in Telegram'
                )}
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
};
