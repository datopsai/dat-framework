// ============================================================================
// DAT Org Webhook Service - Email Service
// Handles sending verification emails and other transactional emails
// ============================================================================

import * as nodemailer from 'nodemailer';
import { logger } from '../index.js';

// ============================================================================
// Configuration
// ============================================================================

const SMTP_HOST = process.env.SMTP_HOST || 'smtp.gmail.com';
const SMTP_PORT = parseInt(process.env.SMTP_PORT || '587', 10);
export const SMTP_USER = process.env.SMTP_USER || '';
export const SMTP_PASS = process.env.SMTP_PASS || '';
export const SMTP_FROM = process.env.SMTP_FROM || 'DAT Platform <noreply@datops.ai>';
const APP_URL = process.env.APP_URL || 'https://datops.ai';

// ============================================================================
// Transporter Setup
// ============================================================================

let transporter: nodemailer.Transporter;

export function getTransporter(): nodemailer.Transporter {
  if (!transporter) {
    if (SMTP_USER && SMTP_PASS) {
      // Production: Use real SMTP
      transporter = nodemailer.createTransport({
        host: SMTP_HOST,
        port: SMTP_PORT,
        secure: SMTP_PORT === 465,
        auth: {
          user: SMTP_USER,
          pass: SMTP_PASS,
        },
      });
      logger.info('Email service initialized with SMTP transport');
    } else {
      // Development: Use console logging (no actual emails sent)
      transporter = nodemailer.createTransport({
        streamTransport: true,
        newline: 'unix',
      });
      logger.warn('Email service running in development mode - emails will be logged to console');
    }
  }
  return transporter;
}

// ============================================================================
// Email Templates
// ============================================================================

function getVerificationEmailHTML(firstName: string, verificationCode: string, verificationLink: string): string {
  return `
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Verify your email - DAT Platform</title>
</head>
<body style="margin: 0; padding: 0; background-color: #0a0a0f; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif;">
  <table cellpadding="0" cellspacing="0" width="100%" style="background-color: #0a0a0f; padding: 40px 20px;">
    <tr>
      <td align="center">
        <table cellpadding="0" cellspacing="0" width="600" style="max-width: 600px;">
          <!-- Logo -->
          <tr>
            <td align="center" style="padding-bottom: 32px;">
              <table cellpadding="0" cellspacing="0">
                <tr>
                  <td style="font-size: 24px; font-weight: 700; color: #ffffff; letter-spacing: -0.5px;">
                    🛡️ DAT Platform
                  </td>
                </tr>
              </table>
            </td>
          </tr>

          <!-- Main Card -->
          <tr>
            <td style="background-color: #12121a; border: 1px solid rgba(99, 102, 241, 0.2); border-radius: 16px; padding: 48px 40px;">
              <table cellpadding="0" cellspacing="0" width="100%">
                <tr>
                  <td style="font-size: 24px; font-weight: 600; color: #ffffff; padding-bottom: 16px;">
                    Verify your email address
                  </td>
                </tr>
                <tr>
                  <td style="font-size: 16px; color: #94a3b8; line-height: 1.6; padding-bottom: 32px;">
                    Hi ${firstName},<br><br>
                    Thanks for signing up for DAT Platform! Please verify your email address to activate your account and start registering AI agents.
                  </td>
                </tr>

                <!-- Verification Code -->
                <tr>
                  <td align="center" style="padding-bottom: 24px;">
                    <table cellpadding="0" cellspacing="0">
                      <tr>
                        <td style="background: linear-gradient(135deg, rgba(99, 102, 241, 0.15), rgba(139, 92, 246, 0.15)); border: 1px solid rgba(99, 102, 241, 0.3); border-radius: 12px; padding: 20px 40px;">
                          <span style="font-family: 'Courier New', monospace; font-size: 36px; font-weight: 700; color: #818cf8; letter-spacing: 8px;">
                            ${verificationCode}
                          </span>
                        </td>
                      </tr>
                    </table>
                  </td>
                </tr>

                <tr>
                  <td align="center" style="font-size: 14px; color: #64748b; padding-bottom: 32px;">
                    Enter this code on the verification page, or click the button below.
                  </td>
                </tr>

                <!-- CTA Button -->
                <tr>
                  <td align="center" style="padding-bottom: 32px;">
                    <a href="${verificationLink}" style="display: inline-block; background: linear-gradient(135deg, #6366f1, #8b5cf6); color: #ffffff; font-size: 16px; font-weight: 600; text-decoration: none; padding: 14px 40px; border-radius: 10px;">
                      Verify Email Address
                    </a>
                  </td>
                </tr>

                <tr>
                  <td style="border-top: 1px solid rgba(148, 163, 184, 0.1); padding-top: 24px;">
                    <table cellpadding="0" cellspacing="0" width="100%">
                      <tr>
                        <td style="font-size: 13px; color: #64748b; line-height: 1.6;">
                          ⏰ This verification code expires in <strong style="color: #94a3b8;">24 hours</strong>.<br>
                          🔒 If you didn't create an account, you can safely ignore this email.<br>
                          ❓ Need help? Contact us at <a href="mailto:support@datops.ai" style="color: #818cf8; text-decoration: none;">support@datops.ai</a>
                        </td>
                      </tr>
                    </table>
                  </td>
                </tr>
              </table>
            </td>
          </tr>

          <!-- Footer -->
          <tr>
            <td align="center" style="padding-top: 32px;">
              <table cellpadding="0" cellspacing="0">
                <tr>
                  <td align="center" style="font-size: 13px; color: #475569; line-height: 1.6;">
                    &copy; 2026 DatOps, Inc. All rights reserved.<br>
                    DAT Platform — The Identity & Trust Layer for AI Agents
                  </td>
                </tr>
              </table>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

function getVerificationEmailText(firstName: string, verificationCode: string, verificationLink: string): string {
  return `
DAT Platform - Verify Your Email Address

Hi ${firstName},

Thanks for signing up for DAT Platform! Please verify your email address to activate your account.

Your verification code: ${verificationCode}

Or click this link to verify: ${verificationLink}

This code expires in 24 hours.

If you didn't create an account, you can safely ignore this email.

Need help? Contact us at support@datops.ai

---
© 2026 DatOps, Inc. All rights reserved.
DAT Platform — The Identity & Trust Layer for AI Agents
`;
}

// ============================================================================
// Send Verification Email
// ============================================================================

export async function sendVerificationEmail(
  to: string,
  firstName: string,
  verificationToken: string
): Promise<boolean> {
  try {
    // Generate 6-digit code from token (first 6 hex chars converted to numeric)
    const verificationCode = generateVerificationCode(verificationToken);
    const verificationLink = `${APP_URL}/pages/verify-email.html?token=${verificationToken}`;

    const mailOptions: nodemailer.SendMailOptions = {
      from: SMTP_FROM,
      to,
      subject: `${verificationCode} is your DAT Platform verification code`,
      text: getVerificationEmailText(firstName, verificationCode, verificationLink),
      html: getVerificationEmailHTML(firstName, verificationCode, verificationLink),
    };

    const transport = getTransporter();

    if (SMTP_USER && SMTP_PASS) {
      // Production: Actually send email
      const info = await transport.sendMail(mailOptions);
      logger.info('Verification email sent', { to, messageId: info.messageId });
    } else {
      // Development: Log the verification details
      logger.info('=== VERIFICATION EMAIL (Development Mode) ===');
      logger.info(`To: ${to}`);
      logger.info(`Verification Code: ${verificationCode}`);
      logger.info(`Verification Link: ${verificationLink}`);
      logger.info(`Token: ${verificationToken}`);
      logger.info('==============================================');

      // Also log to console for easy access during development
      console.log('\n' + '='.repeat(60));
      console.log('📧 VERIFICATION EMAIL (Development Mode)');
      console.log('='.repeat(60));
      console.log(`To: ${to}`);
      console.log(`Verification Code: ${verificationCode}`);
      console.log(`Verification Link: ${verificationLink}`);
      console.log('='.repeat(60) + '\n');
    }

    return true;
  } catch (error) {
    logger.error('Failed to send verification email', {
      to,
      error: error instanceof Error ? error.message : 'Unknown error',
    });
    return false;
  }
}

// ============================================================================
// Helper: Generate 6-Digit Verification Code
// ============================================================================

export function generateVerificationCode(token: string): string {
  // Convert first 6 hex chars of token to a 6-digit number
  const num = parseInt(token.substring(0, 6), 16);
  // Ensure it's 6 digits (100000-999999)
  const code = (num % 900000) + 100000;
  return code.toString();
}

// ============================================================================
// Send Welcome Email (after verification)
// ============================================================================

export async function sendWelcomeEmail(
  to: string,
  firstName: string,
  organizationName: string
): Promise<boolean> {
  try {
    const mailOptions: nodemailer.SendMailOptions = {
      from: SMTP_FROM,
      to,
      subject: `Welcome to DAT Platform, ${firstName}!`,
      text: `Hi ${firstName},\n\nYour email has been verified and your account for ${organizationName} is now active!\n\nGet started by:\n1. Visiting your dashboard: ${APP_URL}/pages/dashboard.html\n2. Registering your first AI agent\n3. Setting up trust verification\n\nBest regards,\nThe DAT Platform Team\n\n© 2026 DatOps, Inc.`,
      html: `
<!DOCTYPE html>
<html>
<head><meta charset="utf-8"></head>
<body style="margin: 0; padding: 0; background-color: #0a0a0f; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;">
  <table cellpadding="0" cellspacing="0" width="100%" style="background-color: #0a0a0f; padding: 40px 20px;">
    <tr>
      <td align="center">
        <table cellpadding="0" cellspacing="0" width="600" style="max-width: 600px;">
          <tr>
            <td align="center" style="padding-bottom: 32px; font-size: 24px; font-weight: 700; color: #ffffff;">
              🛡️ DAT Platform
            </td>
          </tr>
          <tr>
            <td style="background-color: #12121a; border: 1px solid rgba(99, 102, 241, 0.2); border-radius: 16px; padding: 48px 40px;">
              <table cellpadding="0" cellspacing="0" width="100%">
                <tr>
                  <td style="font-size: 24px; font-weight: 600; color: #ffffff; padding-bottom: 16px;">
                    🎉 Welcome to DAT Platform!
                  </td>
                </tr>
                <tr>
                  <td style="font-size: 16px; color: #94a3b8; line-height: 1.6; padding-bottom: 24px;">
                    Hi ${firstName},<br><br>
                    Your email has been verified and your account for <strong style="color: #ffffff;">${organizationName}</strong> is now active!
                  </td>
                </tr>
                <tr>
                  <td align="center" style="padding-bottom: 24px;">
                    <a href="${APP_URL}/pages/dashboard.html" style="display: inline-block; background: linear-gradient(135deg, #6366f1, #8b5cf6); color: #ffffff; font-size: 16px; font-weight: 600; text-decoration: none; padding: 14px 40px; border-radius: 10px;">
                      Go to Dashboard
                    </a>
                  </td>
                </tr>
              </table>
            </td>
          </tr>
          <tr>
            <td align="center" style="padding-top: 32px; font-size: 13px; color: #475569;">
              &copy; 2026 DatOps, Inc. All rights reserved.
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`,
    };

    const transport = getTransporter();

    if (SMTP_USER && SMTP_PASS) {
      await transport.sendMail(mailOptions);
      logger.info('Welcome email sent', { to });
    } else {
      logger.info('Welcome email (dev mode)', { to });
    }

    return true;
  } catch (error) {
    logger.error('Failed to send welcome email', { to, error });
    return false;
  }
}
