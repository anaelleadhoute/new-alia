import { McpTool } from '../..';
import { Language } from '../../../models/User';
import { mcpBankingInfo } from './banking';

export class BankingTool {
  language!: Language;

  constructor(language: Language) {
    this.language = language;
  }

  getTool(): McpTool {
    const { toolDef, fieldDef, fieldValues } = this.getToolDef();

    return {
      name: 'bankingGuide',
      description: toolDef,
      inputSchema: {
        type: 'object',
        properties: {
          category: {
            type: 'string',
            enum: fieldValues,
            description: fieldDef,
          },
        },
      },
      handler: async (args: { category?: string }) => {
        try {
          let filteredInfo = mcpBankingInfo;

          if (args.category) {
            filteredInfo = mcpBankingInfo.filter(
              (i) => i.category === args.category,
            );
          }

          const bankingText = filteredInfo
            .map((info) => {
              const data = {
                title: info.title[this.language],
                description: info.description[this.language],
                details: info.details[this.language].join('; '),
                tips: info.tips[this.language].join('; '),
                bankName: info.bankName || 'N/A',
                phone: info.phone || 'N/A',
                website: info.website || 'N/A',
              };
              return JSON.stringify(data);
            })
            .join('\n\n');

          return {
            content: [
              {
                type: 'text' as const,
                text:
                  bankingText ||
                  (this.language === Language.FRENCH
                    ? 'Aucune information bancaire trouvée pour cette catégorie.'
                    : 'No banking information found for the specified category.'),
              },
            ],
          };
        } catch (error: any) {
          return {
            content: [
              {
                type: 'text' as const,
                text:
                  this.language === Language.FRENCH
                    ? `Erreur lors de la récupération des informations bancaires: ${error.message}`
                    : `Error fetching banking information: ${error.message}`,
              },
            ],
            isError: true,
          };
        }
      },
    };
  }

  /** In English for every user: Alia still answers in the user's language. */
  private getToolDef() {
    return {
      toolDef:
        'Banking guide to help new immigrants navigate the Israeli banking system',
      fieldDef: 'The banking information category',
      fieldValues: ['setup', 'bank', 'payment', 'digital', 'costs'],
    };
  }
}
