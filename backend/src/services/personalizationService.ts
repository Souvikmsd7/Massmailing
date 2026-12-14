import { replacePlaceholders, sanitizeEmailHtml, formatEmailHtml, htmlToPlainText } from '../utils/sanitize';

export interface RecipientData {
  name?: string;
  email: string;
  company?: string;
  jobTitle?: string;
  phone?: string;
  linkedin?: string;
  [key: string]: string | undefined;
}

export interface SenderData {
  senderName?: string;
  senderEmail?: string;
  phone?: string;
  linkedin?: string;
  portfolio?: string;
}

/**
 * Build the personalized subject, html, and text fallback for a single recipient.
 */
export function personalizeEmail(
  subject: string,
  body: string,
  recipient: RecipientData,
  sender: SenderData
): { subject: string; html: string; text: string } {
  const data: Record<string, string> = {
    name: recipient.name || '',
    email: recipient.email || '',
    company: recipient.company || '',
    job_title: recipient.jobTitle || '',
    phone: recipient.phone || '',
    linkedin: recipient.linkedin || '',
    sender_name: sender.senderName || '',
    sender_email: sender.senderEmail || '',
    sender_phone: sender.phone || '',
    sender_linkedin: sender.linkedin || '',
    sender_portfolio: sender.portfolio || '',
  };

  const personalizedSubject = replacePlaceholders(subject, data);
  const rawText = replacePlaceholders(body, data);
  const formattedHtml = formatEmailHtml(rawText);
  const sanitizedHtml = sanitizeEmailHtml(formattedHtml);

  const hasStructuralHtml = /<(p|br|div|table|ul|ol|h[1-6]|blockquote)\b[^>]*>/i.test(rawText);
  const plainTextFallback = hasStructuralHtml ? htmlToPlainText(rawText) : rawText.replace(/\r\n/g, '\n');

  return {
    subject: personalizedSubject,
    html: sanitizedHtml,
    text: plainTextFallback,
  };
}
