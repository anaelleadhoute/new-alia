import { McpTool } from '../..';
import { Language } from '../../../models/User';
import { mcpHealthcareInfo } from './healthcare';

export class HealthcareTool {
  language!: Language;

  constructor(language: Language) {
    this.language = language;
  }

  getTool(): McpTool {
    const { toolDef, fieldDef, fieldValues } = this.getToolDef();

    return {
      name: 'healthcareNavigator',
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
          let filteredInfo = mcpHealthcareInfo;

          if (args.category) {
            filteredInfo = mcpHealthcareInfo.filter(
              (i) => i.category === args.category,
            );
          }

          const healthcareText = filteredInfo
            .map((info) => {
              const data = {
                title: info.title[this.language],
                description: info.description[this.language],
                details: info.details[this.language].join('; '),
                tips: info.tips[this.language].join('; '),
                healthFund: info.healthFund || 'N/A',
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
                  healthcareText ||
                  (this.language === Language.FRENCH
                    ? 'Aucune information santé trouvée pour cette catégorie.'
                    : 'No healthcare information found for the specified category.'),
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
                    ? `Erreur lors de la récupération des informations santé: ${error.message}`
                    : `Error fetching healthcare information: ${error.message}`,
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
      toolDef: 'Israeli healthcare system navigator for new immigrants',
      fieldDef: 'The healthcare information category',
      fieldValues: ['system', 'health-fund', 'process', 'usage'],
    };
  }
}
