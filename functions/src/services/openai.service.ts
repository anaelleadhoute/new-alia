import { User } from '../models/User';
import OpenAI from 'openai';
import {
  EasyInputMessage,
  WebSearchTool,
} from 'openai/resources/responses/responses';
import * as fs from 'fs';



export const REASONING_EFFORT = 'medium';


/**
 * The OpenAI models Alia uses, in one place: OpenAI shuts models down (gpt-5 and gpt-5-mini in December 2026), and
 * then every call fails with "model_not_found". Dates: https://platform.openai.com/docs/deprecations
 */
export enum LLM_Model {
  /** Writes the answers. */
  main = 'gpt-5.4',
  /** Small jobs, such as choosing what to remember. */
  small = 'gpt-5.4-mini',
}

export const WEB_SEARCH_TOOL: WebSearchTool = {
  type: 'web_search',
  search_context_size: 'low',
};

export class OpenAIService {
  // Created on first use, not at load time: Firebase's deploy step loads this code without
  // functions/.env, and the OpenAI client refuses to start without a key.
  private client?: OpenAI;
  private get instance(): OpenAI {
    if (!this.client) this.client = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });
    return this.client;
  }

  getClient() {
    return this.instance;
  }

  getTokens(content: string) {
    return Math.ceil(content.length / 4);
  }

  getModel(content: string) {
    if (this.getTokens(content) > 150) {
      return LLM_Model.main;
    }

    return LLM_Model.small;
  }

  async askWithContext(prompt: string, user: User) {
    const input: EasyInputMessage[] = (user.messages || []).map(
      ({ content, role }) => ({ content, role }),
    );
    input.push({ content: prompt, role: 'user' });

    const response = await this.instance.responses.create({
      model: this.getModel(prompt),
      input,
      tools: [WEB_SEARCH_TOOL],
      tool_choice: 'auto',
      reasoning: { effort: REASONING_EFFORT },
    });

    return this.cleanResponse(response.output_text);
  }

  async askWithoutContext(prompt: string, model?: LLM_Model) {
    const response = await this.instance.responses.create({
      model: model || this.getModel(prompt),
      input: prompt,
      reasoning: { effort: REASONING_EFFORT },
    });

    return this.cleanResponse(response.output_text);
  }

  async askWithModelAndTool<T = Record<string, unknown>>(
    prompt: string,
    model: LLM_Model,
    schema: { properties: Record<string, unknown>; required?: string[] },
  ): Promise<{ model: string; data: T; timestamp: string }> {
    const response = await this.instance.responses.create({
      model,
      input: prompt,
      tools: [WEB_SEARCH_TOOL],
      tool_choice: 'auto',
      reasoning: { effort: REASONING_EFFORT },
      text: {
        format: {
          type: 'json_schema',
          name: 'structured_response',
          schema: {
            type: 'object',
            properties: schema.properties,
            required: schema.required ?? Object.keys(schema.properties),
            additionalProperties: false,
          },
          strict: false,
        },
      },
    });

    const parsed = JSON.parse(response.output_text || '{}');

    return {
      model: response.model,
      data: parsed as T,
      timestamp: new Date().toISOString(),
    };
  }

  async transcribeAudio(filename: string) {
    const transcription = await this.instance.audio.transcriptions.create({
      file: fs.createReadStream(filename),
      model: 'whisper-1',
    });
    return transcription.text;
  }

  private cleanResponse(content: string) {
    return content.replace(/(\r\n|\n|\r)/gm, '\n');
  }
}


export function getOpenAiInstance() {
  return new OpenAIService();
}
