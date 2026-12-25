import { McpTool } from '../..';
import { Language } from '../../../models/User';
import { mcpBenefits } from './benefits';

export class BenefitsTool {
  language!: Language;

  constructor(language: Language) {
    this.language = language;
  }

  getTool(): McpTool {
    const { toolDef, fieldDef, fieldValues } = this.getToolDef();

    return {
      name: 'benefitsFinder',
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
          let filteredBenefits = mcpBenefits;

          if (args.category) {
            filteredBenefits = mcpBenefits.filter(
              (b) => b.category === args.category,
            );
          }

          const benefitsText = filteredBenefits
            .map((benefit) => {
              const info = {
                benefit: benefit.benefitName[this.language],
                description: benefit.description[this.language],
                eligibility: benefit.eligibility[this.language].join('; '),
                amount: benefit.amount[this.language],
                duration: benefit.duration[this.language],
                howToApply: benefit.howToApply[this.language].join('; '),
                tips: benefit.tips[this.language].join('; '),
                phone: benefit.phone || 'N/A',
                website: benefit.website || 'N/A',
              };
              return JSON.stringify(info);
            })
            .join('\n\n');

          const noBenefitMsg =
            this.language === Language.FRENCH
              ? 'Aucun avantage trouvé pour cette catégorie.'
              : this.language === Language.RUSSIAN
                ? 'Льгот для указанной категории не найдено.'
                : 'No benefit found for the specified category.';

          return {
            content: [
              {
                type: 'text' as const,
                text: benefitsText || noBenefitMsg,
              },
            ],
          };
        } catch (error: any) {
          const errorMsg =
            this.language === Language.FRENCH
              ? `Erreur lors de la récupération des avantages: ${error.message}`
              : this.language === Language.RUSSIAN
                ? `Ошибка при получении льгот: ${error.message}`
                : `Error fetching benefits: ${error.message}`;

          return {
            content: [
              {
                type: 'text' as const,
                text: errorMsg,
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
        'Find available benefits and rights for new immigrants (Olim Chadashim)',
      fieldDef: 'The benefit category',
      fieldValues: ['absorption', 'tax', 'health', 'education', 'customs'],
    };
  }
}
