import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
// eslint-disable-next-line @typescript-eslint/no-var-requires
const pdfParse = require('pdf-parse');
import { visionApi } from './images.service';
import { getOpenAiInstance, LLM_Model } from './openai.service';
import { getWhatsAppMessagingService } from './whatsapp-messaging.service';
import { getPrompt, getPdfMessages, PromptType } from './prompts';
import { PdfJobPayload } from '../models/pdf-job';

const MIN_EXTRACTED_TEXT_LENGTH = 50;
const MAX_PDF_PAGES = 6;
const CHUNK_SIZE = 2500;
const CHUNK_OVERLAP = 200;


export class PdfService {
  private openAI = getOpenAiInstance();
  private wa = getWhatsAppMessagingService();

  async processPdfJob(job: PdfJobPayload): Promise<void> {
    const { userId, mediaId, filename, languageHint, userLanguage } = job;
    const phone = userId;
    const tmpPath = path.join(os.tmpdir(), `pdf-${Date.now()}-${phone.replace(/\D/g, '')}.pdf`);

    try {
      // 1. Resolve WhatsApp media download URL
      const mediaUrl = await this.wa.getMetaMediaURL(mediaId);
      if (!mediaUrl) {
        await this.wa.sendMessage(phone, getPdfMessages(userLanguage).downloadError);
        return;
      }

      // 2. Stream PDF to /tmp — never buffer the whole file in RAM via axios arraybuffer
      await this.wa.streamToFile(mediaUrl, tmpPath);

      // 3. Try direct text extraction first (fast + cheap path)
      const pdfBuffer = fs.readFileSync(tmpPath);
      const { text: extractedText, pageCount } = await this.extractText(pdfBuffer);
      let fullText = extractedText;

      if (pageCount > MAX_PDF_PAGES) {
        await this.wa.sendMessage(phone, getPdfMessages(userLanguage, { pageCount, maxPages: MAX_PDF_PAGES }).tooManyPages);
        return;
      }

      // 4. OCR fallback if text extraction returned too little content
      if (fullText.length < MIN_EXTRACTED_TEXT_LENGTH) {
        fullText = await this.ocrPdf(pdfBuffer, languageHint ?? 'he');
      }

      if (!fullText.trim()) {
        await this.wa.sendMessage(phone, getPdfMessages(userLanguage).readError);
        return;
      }

      // 5. Chunk text locally
      const chunks = this.chunkText(fullText);

      // 6. Header message
      const pageInfo = pageCount > 0 ? ` · ${pageCount} page${pageCount > 1 ? 's' : ''}` : '';
      await this.wa.sendMessage(phone, getPdfMessages(userLanguage, { filename, pageInfo, chunks: chunks.length }).header);

      // 7. Translate each chunk with the fast model.
      for (let i = 0; i < chunks.length; i++) {
        const prompt = getPrompt({
          useCase: PromptType.pdfChunk,
          language: userLanguage,
          text: chunks[i],
          chunkIndex: i + 1,
          totalChunks: chunks.length,
        })!;

        const translation = await this.openAI.askWithoutContext(prompt, LLM_Model.small);

        const partPrefix = chunks.length > 1 ? getPdfMessages(userLanguage, { part: i + 1, total: chunks.length }).part : '';
        await this.wa.sendMessage(phone, partPrefix + translation);
      }

    } finally {
      // Always clean up temp file regardless of success / failure
      fs.unlink(tmpPath, () => { });
    }
  }

  // --- private helpers ---

  private async extractText(buffer: Buffer): Promise<{ text: string; pageCount: number }> {
    try {
      const data = await pdfParse(buffer);
      return { text: data.text?.trim() ?? '', pageCount: data.numpages ?? 0 };
    } catch {
      return { text: '', pageCount: 0 };
    }
  }

  private async ocrPdf(buffer: Buffer, langHint: string): Promise<string> {
    try {
      // Vision API supports PDF content natively in documentTextDetection.
      // For multi-page PDFs it processes the first page synchronously;
      // for full multi-page async OCR, GCS + asyncBatchAnnotateFiles would be needed.
      const [result] = await visionApi.documentTextDetection({
        image: { content: buffer.toString('base64') },
        imageContext: { languageHints: [langHint] },
      });
      return result.fullTextAnnotation?.text ?? '';
    } catch {
      return '';
    }
  }

  private chunkText(text: string): string[] {
    const chunks: string[] = [];
    let start = 0;

    while (start < text.length) {
      const end = Math.min(start + CHUNK_SIZE, text.length);
      chunks.push(text.slice(start, end));
      if (end === text.length) break;
      start = end - CHUNK_OVERLAP;
    }

    return chunks;
  }

}

export function getPdfService() {
  return new PdfService();
}
