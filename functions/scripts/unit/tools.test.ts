import { test } from 'node:test';
import assert from 'node:assert/strict';
import { McpServer } from '../../src/mcp';
import { Language } from '../../src/models/User';

/**
 * What the model reads about each tool: its description and each field's description and choices.
 * A field's "Known values: …" list is left out: it is data (contactFinder's directory keeps its
 * French category names, which the model must use as they are).
 */
function toolTexts(language: Language): Record<string, string> {
  const texts: Record<string, string> = {};
  for (const tool of new McpServer(language).getTools()) {
    const fields = Object.entries(tool.inputSchema?.properties || {}).map(([name, field]: [string, any]) => ({
      name,
      description: String(field.description || '').replace(/Known values:.*$/s, ''),
      choices: field.enum,
    }));
    texts[tool.name] = JSON.stringify({ description: tool.description, fields });
  }
  return texts;
}

test('every tool describes itself in English, whatever the user language', () => {
  const english = toolTexts(Language.US);
  for (const language of [Language.FRENCH, Language.RUSSIAN]) {
    assert.deepEqual(toolTexts(language), english, `tool descriptions differ for ${language}`);
  }
  for (const [name, text] of Object.entries(english)) {
    // French accents or Cyrillic letters mean a description was not translated.
    assert.doesNotMatch(text, /[À-ÿЀ-ӿ]/, `${name} has non-English text`);
  }
});
