import { McpServer, McpTool } from '../mcp';
import {
  FunctionTool,
  ResponseFunctionToolCall,
  ResponseInput,
} from 'openai/resources/responses/responses';
import { LLMService } from './llm.service';
import { Language } from '../models/User';
import { Message } from '../models/gpt';
import { getAssistantPrompt } from './prompts';
import { cleanAnswer } from '../chat/clean';
import { Attachment, contentParts } from '../chat/attachments';

export class AssistantService {
  private mcpServer: McpServer;
  private llmService: LLMService;

  constructor(mcpServer: McpServer) {
    this.llmService = new LLMService();
    this.mcpServer = mcpServer;
  }

  private convertToolsToOpenAI(tools: McpTool[]): FunctionTool[] {
    return tools.map((tool) => ({
      type: 'function',
      name: tool.name,
      description: tool.description,
      parameters: tool.inputSchema,
      strict: false,
    }));
  }

  /**
   * Answers the user with access to the MCP tools.
   * Throws if the LLM can't be reached or no answer is produced, so the caller can fall back to the regular bot.
   */
  async processRequest(
    userText: string,
    language: Language,
    history: Message[] = [],
    options: {
      /** Added to the system prompt, e.g. what Alia remembers about this user. */
      extraInstructions?: string;
      /** Tools for this request only, e.g. the user's memory tools. */
      extraTools?: McpTool[];
      /** Photos and PDFs sent with this message; the model sees them next to the text. */
      attachments?: Attachment[];
      /** Called for each tool Alia runs (used by the measurement script). */
      onTool?: (name: string, args: string) => void;
      /** Called when a tool fails or returns an error. */
      onToolError?: (name: string, message: string) => void;
    } = {},
  ): Promise<string> {
    (options.extraTools || []).forEach((t) => this.mcpServer.registerTool(t));
    const tools = this.mcpServer.getTools();
    const openAiTools = this.convertToolsToOpenAI(tools);

    const system = options.extraInstructions
      ? `${getAssistantPrompt(language)}\n\n${options.extraInstructions}`
      : getAssistantPrompt(language);

    let input: ResponseInput = [
      { role: 'system', content: system },
      ...history.map(({ role, content }) => ({ role, content })),
      {
        role: 'user',
        content: options.attachments?.length ? contentParts(userText, options.attachments) : userText,
      },
    ];

    let currentStep = 0;
    let previousResponseId: string | undefined;
    const maxSteps = 5; // Prevent infinite loops

    while (currentStep < maxSteps) {
      currentStep++;

      const response = await this.llmService.askAi(
        input,
        openAiTools,
        previousResponseId,
      );

      previousResponseId = response.id;
      response.output
        .filter((item) => item.type === 'web_search_call')
        .forEach(() => options.onTool?.('web_search', ''));

      const toolCalls = response.output.filter(
        (item): item is ResponseFunctionToolCall => item.type === 'function_call',
      );

      if (toolCalls.length === 0) {
        if (!response.output_text) {
          throw new Error('MCP assistant produced no answer');
        }
        return cleanAnswer(response.output_text);
      }

      input = [];
      for (const toolCall of toolCalls) {
        const toolName = toolCall.name;

        console.log(`[mcp] Executing tool: ${toolName} ${toolCall.arguments}`);
        options.onTool?.(toolName, toolCall.arguments);

        try {
          const toolArgs = JSON.parse(toolCall.arguments || '{}');
          const result = await this.mcpServer.callTool(toolName, toolArgs);
          // MCP result content is an array of content objects. OpenAI expects a string for tool output usually.
          // We'll join the text content.
          const textContent = (
            result.content as { type: string; text: string }[]
          )
            .filter((c) => c.type === 'text')
            .map((c) => c.text)
            .join('\n');

          if (result.isError) {
            console.error(`[mcp] Tool ${toolName} returned an error: ${textContent}`);
            options.onToolError?.(toolName, textContent);
          }

          input.push({
            type: 'function_call_output',
            call_id: toolCall.call_id,
            output: textContent,
          });
        } catch (err: any) {
          console.error(`[mcp] Tool ${toolName} failed:`, err);
          options.onToolError?.(toolName, String(err?.message || err));
          input.push({
            type: 'function_call_output',
            call_id: toolCall.call_id,
            output: `Error: ${err.message}`,
          });
        }
      }
    }

    throw new Error('MCP assistant exceeded maximum steps');
  }
}
