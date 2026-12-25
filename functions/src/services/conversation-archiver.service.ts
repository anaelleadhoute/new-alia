import { Message } from "../models/gpt";
import { getFirestoreService } from "./firestore.service";
import { getOpenAiInstance, LLM_Model } from "./openai.service";


const conversationCategories = [
    'general',
    'translation',
    'education',
    'entertainment',
    'productivity',
    'city council',
    'immigration',
    'administrative procedures',
    'taxes',
    'electricity and energy',
    'housing and rental',
    'healthcare and medical',
    'health insurance (kupat holim)',
    'national insurance (bituach leumi)',
    'employment and job search',
    'banking and finance',
    'transportation and driving',
    'hebrew language learning',
    'ulpan',
    'school enrollment',
    'childcare and daycare',
    'elderly care',
    'parenting',
    'family and relationships',
    'social services and welfare',
    'legal and residency status',
    'oleh benefits and rights',
    'community and social life',
    'cultural integration',
    'religion and jewish holidays',
    'food and groceries',
    'shopping and consumer',
    'emergency services',
    'mental health and wellbeing',
    'pension and retirement',
    'technology and digital services',
    'military and army',
    'neighborhood and local services',
];

type ConversationSummary = {
    summary: string;
    hasKids: boolean;
    tags: string[];
    insight: string;
    from: string;
    date: number;
};

export type CategorizedConversation = ConversationSummary & {
    sessionTime: number;
    id: string;
};

const conversationSchema = {
    properties: {
        summary: { type: 'string', description: 'Concise summary of the conversation' },
        hasKids: { type: 'boolean', description: 'Whether the user has kids based on the conversation' },
        tags: {
            type: 'array',
            items: { type: 'string', enum: conversationCategories },
            description: `For each user question/assistant response pair, pick the single most relevant tag from: ${conversationCategories.join(', ')}. One tag per exchange, in order.`,
        },
        insight: {
            type: 'string',
            description: 'A single short inference (max 4-5 words) about the user from the whole conversation, e.g. "user has kids", "studies mathematics", "self-employed worker".',
        },
    },
    required: ['summary', 'hasKids', 'tags', 'insight'],
};

export class ConversationArchiverService {

    private fireService = getFirestoreService();
    private openAiService = getOpenAiInstance();

    async archiveConversation(conversations: Message[], from: string): Promise<CategorizedConversation> {
        const categorizedConversations = await this.categorizeConversation(conversations, from);
        await this.fireService.saveCategorizedConversation(categorizedConversations);
        return categorizedConversations;
    }

    private async categorizeConversation(messages: Message[], from: string): Promise<CategorizedConversation> {
        const conversations = messages.slice(1);

        const transcript = conversations
            .map(m => `${m.role}: ${m.content}`)
            .join('\n');

        const duration = conversations[conversations.length - 1].time! - conversations[0].time!;

        const prompt = `Here is a full conversation between a user and an assistant.\n\n${transcript}\n\nBased on the entire conversation above:\n- Write a concise summary\n- Determine if the user has kids\n- For each user question / assistant response exchange, assign one tag from this list: ${conversationCategories.join(', ')}. Return them in order.\n- Write a single insight (max 4-5 words) about the user inferred from the whole conversation, e.g. "user has kids", "studies mathematics".`;

        const { data } = await this.openAiService.askWithModelAndTool<ConversationSummary>(
            prompt,
            LLM_Model.small,
            conversationSchema,
        );

        return { sessionTime: duration, ...data, tags: [...new Set(data.tags)], from, date: conversations[0].time } as CategorizedConversation;
    }
}




export function getConversationArchiver() {
    return new ConversationArchiverService();
}
