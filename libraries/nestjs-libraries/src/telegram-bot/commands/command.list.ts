import { StartCommand } from '@gitroom/nestjs-libraries/telegram-bot/commands/start.command';
import { PostCommand } from '@gitroom/nestjs-libraries/telegram-bot/commands/post.command';
import { PostsCommand } from '@gitroom/nestjs-libraries/telegram-bot/commands/posts.command';
import { SearchCommand } from '@gitroom/nestjs-libraries/telegram-bot/commands/search.command';
import { ChannelsCommand } from '@gitroom/nestjs-libraries/telegram-bot/commands/channels.command';
import { ConnectCommand } from '@gitroom/nestjs-libraries/telegram-bot/commands/connect.command';
import { MediaCommand } from '@gitroom/nestjs-libraries/telegram-bot/commands/media.command';
import { ImageCommand } from '@gitroom/nestjs-libraries/telegram-bot/commands/image.command';
import { VideoCommand } from '@gitroom/nestjs-libraries/telegram-bot/commands/video.command';
import { SetsCommand } from '@gitroom/nestjs-libraries/telegram-bot/commands/sets.command';
import { SignaturesCommand } from '@gitroom/nestjs-libraries/telegram-bot/commands/signatures.command';
import { TagsCommand } from '@gitroom/nestjs-libraries/telegram-bot/commands/tags.command';
import { AnalyticsCommand } from '@gitroom/nestjs-libraries/telegram-bot/commands/analytics.command';
import { NotificationsCommand } from '@gitroom/nestjs-libraries/telegram-bot/commands/notifications.command';
import { AutopostCommand } from '@gitroom/nestjs-libraries/telegram-bot/commands/autopost.command';
import { WebhooksCommand } from '@gitroom/nestjs-libraries/telegram-bot/commands/webhooks.command';
import { PlugsCommand } from '@gitroom/nestjs-libraries/telegram-bot/commands/plugs.command';
import { TeamCommand } from '@gitroom/nestjs-libraries/telegram-bot/commands/team.command';
import { OrgCommand } from '@gitroom/nestjs-libraries/telegram-bot/commands/org.command';
import { ShortlinkCommand } from '@gitroom/nestjs-libraries/telegram-bot/commands/shortlink.command';
import { TimezoneCommand } from '@gitroom/nestjs-libraries/telegram-bot/commands/timezone.command';
import { AskCommand } from '@gitroom/nestjs-libraries/telegram-bot/commands/ask.command';
import { CancelCommand } from '@gitroom/nestjs-libraries/telegram-bot/commands/cancel.command';
import { UnlinkCommand } from '@gitroom/nestjs-libraries/telegram-bot/commands/unlink.command';
import { SettingsCommand } from '@gitroom/nestjs-libraries/telegram-bot/commands/settings.command';

export const commandList = [
  StartCommand,
  PostCommand,
  PostsCommand,
  SearchCommand,
  ChannelsCommand,
  ConnectCommand,
  MediaCommand,
  ImageCommand,
  VideoCommand,
  SetsCommand,
  SignaturesCommand,
  TagsCommand,
  AnalyticsCommand,
  NotificationsCommand,
  AutopostCommand,
  WebhooksCommand,
  PlugsCommand,
  TeamCommand,
  OrgCommand,
  ShortlinkCommand,
  TimezoneCommand,
  AskCommand,
  CancelCommand,
  UnlinkCommand,
  SettingsCommand,
];
