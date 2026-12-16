import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import rateLimit from 'express-rate-limit';
import { authMiddleware } from './middleware/auth';
import { errorHandler } from './middleware/errorHandler';
import { logger } from './utils/logger';
import { validateJwtConfig } from './utils/jwt';
import { validateSmtpEncryptionKey } from './utils/crypto';

// Routes
import authRoutes from './routes/auth';
import campaignRoutes from './routes/campaigns';
import contactRoutes from './routes/contacts';
import emailRoutes from './routes/email';
import dashboardRoutes from './routes/dashboard';
import settingsRoutes from './routes/settings';
import hrContactsRoutes from './routes/hr-contacts';
import trackRoutes from './routes/track';
import templateRoutes from './routes/templates';
import aiRoutes from './routes/ai';
import smtpRoutes from './routes/smtp';
import analyticsRoutes from './routes/analytics';
import healthRoutes from './routes/health';

// Career Intelligence routes
import careerCandidateRoutes from './routes/career/candidate';
import careerResumeRoutes from './routes/career/resume';
import careerSkillsRoutes from './routes/career/skills';
import careerJobsRoutes from './routes/career/jobs';
import careerMatchesRoutes from './routes/career/matches';

// Workers
import { startWorker } from './workers/emailWorker';
import { startJobDiscoveryWorker } from './workers/jobDiscoveryWorker';
import { startJobMatchingWorker } from './workers/jobMatchingWorker';
import { startCampaignSchedulerWorker } from './workers/campaignSchedulerWorker';

// Fail fast in production if critical cryptographic secrets are missing or weak
if (process.env.NODE_ENV === 'production') {
  validateJwtConfig();
  validateSmtpEncryptionKey();
}

const app = express();
const PORT = process.env.PORT || 4000;

// Trust only the configured reverse-proxy hop/subnet (defaults to loopback, never arbitrary proxies)
const trustProxyConfig = process.env.TRUST_PROXY?.trim();
if (trustProxyConfig) {
  if (/^\d+$/.test(trustProxyConfig)) {
    app.set('trust proxy', parseInt(trustProxyConfig, 10));
  } else if (trustProxyConfig.toLowerCase() === 'false') {
    app.set('trust proxy', false);
  } else if (trustProxyConfig.toLowerCase() === 'true') {
    throw new Error('TRUST_PROXY=true is unsafe (trusts arbitrary proxies). Use "loopback", a CIDR, or hop count like "1".');
  } else {
    app.set('trust proxy', trustProxyConfig);
  }
} else {
  app.set('trust proxy', 'loopback');
}

// Security middleware
app.use(helmet({ crossOriginEmbedderPolicy: false }));

// CORS
app.use(
  cors({
    origin: process.env.FRONTEND_URL || 'http://localhost:3000',
    credentials: true,
  })
);

// Rate limiting
const limiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 200,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many requests, please try again later.' },
});

app.use(limiter);
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true }));
app.use(cookieParser());

// Public routes & Health checks
app.use('/api/health', healthRoutes);
app.use('/api/auth', authRoutes);
app.use('/api/track', trackRoutes);

// Protected routes (campaigns applies authMiddleware/sseAuthMiddleware per route for SSE ?token= restriction)
app.use('/api/campaigns', campaignRoutes);
app.use('/api/contacts', authMiddleware, contactRoutes);
app.use('/api/email', authMiddleware, emailRoutes);
app.use('/api/dashboard', authMiddleware, dashboardRoutes);
app.use('/api/settings', authMiddleware, settingsRoutes);
app.use('/api/hr-contacts', authMiddleware, hrContactsRoutes);
app.use('/api/templates', authMiddleware, templateRoutes);
app.use('/api/ai', authMiddleware, aiRoutes);
app.use('/api/smtp-accounts', authMiddleware, smtpRoutes);
app.use('/api/analytics', authMiddleware, analyticsRoutes);

// Career Intelligence
app.use('/api/career', authMiddleware, careerCandidateRoutes);
app.use('/api/career/resumes', authMiddleware, careerResumeRoutes);
app.use('/api/career/skills', authMiddleware, careerSkillsRoutes);
app.use('/api/career/jobs', authMiddleware, careerJobsRoutes);
app.use('/api/career/matches', authMiddleware, careerMatchesRoutes);

// 404 handler
app.use((_req, res) => {
  res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Route not found' } });
});

// Centralized error handler
app.use(errorHandler);

// Start server
if (process.env.NODE_ENV !== 'test') {
  validateJwtConfig();
  app.listen(PORT, () => {
    logger.info(`Server running on http://localhost:${PORT}`);
    startWorker();
    startJobDiscoveryWorker();
    startJobMatchingWorker();
    startCampaignSchedulerWorker();
  });
}

export default app;
