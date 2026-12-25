import { McpTool } from '../..';
import { Language } from '../../../models/User';
import { mcpTransportInfo } from './transportation';

export class TransportationTool {
  language!: Language;

  constructor(language: Language) {
    this.language = language;
  }

  getTool(): McpTool {
    const { toolDef, fieldDef, fieldValues } = this.getToolDef();

    return {
      name: 'transportationGuide',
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
          let filteredInfo = mcpTransportInfo;

          if (args.category) {
            filteredInfo = mcpTransportInfo.filter(
              (i) => i.category === args.category,
            );
          }

          const transportText = filteredInfo
            .map((info) => {
              const data = {
                title: info.title[this.language],
                description: info.description[this.language],
                details: info.details[this.language].join('; '),
                tips: info.tips[this.language].join('; '),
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
                  transportText ||
                  (this.language === Language.FRENCH
                    ? 'Aucune information transport trouvée pour cette catégorie.'
                    : 'No transportation information found for the specified category.'),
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
                    ? `Erreur lors de la récupération des informations transport: ${error.message}`
                    : `Error fetching transportation information: ${error.message}`,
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
      toolDef: 'Transportation guide in Israel for new immigrants',
      fieldDef: 'The transportation category',
      fieldValues: ['public-transport', 'private', 'micro-mobility', 'digital'],
    };
  }
}
