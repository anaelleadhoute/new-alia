import { LLM_Model } from '../services/openai.service';
import { formatPhone } from '../services/utils';
import { getPrompt, PromptType } from '../services/prompts';
import { Message, UserDocument } from './gpt';
import { UserSubscription } from './Subscription';

export enum MediaType {
  images = 'images',
  text = 'text',
  voice = 'voice',
}

export type UserFlag = {
  id: string;
  date: number;
};

export enum Language {
  FRENCH = 'fr',
  RUSSIAN = 'ru',
  US = 'us',
}

export enum UserFlags {
  ALIA_FOR_YOUR_BUSINESS = 'ALIA_FOR_YOUR_BUSINESS',
  FIND_LISTINGS = 'FIND_LISTINGS',
  NEW_USER_ONBOARDING = 'NEW_USER_ONBOARDING',
  RELANCE_23_HOURS = 'RELANCE_AFTER_23_HOURS_NO_MESSAGE_SENT',
  SENT_10_MESSAGES = 'SENT_10_MESSAGES',
  TWO_DAYS_AWAY_FROM_TRIAL_END = 'TWO_DAYS_AWAY_FROM_TRIAL_END',
  MISSING_MEDIA = 'MISSING_MEDIA',
  REPERTOIRE = 'REPERTOIRE',
  NEW_PRICING = 'NEW_PRICING',
  NO_MORE_CREDIT = 'NO_MORE_CREDIT',
  REACTIVE_TRIAL = 'REACTIVE_TRIAL',
}

export type UserUsage = {
  text: number;
  images: number;
  voice: number;
};

export type UserMonthlyUsage = {
  [key: string]: UserUsage;
};

export type UserCommandEvent = {
  selectedTimes: number;
  command: string;
};

export class User {
  phone!: string;
  messages!: Message[];
  createdAt!: number;
  name!: string;
  model!: LLM_Model;
  planName!: UserSubscription;
  usage!: UserMonthlyUsage;
  blocked = false;
  paymentTime?: number;
  lastSeen?: number;
  flags: UserFlag[];
  language!: Language;
  listingSearches?: { id: string; results: number }[];
  email?: string;
  embassadorId?: string;
  documents!: UserDocument[];
  shouldOnboard?: boolean;
  promptVersion?: string;
  firstPaymentDueAlertTime?: number;

  constructor(
    user: Partial<User> | { phone: string; name: string },
    planName: UserSubscription,
    language: Language,
  ) {
    const { phone, name } = user;
    let data = user as any;

    this.listingSearches = [];

    if (data.createdAt) {
      Object.assign(this, user);
    } else {
      this.model = LLM_Model.small;
      this.phone = data.phone.includes('whatsapp')
        ? phone!
        : `whatsapp:${formatPhone(phone!)}`;
      this.createdAt = new Date().getTime();
      this.name = name!;
      this.language = language;
      this.messages = initUserConversation(language);
      this.documents = [];
    }

    if ((user as any).embassadorId!) {
      this.embassadorId = (user as any).embassadorId;
    }

    this.planName = planName;
    this.flags = [];
    this.usage = this.initiateUserUsage();
    this.shouldOnboard = true;
  }

  private initiateUserUsage(): UserMonthlyUsage {
    return {
      [`${billingMonth()}`]: {
        text: 0,
        voice: 0,
        images: 0,
      },
    } as UserMonthlyUsage;
  }
}

export function billingMonth(): string {
  const date = new Date();
  return `${date.getMonth() + 1}-${date.getFullYear()}`;
}

export function shouldResetHistory(messages: Message[]): boolean {
  const numberOfHours = 4;
  const numberOfMs = numberOfHours * 60 * 60 * 1000;
  if (messages.length === 1 && messages[0].important) {
    return false;
  }
  const lastMessage = messages[messages.length - 1];
  if (!!lastMessage) {
    const timeNow = new Date().getTime();
    return timeNow - lastMessage.time! > numberOfMs;
  } else {
    return false;
  }
}

export function initUserConversation(language: Language): Message[] {
  return [
    {
      content: getPrompt({ useCase: PromptType.base, language }),
      time: new Date().getTime(),
      role: 'user',
      important: true,
    },
  ];
}


export function userHasFlag(user: User, flag: string): boolean {
  const userFlags = user.flags || [];

  const hasFlag = userFlags.length
    ? userFlags.find((f) => f?.id === flag)
    : null;
  return !!hasFlag;
}

export function userSpeaksLanguage(
  language: 'fr' | 'ru' | 'us',
  referenceLanguage: 'fr' | 'ru' | 'us',
): boolean {
  return language === referenceLanguage;
}

export function userSpeaksFrench(language: string): boolean {
  return language === Language.FRENCH || !language;
}
