import {
  FunctionTool,
  Response,
  ResponseInput,
} from 'openai/resources/responses/responses';
import {
  getOpenAiInstance,
  LLM_Model,
  WEB_SEARCH_TOOL,
} from '../services/openai.service';



// Less thinking time than the rest of the bot: WhatsApp users wait for each reply, and the
// tools carry most of the knowledge. Measured with `npm run bench`.
const ASSISTANT_EFFORT = 'low';

export class LLMService {
  // Reuse the main bot's OpenAI client so both paths use the same API key.
  private openai = getOpenAiInstance().getClient();

  async askAi(
    input: ResponseInput,
    tools: FunctionTool[] = [],
    previousResponseId?: string,
  ): Promise<Response> {
    return this.openai.responses.create({
      model: process.env.ALIA_MODEL || LLM_Model.main,
      input,
      previous_response_id: previousResponseId,
      tools: [WEB_SEARCH_TOOL, ...tools],
      tool_choice: 'auto',
      reasoning: { effort: (process.env.ALIA_EFFORT as 'minimal' | 'low' | 'medium' | 'high') || ASSISTANT_EFFORT },
      text: { verbosity: 'low' },
    });
  }
}
