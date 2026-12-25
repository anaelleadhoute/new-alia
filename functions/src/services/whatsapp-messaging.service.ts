import axios from 'axios';
import { Language, MediaType, User } from '../models/User';
import * as os from 'os';
import * as path from 'path';
import { cutInChunks, getPhone, getTemplateLanguage, isHebrewText, log, noAwait } from './utils';
import { getAudioFailureResponse, getPrompt, PromptType } from './prompts';
import { saveStat } from './stats.service';
import { UserSubscription } from '../models/Subscription';
import { adminPhone, benPhone, customerSupportPhone, isMcpTestPhone } from '../models/phones';
import { getMcpAssistant } from '../mcp';
import * as fs from 'fs';
import { getOpenAiInstance, LLM_Model } from './openai.service';
import { getFirestoreService } from './firestore.service';
import { detectTextOnImage } from './images.service';


export class WhatsAppMessagingService {

  private readonly senderID = 506006352589977;
  private messagesURL = `https://graph.facebook.com/v15.0/${this.senderID}/messages`;
  // Token for the live Alia number (senderID above). Kept out of the code: set it in functions/.env.
  private readonly token = process.env.WHATSAPP_LIVE_TOKEN || '';
  private openAI = getOpenAiInstance();
  private firestore = getFirestoreService();

  async sendMetaMessage(phone: string, content: string) {
    const body = {
      messaging_product: 'whatsapp',
      to: phone,
      type: 'text',
      text: { body: content },
    };
    try {
      await this.query(body);
    } catch (error: any) {
      log(`Error sending message:, ${JSON.stringify(error.response.data)}`);
      return this.sendMessage(
        phone,
        `Oups, please contact /support  ERROR: 25`,
      );
    }
  }

  async sendMessage(phone: string, content: string) {
    const chunks = cutInChunks(content, 3000);
    for (let chunk of chunks) {
      await this.sendMetaMessage(phone, chunk);
    }
    return;
  }

  async getMetaMediaURL(mediaId: string): Promise<string | null> {
    const url = `https://graph.facebook.com/v15.0/${mediaId}`;
    try {
      const response = await axios.get(url, {
        headers: {
          Authorization: `Bearer ${this.token}`,
        },
      });
      return response.data.url;
    } catch (error: any) {
      console.error(
        'Error fetching media URL:',
        error.response ? error.response.data : error.message,
      );
      return null;
    }
  }

  async handleMetaAudio(audioURL: string, user: User) {
    const userPhone = getPhone(user.phone);
    const filePath = path.join(os.tmpdir(), `audio-${userPhone}-${Date.now()}.ogg`);

    await this.streamToFile(audioURL, filePath);

    try {
      const voiceTranscript = await this.openAI.transcribeAudio(filePath);
      if (voiceTranscript) {
        const isHebrew = isHebrewText(voiceTranscript);
        const prompt = isHebrew
          ? getPrompt({ useCase: PromptType.voice, language: user.language!, text: voiceTranscript })
          : voiceTranscript;

        const gptResponse = isHebrew
          ? await this.openAI.askWithoutContext(prompt)
          : await this.askAssistant(prompt, user);

        user.messages.push(
          { role: 'user', content: prompt, time: new Date().getTime() },
          { role: 'assistant', content: gptResponse, time: new Date().getTime() },
        );

        noAwait([
          this.sendMessage(userPhone, gptResponse),
          this.firestore.saveUserMessages(user, MediaType.voice),
          saveStat('voice'),
        ]);
      } else {
        await this.sendMessage(userPhone, getAudioFailureResponse(user.language!));
      }
    } finally {
      fs.unlink(filePath, () => { });
    }
  }


  async handleMetaTextRequest(
    request: string,
    user: User,
    from: string,
  ) {
    let reply = await this.handleMetaTextQuestion(request, user);

    user.messages.push(
      {
        role: 'user',
        content: request,
        time: new Date().getTime(),
      },
      {
        role: 'assistant',
        content: reply,
        time: new Date().getTime(),
      },
    );

    noAwait([
      this.sendMessage(from, reply),
      this.firestore.saveUserMessages(user, MediaType.text),
      saveStat('text'),
    ]);
  }


  async streamToFile(url: string, filePath: string): Promise<void> {
    const response = await axios.get(url, {
      headers: { Authorization: `Bearer ${this.token}` },
      responseType: 'stream',
    });
    return new Promise((resolve, reject) => {
      const writer = fs.createWriteStream(filePath);
      response.data.pipe(writer);
      writer.on('finish', resolve);
      writer.on('error', reject);
    });
  }

  async handleMetaImage(
    src: string,
    user: User,
    instructions?: string,
  ) {
    const userPhone = getPhone(user.phone);
    try {
      const imageBuffer = await this.downloadImage(src);
      const textFromImage = await detectTextOnImage(imageBuffer);
      if (textFromImage) {
        const prompt =
          !!instructions && instructions.length > 2
            ? getPrompt({
              useCase: PromptType.translateImageWithInstructions,
              language: user.language!,
              text: textFromImage,
              additionalInstructions: instructions,
            })
            : getPrompt({
              useCase: PromptType.translateImage,
              language: user.language!,
              text: textFromImage,
            });

        const aiAnswer = await this.openAI.askWithoutContext(prompt, LLM_Model.main);

        user.messages.push(
          { role: 'user', content: prompt, mediaContent: true, time: new Date().getTime() },
          { role: 'assistant', content: aiAnswer, time: new Date().getTime() },
        );

        noAwait([
          this.sendMessage(userPhone, aiAnswer),
          this.firestore.saveUserMessages(user, MediaType.images),
          saveStat('image'),
        ]);
      } else {
        noAwait([this.sendMessage(
          userPhone,
          'Désolé, nous n\'avons pas réussi a extraire le texte de l\'image, essayez une photo de meilleur qualité, plus cadré et plus lisible.',
        )]);
      }
    } catch (error) {
      console.log(error);
    }
  }


  async downloadImage(protectedUrl: string) {
    try {
      const response = await axios.get(protectedUrl, {
        headers: { Authorization: `Bearer ${this.token}` },
        responseType: 'arraybuffer',
      });
      // Save the image locally or return it for further processing
      return Buffer.from(response.data, 'binary');
    } catch (error) {
      throw error;
    }
  }


  async createNewMetaUser(
    phone: string,
    plan: UserSubscription,
    name: string,
    language: Language,
  ): Promise<User> {
    const user = new User(
      { phone: `whatsapp:+${phone}`, name: name || 'Meta User' },
      plan,
      language,
    );
    await this.firestore.upsertUser(user.phone, user);

    await this.alertAdmins(user);
    return user;
  }


  async alertAdmins(user: User) {
    const message = user.embassadorId
      ? `
    👤 ${user.name} | ${user.language} | ${getPhone(user.phone)} | ${user.embassadorId
      }`
      : `👤 ${user.name} | ${getPhone(user.phone)} | ${user.language}`;

    return Promise.all([
      this.sendMessage(getPhone(adminPhone), message),
      this.sendMessage(getPhone(benPhone), message),
    ]);
  }


  /**
   * Test phones get the MCP tool assistant; everyone else gets the regular bot.
   * If the MCP assistant fails, we fall back to the regular bot so the user still gets an answer.
   */
  private async askAssistant(prompt: string, user: User): Promise<string> {
    if (isMcpTestPhone(user.phone)) {
      try {
        return await getMcpAssistant(user.language!).processRequest(
          prompt,
          user.language!,
          user.messages || [],
        );
      } catch (error) {
        console.error('[mcp] Assistant failed, falling back to regular bot:', error);
      }
    }

    return this.openAI.askWithContext(prompt, user);
  }


  async handleMetaTextQuestion(question: string, user: User) {
    let answer = '';
    let prompt: string;

    prompt = isHebrewText(question)
      ? getPrompt({
        useCase: PromptType.translate,
        language: user.language!,
        text: question,
      })
      : question;

    try {
      answer = await this.askAssistant(prompt, user);
    } catch (error: any) {
      answer =
        'Hm, error, please send: /reset';
    }

    return answer;
  }


  sendAudioNote(phone: string, link: string) {
    const body = {
      messaging_product: 'whatsapp',
      to: phone,
      type: 'audio',
      audio: { link },
    };

    return this.query(body);
  }


  async sendTemplate(
    to: string,
    templateName: string,
    language: Language,
  ) {
    const body = {
      messaging_product: 'whatsapp',
      to,
      type: 'template',
      template: {
        name: templateName,
        language: {
          code: getTemplateLanguage(language),
        },
      },
    };

    return this.query(body);
  }


  async sendFlow(to: string, templateName: string, header?: any) {
    let body = {
      messaging_product: 'whatsapp',
      to,
      type: 'template',
      template: {
        name: templateName,
        language: {
          code: 'fr',
        },
        components: [
          {
            type: 'body',
            parameters: [],
          },
          {
            type: 'button',
            sub_type: 'flow',
            index: '0',
          },
        ],
      },
    };

    if (header) {
      body.template.components.push({ type: 'header', parameters: header });
    }

    return this.query(body);
  }


  notifyAdmins(message: string) {
    return Promise.all([
      this.sendMessage(getPhone(adminPhone), message),
      this.sendMessage(getPhone(customerSupportPhone), message),
    ]);
  }


  async setTypingIndicator(messageId: string) {
    const body = {
      messaging_product: 'whatsapp',
      status: 'read',
      message_id: messageId,
      typing_indicator: {
        type: 'text',
      },
    };
    return this.query(body);
  }


  private query<T = any>(body: T) {
    try {
      return axios.post(this.messagesURL, body, {
        headers: {
          Authorization: `Bearer ${this.token}`,
          'Content-Type': 'application/json',
        },
      });
    } catch (error) {
      return error;
    }
  }

}


export function getWhatsAppMessagingService() {
  return new WhatsAppMessagingService();
}
