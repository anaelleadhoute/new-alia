/**
 * Tidies an answer for WhatsApp. Web search adds a citation like "([site.gov.il](https://…?utm_source=openai))"
 * after every sentence it used, often the same link several times. Keep each link once, without the tracking tag.
 */
export function cleanAnswer(text: string): string {
  const seen = new Set<string>();
  return (
    text
      // Source codes the model sometimes writes instead of a link ("citeturn0search0"): they mean nothing to the user.
      .replace(/[\uE000-\uF8FF]*\bcite[\uE000-\uF8FF]*(?:turn\d+[a-z]+\d+[\uE000-\uF8FF]*)+/g, '')
      // Tracking tag added by OpenAI web search.
      .replace(/([?&])utm_source=openai(&?)/g, (_m, sep: string, next: string) => (next ? sep : ''))
      // Repeated citations of the same URL: keep the first one only.
      .replace(/ ?\(\[([^\]]+)\]\(([^)\s]+)\)\)/g, (m, _label: string, url: string) => {
        if (seen.has(url)) return '';
        seen.add(url);
        return m;
      })
      .replace(/[ \t]+\n/g, '\n')
      .trim()
  );
}
