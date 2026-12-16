import { Response, Router } from 'express';
import { AuthRequest } from '../middleware/auth';
import { callGeminiJson, GeminiError } from '../services/ai/geminiClient';
import { logger } from '../utils/logger';
import { z } from 'zod';

const router = Router();

const generateSchema = z.object({
  role: z.string().min(1).max(200),
  company: z.string().optional().default(''),
  jobDescription: z.string().optional().default(''),
  tone: z.enum(['professional', 'friendly', 'persuasive', 'confident']).optional().default('professional'),
});

const pitchResponseSchema = z.object({
  subject: z.string().min(1),
  body: z.string().min(1),
});

// POST /api/ai/generate-pitch
router.post('/generate-pitch', async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const parsed = generateSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid input', details: parsed.error.flatten() });
      return;
    }

    const { role, company, jobDescription, tone } = parsed.data;

    try {
      const prompt = `You are an expert tech recruiter outreach consultant.
Write a personalized cold email pitch for a software professional applying for a "${role}" position at "${company || 'your target company'}".
Tone: ${tone}.
${jobDescription ? `Job Description details:\n${jobDescription}\n` : ''}

Strict requirements:
1. Include dynamic variable tags: {{name}}, {{company}}, {{job_title}}, {{sender_name}}.
2. Return ONLY valid JSON in the following format:
{
  "subject": "Email subject line",
  "body": "Email body content"
}`;

      const raw = await callGeminiJson<unknown>(prompt, { timeoutMs: 10_000, maxRetries: 1 });
      const aiResult = pitchResponseSchema.safeParse(raw);
      if (aiResult.success) {
        res.json({ subject: aiResult.data.subject, body: aiResult.data.body, source: 'ai' });
        return;
      }
      logger.warn('[AI Pitch] Gemini response failed schema validation; using template fallback', {
        issues: aiResult.error.issues,
      });
    } catch (aiErr) {
      if (aiErr instanceof GeminiError) {
        logger.warn(`[AI Pitch] Gemini fallback triggered (${aiErr.code}): ${aiErr.message}`);
      } else {
        logger.warn('[AI Pitch] Gemini API fallback triggered', {
          error: aiErr instanceof Error ? aiErr.message : String(aiErr),
        });
      }
    }

    // High-converting Fallback Pitch Generator if AI key not provided or on error
    const companyStr = company ? company : '{{company}}';
    const roleStr = role ? role : '{{job_title}}';

    const fallbackSubjects: Record<string, string> = {
      professional: `Application for ${roleStr} Role – {{name}}`,
      friendly: `Hi {{name}}, excited about the ${roleStr} position at ${companyStr}!`,
      persuasive: `Senior Engineer available for ${roleStr} at ${companyStr}`,
      confident: `${roleStr} Pitch: Driving tech growth at ${companyStr}`,
    };

    const fallbackBodies: Record<string, string> = {
      professional: `Hi {{name}},

I hope you are having a productive week.

I am writing to formally express my interest in the ${roleStr} opportunity at ${companyStr}. With my background in building scalable web applications and distributed systems, I am confident I can add immediate value to your engineering team.

${jobDescription ? `Key Alignment:\n${jobDescription.slice(0, 200)}...\n\n` : ''}I have attached my resume and would welcome the opportunity to discuss how my technical skills align with your upcoming goals at ${companyStr}.

Thank you for your time and consideration.

Best regards,
{{sender_name}}`,
      friendly: `Hi {{name}},

I came across the ${roleStr} opening at ${companyStr} and wanted to reach out directly!

I've been building modern full-stack web applications and love working on high-impact products. I'd love to learn more about what your team is building at ${companyStr} and share how my experience fits into the team.

Attached is my resume for reference.

Looking forward to connecting!

Best,
{{sender_name}}`,
      persuasive: `Hi {{name}},

Are you looking for an experienced engineer to accelerate your team's deliverables for the ${roleStr} position at ${companyStr}?

I bring a track record of building reliable APIs, clean UIs, and high-availability backend services. I am eager to help ${companyStr} scale its tech roadmap.

I'd appreciate 10 minutes for a brief chat. My resume is attached for your review.

Best regards,
{{sender_name}}`,
      confident: `Hi {{name}},

I noticed your open hiring for the ${roleStr} role at ${companyStr}. 

My core expertise spans architecture, frontend optimization, and microservice deployments. I can jump right in and help your team ship feature releases faster and cleaner.

Please find my resume attached. I am ready to discuss next steps at your convenience.

Best regards,
{{sender_name}}`,
    };

    res.json({
      subject: fallbackSubjects[tone] || fallbackSubjects.professional,
      body: fallbackBodies[tone] || fallbackBodies.professional,
      source: 'smart-template',
    });
  } catch (err) {
    console.error('[AI Pitch] Error:', err);
    res.status(500).json({ error: 'Failed to generate pitch' });
  }
});

export default router;
