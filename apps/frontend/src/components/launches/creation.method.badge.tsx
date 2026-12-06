import { FC } from 'react';
import clsx from 'clsx';

type CreationMethod =
  | 'UNKNOWN'
  | 'WEB'
  | 'API'
  | 'MCP'
  | 'AUTOPOST'
  | 'CLI'
  | 'TELEGRAM';

interface Props {
  creationMethod?: CreationMethod | string | null;
  size?: 'xs' | 'sm' | 'md';
  className?: string;
  ringColor?: string;
}

const tooltips: Record<string, string> = {
  WEB: 'Created from the web app',
  API: 'Created via the API',
  MCP: 'Created via MCP',
  AUTOPOST: 'Auto-posted by system',
  CLI: 'Created via the CLI',
  TELEGRAM: 'Created via the Telegram bot',
};

const tooltipFor = (m: string) => tooltips[m] || `Created via ${m}`;

const TelegramPlaneIcon: FC = () => (
  <svg
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    className="shrink-0"
    style={{ width: '1em', height: '1em' }}
  >
    <line x1="22" y1="2" x2="11" y2="13" />
    <polygon points="22 2 15 22 11 13 2 9 22 2" />
  </svg>
);

export const CreationMethodBadge: FC<Props> = ({
  creationMethod,
  size = 'xs',
  className,
  ringColor,
}) => {
  if (!creationMethod || creationMethod === 'UNKNOWN') return null;

  const sizeClasses =
    size === 'xs'
      ? 'h-[12px] px-[4px] text-[7px]'
      : size === 'md'
      ? 'h-[22px] px-[10px] text-[12px]'
      : 'h-[18px] px-[8px] text-[10px]';

  return (
    <div
      className={clsx(
        'inline-flex items-center justify-center rounded-full text-white font-bold uppercase tracking-wide leading-none cursor-default',
        sizeClasses,
        creationMethod === 'WEB' && 'bg-[#6b7280]',
        creationMethod === 'API' && 'bg-[#2563eb]',
        creationMethod === 'MCP' && 'bg-[#9333ea]',
        creationMethod === 'AUTOPOST' && 'bg-[#d97706]',
        creationMethod === 'CLI' && 'bg-[#0f766e]',
        creationMethod === 'TELEGRAM' && 'bg-[#229ed9] gap-[0.3em]',
        className
      )}
      style={ringColor ? { boxShadow: `0 0 0 2px ${ringColor}` } : undefined}
      data-tooltip-id="tooltip"
      data-tooltip-content={tooltipFor(creationMethod)}
    >
      {creationMethod === 'TELEGRAM' && <TelegramPlaneIcon />}
      {creationMethod}
    </div>
  );
};
