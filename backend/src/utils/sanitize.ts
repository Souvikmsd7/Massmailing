/**
 * Sanitize HTML to prevent stored XSS in email bodies.
 */
export function sanitizeEmailHtml(html: string): string {
  return html
    .replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, '')
    .replace(/on\w+\s*=\s*["'][^"']*["']/gi, '')
    .replace(/javascript:/gi, '')
    .replace(/data:/gi, '');
}

/**
 * Formats plain text or HTML email body into standard HTML paragraphs and line breaks.
 * Ensures HTML emails display properly with correct paragraph spacing in all email clients (Gmail, Outlook, etc.)
 */
export function formatEmailHtml(content: string): string {
  if (!content) return '';

  const hasStructuralHtml = /<(p|br|div|table|ul|ol|h[1-6]|blockquote)\b[^>]*>/i.test(content);

  let formattedHtml: string;

  if (hasStructuralHtml) {
    formattedHtml = content;
  } else {
    const normalized = content.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    const paragraphs = normalized.split(/\n{2,}/);

    formattedHtml = paragraphs
      .map((p) => {
        const trimmed = p.trim();
        if (!trimmed) return '';
        const withBreaks = trimmed.replace(/\n/g, '<br />');
        return `<p style="margin: 0 0 16px 0; line-height: 1.6;">${withBreaks}</p>`;
      })
      .filter(Boolean)
      .join('\n');
  }

  return `<div style="font-family: Arial, Helvetica, sans-serif; font-size: 15px; line-height: 1.6; color: #111827;">\n${formattedHtml}\n</div>`;
}

/**
 * Convert HTML body into clean plain text for email fallback (text option in nodemailer)
 */
export function htmlToPlainText(html: string): string {
  if (!html) return '';
  return html
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n\n')
    .replace(/<\/div>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Smart contextual defaults for common email variables when missing in CSV/contact
 */
const DEFAULT_SMART_FALLBACKS: Record<string, string> = {
  name: '',
  company: 'your company',
  job_title: 'the open',
  sender_name: 'Applicant',
};

/**
 * Replace {{variable}} or {{variable|fallback}} placeholders with values from data map.
 * Performs intelligent grammar and punctuation cleanup to avoid awkward spaces or missing text.
 */
export function replacePlaceholders(
  template: string,
  data: Record<string, string | undefined>,
  customFallback = ''
): string {
  if (!template) return '';

  // 1. Replace {{key}} or {{key|default_value}}
  let result = template.replace(/\{\{([^}]+)\}\}/g, (_, expression) => {
    const parts = expression.split('|');
    const key = parts[0].trim();
    const inlineFallback = parts.slice(1).join('|').trim();

    const val = data[key]?.trim();
    if (val) return val;

    if (inlineFallback) return inlineFallback;
    if (customFallback) return customFallback;

    return DEFAULT_SMART_FALLBACKS[key] || '';
  });

  // 2. Smart Punctuation & Grammar Cleanup
  result = result
    // Fix "Hi ," or "Dear ," -> "Hi," or "Dear Hiring Manager,"
    .replace(/\b(Hi|Dear|Hello)\s+,/gi, '$1,')
    .replace(/\b(Hi|Dear|Hello)\s+([.!?:])/gi, '$1$2')
    // Fix "position at ." or "role at ." -> "position."
    .replace(/\b(position|role|opportunity|opening)\s+at\s+([.,!?])/gi, '$1$2')
    .replace(/\b\s+at\s+([.,!?])/gi, '$1')
    // Fix double spaces
    .replace(/[ \t]{2,}/g, ' ')
    // Fix spaces before punctuation (e.g. "at ." -> ".")
    .replace(/\s+([,.!?])/g, '$1')
    .trim();

  return result;
}

/**
 * Normalize email: trim and lowercase.
 */
export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

/**
 * Validate email format.
 */
export function isValidEmail(email: string): boolean {
  const re = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  return re.test(email);
}
