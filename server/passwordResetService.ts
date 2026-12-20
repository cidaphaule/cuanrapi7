import crypto from 'crypto';
import nodemailer from 'nodemailer';
import type { PasswordResetRecord } from '../src/types.ts';

export type EmailProviderKind = 'resend' | 'smtp' | 'none';

export const RESET_CODE_TTL_MS = 10 * 60 * 1000; // 10 minutes
export const RESET_CODE_TTL_MINUTES = 10;
export const RESET_MAX_ATTEMPTS = 5;
export const RESET_RESEND_COOLDOWN_MS = 60 * 1000; // 60 seconds
export const RESET_RESEND_COOLDOWN_SECONDS = 60;

export function getEmailProvider(): EmailProviderKind {
  if (process.env.RESEND_API_KEY?.trim()) {
    return 'resend';
  }
  const host = process.env.SMTP_HOST?.trim();
  const user = process.env.SMTP_USER?.trim();
  const pass = process.env.SMTP_PASS?.trim();
  if (host && user && pass) {
    return 'smtp';
  }
  return 'none';
}

export function isEmailServiceConfigured(): boolean {
  return getEmailProvider() !== 'none';
}

function getMailFromAddress(): string {
  const from =
    process.env.MAIL_FROM?.trim() ||
    process.env.RESEND_FROM?.trim() ||
    process.env.SMTP_FROM?.trim();
  if (from) return from;
  const smtpUser = process.env.SMTP_USER?.trim();
  if (smtpUser) return `CuanRapi <${smtpUser}>`;
  return 'CuanRapi <onboarding@resend.dev>';
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export interface SendResetOtpEmailInput {
  toEmail: string;
  ownerName: string;
  companyName: string;
  code: string;
}

export interface SendResetOtpEmailResult {
  sent: boolean;
  provider: EmailProviderKind;
}

function buildResetEmailContent(input: SendResetOtpEmailInput) {
  const safeOwner = escapeHtml(input.ownerName || 'Pengguna CuanRapi');
  const safeCompany = escapeHtml(input.companyName || 'UMKM Anda');
  const safeCode = escapeHtml(input.code);

  const subject = 'Kode Verifikasi Reset Kata Sandi CuanRapi';
  const text = [
    `Halo ${input.ownerName || 'Pengguna CuanRapi'} (${input.companyName || 'UMKM Anda'}),`,
    '',
    'Kami menerima permintaan reset kata sandi untuk akun CuanRapi Anda.',
    `Kode Verifikasi (OTP) Anda: ${input.code}`,
    '',
    `Kode berlaku selama ${RESET_CODE_TTL_MINUTES} menit dan maksimal ${RESET_MAX_ATTEMPTS} kali percobaan.`,
    'Jangan bagikan kode ini kepada siapa pun termasuk pihak yang mengaku dari CuanRapi.',
    'Jika Anda tidak meminta reset kata sandi, abaikan email ini.',
    '',
    'Salam hangat,',
    'Tim CuanRapi',
  ].join('\n');

  const html = `
  <div style="font-family:'Poppins',Arial,sans-serif;max-width:520px;margin:0 auto;padding:24px;background:#f4f7ff;border-radius:16px;">
    <div style="background:#ffffff;border:1px solid #d6e2ff;border-radius:14px;padding:28px;">
      <div style="display:inline-block;background:#120D54;color:#ffffff;font-weight:700;font-size:18px;padding:8px 16px;border-radius:10px;letter-spacing:0.3px;">
        Cuan<span style="color:#FFC700;">Rapi</span>
      </div>
      <h2 style="color:#00072d;margin:20px 0 8px;font-size:20px;">Reset Kata Sandi Akun Anda</h2>
      <p style="color:#334155;font-size:14px;line-height:1.6;margin:0 0 12px;">
        Halo <strong>${safeOwner}</strong> (${safeCompany}),
      </p>
      <p style="color:#334155;font-size:14px;line-height:1.6;margin:0 0 18px;">
        Gunakan kode OTP 6 digit berikut untuk memverifikasi dan mengganti kata sandi akun CuanRapi Anda:
      </p>
      <div style="margin:20px 0;padding:18px;background:#eaf1ff;border:2px dashed #123499;border-radius:12px;text-align:center;font-size:32px;font-weight:800;letter-spacing:8px;color:#0a2472;font-family:'Courier New',monospace;">
        ${safeCode}
      </div>
      <p style="color:#475569;font-size:12px;line-height:1.6;margin:0 0 6px;">
        &bull; Kode berlaku selama <strong>${RESET_CODE_TTL_MINUTES} menit</strong> (maks. ${RESET_MAX_ATTEMPTS} percobaan).
      </p>
      <p style="color:#475569;font-size:12px;line-height:1.6;margin:0 0 16px;">
        &bull; Jangan bagikan kode ini kepada siapa pun. Jika Anda tidak merasa meminta reset kata sandi, abaikan email ini.
      </p>
      <hr style="border:none;border-top:1px solid #e2e8f0;margin:18px 0;" />
      <p style="color:#64748b;font-size:11px;margin:0;">
        Email ini dikirim secara otomatis oleh sistem keamanan CuanRapi.
      </p>
    </div>
  </div>`;

  return { subject, text, html };
}

export async function sendPasswordResetOtpEmail(
  input: SendResetOtpEmailInput
): Promise<SendResetOtpEmailResult> {
  const provider = getEmailProvider();
  if (provider === 'none') {
    return { sent: false, provider: 'none' };
  }

  const from = getMailFromAddress();
  const { subject, text, html } = buildResetEmailContent(input);

  if (provider === 'resend') {
    const apiKey = process.env.RESEND_API_KEY!.trim();
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from,
        to: [input.toEmail],
        subject,
        text,
        html,
      }),
    });

    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      throw new Error(`Resend API error (${res.status}): ${detail.slice(0, 240)}`);
    }
    return { sent: true, provider: 'resend' };
  }

  // SMTP fallback via nodemailer
  const host = process.env.SMTP_HOST!.trim();
  const port = Number(process.env.SMTP_PORT || 587);
  const secure =
    process.env.SMTP_SECURE?.trim().toLowerCase() === 'true' || port === 465;
  const user = process.env.SMTP_USER!.trim();
  const pass = process.env.SMTP_PASS!.trim();

  const transporter = nodemailer.createTransport({
    host,
    port,
    secure,
    auth: { user, pass },
    connectionTimeout: 10000,
    greetingTimeout: 10000,
    socketTimeout: 15000,
  });

  await transporter.sendMail({
    from,
    to: input.toEmail,
    subject,
    text,
    html,
  });

  return { sent: true, provider: 'smtp' };
}

export function hashOtp(code: string, salt: string): string {
  return crypto.scryptSync(code, salt, 32).toString('hex');
}

export function verifyOtpHash(code: string, salt: string, expectedHex: string): boolean {
  const candidateBuf = Buffer.from(hashOtp(code, salt), 'hex');
  const expectedBuf = Buffer.from(expectedHex, 'hex');
  return (
    candidateBuf.length === expectedBuf.length &&
    crypto.timingSafeEqual(candidateBuf, expectedBuf)
  );
}

interface SignedResetTokenPayload {
  nid: string;
  email: string;
  uid: string;
  pwv: string;
  salt: string;
  h: string;
  iat: number;
  exp: number;
  dummy?: boolean;
}

function deriveResetEncryptionKey(secret: string): Buffer {
  return crypto
    .createHash('sha256')
    .update(`cuanrapi-reset-token-v1:${secret}`)
    .digest();
}

export function signResetToken(
  secret: string,
  payload: SignedResetTokenPayload
): string {
  const key = deriveResetEncryptionKey(secret);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const plaintext = Buffer.from(JSON.stringify(payload), 'utf-8');
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return `rst.${iv.toString('base64url')}.${authTag.toString('base64url')}.${encrypted.toString('base64url')}`;
}

export function verifySignedResetToken(
  secret: string,
  token: string
): SignedResetTokenPayload | null {
  if (!token || !token.startsWith('rst.')) return null;
  const parts = token.split('.');
  if (parts.length !== 4) return null;
  const [, ivB64, tagB64, dataB64] = parts;
  try {
    const key = deriveResetEncryptionKey(secret);
    const iv = Buffer.from(ivB64, 'base64url');
    const authTag = Buffer.from(tagB64, 'base64url');
    const encrypted = Buffer.from(dataB64, 'base64url');
    if (iv.length !== 12 || authTag.length !== 16 || encrypted.length === 0) {
      return null;
    }
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(authTag);
    const decrypted = Buffer.concat([decipher.update(encrypted), decipher.final()]);
    const parsed = JSON.parse(decrypted.toString('utf-8')) as SignedResetTokenPayload;
    if (!parsed.nid || !parsed.email || !parsed.exp || !parsed.salt || !parsed.h) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function createResetChallengePair(
  secret: string,
  email: string,
  userId: string,
  pwVersion: string
): { code: string; record: PasswordResetRecord; resetToken: string } {
  const code = String(crypto.randomInt(100000, 1000000));
  const salt = crypto.randomBytes(16).toString('hex');
  const codeHash = hashOtp(code, salt);
  const now = Date.now();
  const expiresAt = now + RESET_CODE_TTL_MS;
  const nonce = crypto.randomUUID();

  const record: PasswordResetRecord = {
    id: nonce,
    nonce,
    email: email.trim().toLowerCase(),
    userId,
    codeHash,
    salt,
    pwVersion,
    expiresAt,
    createdAt: now,
    attemptsLeft: RESET_MAX_ATTEMPTS,
    used: false,
  };

  const resetToken = signResetToken(secret, {
    nid: nonce,
    email: record.email,
    uid: userId,
    pwv: pwVersion,
    salt,
    h: codeHash,
    iat: now,
    exp: expiresAt,
  });

  return { code, record, resetToken };
}

/**
 * Generates an opaque, non-functional signed reset token for unregistered emails
 * so API response structure & timing stay uniform without leaking account existence.
 */
export function createDummyResetToken(secret: string, email: string): string {
  const now = Date.now();
  const salt = crypto.randomBytes(16).toString('hex');
  const fakeCode = crypto.randomBytes(16).toString('hex');
  return signResetToken(secret, {
    nid: crypto.randomUUID(),
    email: email.trim().toLowerCase(),
    uid: 'none',
    pwv: 'none',
    salt,
    h: hashOtp(fakeCode, salt),
    iat: now,
    exp: now + RESET_CODE_TTL_MS,
    dummy: true,
  });
}
