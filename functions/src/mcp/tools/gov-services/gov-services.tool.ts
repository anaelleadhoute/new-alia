import { McpTool } from '../..';
import { Language } from '../../../models/User';
import { mcpGovServices } from './gov-services';

export class GovServicesTool {
  language!: Language;

  constructor(language: Language) {
    this.language = language;
  }

  getTool(): McpTool {
    const { toolDef, fieldDef, fieldValues } = this.getToolDef();

    return {
      name: 'govServicesFinder',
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
          let filteredServices = mcpGovServices;

          if (args.category) {
            filteredServices = mcpGovServices.filter(
              (s) => s.category === args.category,
            );
          }

          const servicesText = filteredServices
            .map((service) => {
              const yesNo =
                this.language === Language.FRENCH
                  ? { yes: 'Oui', no: 'Non' }
                  : this.language === Language.RUSSIAN
                    ? { yes: 'Да', no: 'Нет' }
                    : { yes: 'Yes', no: 'No' };

              const info = {
                service: service.serviceName[this.language],
                ministry: service.ministry[this.language],
                description: service.description[this.language],
                requiredDocs: service.requiredDocs[this.language].join(', '),
                appointmentRequired: service.appointmentRequired
                  ? yesNo.yes
                  : yesNo.no,
                avgWaitTime: service.avgWaitTime?.[this.language] || 'N/A',
                tips: service.tips[this.language].join('; '),
                phone: service.phone || 'N/A',
                website: service.website || 'N/A',
                appointmentLink: service.appointmentLink || 'N/A',
              };
              return JSON.stringify(info);
            })
            .join('\n\n');

          const noServiceMsg =
            this.language === Language.FRENCH
              ? 'Aucun service trouvé pour cette catégorie.'
              : this.language === Language.RUSSIAN
                ? 'Услуг для указанной категории не найдено.'
                : 'No service found for the specified category.';

          return {
            content: [
              {
                type: 'text' as const,
                text: servicesText || noServiceMsg,
              },
            ],
          };
        } catch (error: any) {
          const errorMsg =
            this.language === Language.FRENCH
              ? `Erreur lors de la récupération des services: ${error.message}`
              : this.language === Language.RUSSIAN
                ? `Ошибка при получении услуг: ${error.message}`
                : `Error fetching services: ${error.message}`;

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
        'Find the appropriate government services for administrative procedures in Israel',
      fieldDef: 'The government service category',
      fieldValues: [
        'identity',
        'social-security',
        'tax',
        'municipal',
        'transportation',
      ],
    };
  }
}
