import express from 'express';
import { createServer } from 'http';
import { WebSocketServer, WebSocket } from 'ws';
import path from 'path';
import fs from 'fs';
import crypto from 'crypto';
import dotenv from 'dotenv';
import { Type } from '@google/genai';
import ExcelJS from 'exceljs';
import {
  classifyGeminiError,
  createServerGeminiClient,
  isGeminiConfigured,
  streamGeminiTutorReply,
  tanyaGemini,
} from './server/geminiService.ts';
import {
  RESET_RESEND_COOLDOWN_MS,
  RESET_RESEND_COOLDOWN_SECONDS,
  createDummyResetToken,
  createResetChallengePair,
  getEmailProvider,
  isEmailServiceConfigured,
  sendPasswordResetOtpEmail,
  verifyOtpHash,
  verifySignedResetToken,
} from './server/passwordResetService.ts';
import type {
  Appointment,
  AuthActivityRecord,
  AuthActivityType,
  BookkeepingAdjustments,
  BusinessTypeStat,
  ConsultMessage,
  FounderOverviewResponse,
  LiveRoomMonitor,
  PasswordResetRecord,
  PaymentLogRecord,
  PlanBreakdownItem,
  RegisteredBusinessSummary,
  SafetyReport,
  SubscriptionPlanId,
  Transaction,
  TransactionCategory,
  UserProfile,
} from './src/types.ts';

dotenv.config();

const PORT = Number(process.env.PORT) || 3000;
const IS_VERCEL = Boolean(process.env.VERCEL);
const DATA_DIR = IS_VERCEL
  ? path.join('/tmp', 'cuanrapi-data')
  : path.resolve(process.cwd(), 'data');
const DB_PATH = path.join(DATA_DIR, 'cuanrapi-db.json');
const EXCEL_PATH = path.join(DATA_DIR, 'cuanrapi-biodata-akun.xlsx');

interface StoredUser extends UserProfile {
  passwordHash: string;
  passwordSalt: string;
  securityCode: string;
}

interface SessionRecord {
  token: string;
  userId: string;
  createdAt: string;
}

interface FounderSessionRecord {
  token: string;
  founderName: string;
  roleTitle: string;
  createdAt: string;
}

const FOUNDER_ROSTER: { name: string; roleTitle: string }[] = [
  { name: 'M. Jafar Armansyah', roleTitle: 'Chief Executive Officer & Lead Business Strategist' },
  { name: 'Davina Alegra Saragih', roleTitle: 'Chief Operating Officer & Client Experience' },
  { name: 'Nadya Shavira Maulida', roleTitle: 'Chief Financial Officer & Accounting Architect' },
  { name: 'Annisa Zami', roleTitle: 'Chief Technology Officer & Product Lead' },
];

function verifyFounderPasscode(candidate: string): boolean {
  const cleanCandidate = String(candidate || '').trim();
  if (!cleanCandidate) return false;

  const allowedSecrets = new Set<string>(['CuanRapi7']);
  const envSecret = process.env.FOUNDER_ACCESS_PASSWORD?.trim();
  if (envSecret) {
    allowedSecrets.add(envSecret);
  }

  const candidateHash = crypto.createHash('sha256').update(cleanCandidate).digest();
  for (const expected of allowedSecrets) {
    const expectedHash = crypto.createHash('sha256').update(expected).digest();
    if (crypto.timingSafeEqual(candidateHash, expectedHash)) {
      return true;
    }
  }
  return false;
}

const FOUNDER_TOKEN_SECRET =
  process.env.FOUNDER_TOKEN_SECRET ||
  process.env.FOUNDER_ACCESS_PASSWORD ||
  'CuanRapi7-Founder-Session-Key';

function signFounderToken(founderName: string, roleTitle: string): string {
  const payload = Buffer.from(
    JSON.stringify({
      founderName,
      roleTitle,
      iat: Date.now(),
      nonce: crypto.randomBytes(12).toString('hex'),
    }),
    'utf-8'
  ).toString('base64url');
  const sig = crypto
    .createHmac('sha256', FOUNDER_TOKEN_SECRET)
    .update(payload)
    .digest('base64url');
  return `fndr.${payload}.${sig}`;
}

function verifySignedFounderToken(token: string): FounderSessionRecord | null {
  if (!token.startsWith('fndr.') || isTokenRevoked(token)) return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [, payload, sig] = parts;
  const expectedSig = crypto
    .createHmac('sha256', FOUNDER_TOKEN_SECRET)
    .update(payload)
    .digest('base64url');
  const sigBuf = Buffer.from(sig);
  const expectedBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
    return null;
  }
  try {
    const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf-8')) as {
      founderName?: string;
      roleTitle?: string;
      iat?: number;
    };
    const matched = FOUNDER_ROSTER.find((f) => f.name === parsed.founderName);
    if (!matched) return null;
    return {
      token,
      founderName: matched.name,
      roleTitle: parsed.roleTitle || matched.roleTitle,
      createdAt: new Date(parsed.iat || Date.now()).toISOString(),
    };
  } catch {
    return null;
  }
}

interface DatabaseSchema {
  users: StoredUser[];
  sessions: SessionRecord[];
  founderSessions: FounderSessionRecord[];
  transactions: Transaction[];
  adjustments: Record<string, BookkeepingAdjustments>;
  appointments: Appointment[];
  messages: ConsultMessage[];
  safetyReports: SafetyReport[];
  authActivities: AuthActivityRecord[];
  passwordResets: PasswordResetRecord[];
  paymentLogs: PaymentLogRecord[];
  revokedTokenHashes?: string[];
}

function ensureDataDir() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
}

function loadDb(): DatabaseSchema {
  ensureDataDir();
  if (!fs.existsSync(DB_PATH)) {
    const initial: DatabaseSchema = {
      users: [],
      sessions: [],
      founderSessions: [],
      transactions: [],
      adjustments: {},
      appointments: [],
      messages: [],
      safetyReports: [],
      authActivities: [],
      passwordResets: [],
      paymentLogs: [],
      revokedTokenHashes: [],
    };
    fs.writeFileSync(DB_PATH, JSON.stringify(initial, null, 2), 'utf-8');
    return initial;
  }
  try {
    const raw = fs.readFileSync(DB_PATH, 'utf-8');
    const parsed = JSON.parse(raw) as Partial<DatabaseSchema>;
    const loaded: DatabaseSchema = {
      users: parsed.users ?? [],
      sessions: parsed.sessions ?? [],
      founderSessions: parsed.founderSessions ?? [],
      transactions: parsed.transactions ?? [],
      adjustments: parsed.adjustments ?? {},
      appointments: parsed.appointments ?? [],
      messages: parsed.messages ?? [],
      safetyReports: parsed.safetyReports ?? [],
      authActivities: parsed.authActivities ?? [],
      passwordResets: parsed.passwordResets ?? [],
      paymentLogs: parsed.paymentLogs ?? [],
      revokedTokenHashes: Array.isArray(parsed.revokedTokenHashes)
        ? parsed.revokedTokenHashes.slice(-500)
        : [],
    };

    // Backfill registration history for existing accounts that predate authActivities
    let backfilled = false;
    for (const u of loaded.users) {
      const hasReg = loaded.authActivities.some(
        (act) => act.userId === u.id && act.activityType === 'register'
      );
      if (!hasReg) {
        loaded.authActivities.push({
          id: crypto.randomUUID(),
          userId: u.id,
          activityType: 'register',
          ownerName: u.ownerName,
          companyName: u.companyName,
          email: u.email,
          personalPhone: u.personalPhone,
          address: u.address,
          businessType: u.businessType,
          plan: u.plan,
          identifierUsed: u.companyName,
          status: 'success',
          notes: 'Pendaftaran akun UMKM (data tersinkronisasi)',
          timestamp: u.createdAt,
        });
        backfilled = true;
      }
    }
    if (backfilled) {
      const tmpPath = `${DB_PATH}.tmp`;
      fs.writeFileSync(tmpPath, JSON.stringify(loaded, null, 2), 'utf-8');
      fs.renameSync(tmpPath, DB_PATH);
    }
    return loaded;
  } catch {
    return {
      users: [],
      sessions: [],
      founderSessions: [],
      transactions: [],
      adjustments: {},
      appointments: [],
      messages: [],
      safetyReports: [],
      authActivities: [],
      passwordResets: [],
      paymentLogs: [],
      revokedTokenHashes: [],
    };
  }
}

let db: DatabaseSchema = loadDb();
let lastExcelSyncAt: string | undefined;
let excelWriteChain: Promise<void> = Promise.resolve();

function writeFileAtomically(targetPath: string, data: string | Buffer) {
  const tmpPath = `${targetPath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, data);
  fs.renameSync(tmpPath, targetPath);
}

function saveDb() {
  try {
    ensureDataDir();
    writeFileAtomically(DB_PATH, JSON.stringify(db, null, 2));
  } catch (err) {
    console.warn('Warning: unable to persist database file to disk:', err);
  }
}

const PLAN_LABELS_ID: Record<SubscriptionPlanId, string> = {
  trial: 'Trial (90 Hari)',
  murah: 'Paket Murah',
  sedang: 'Paket Sedang',
  lengkap: 'Paket Lengkap',
};

const PACKAGE_PRICES_IDR: Record<Exclude<SubscriptionPlanId, 'trial'>, number> = {
  murah: 100000,
  sedang: 250000,
  lengkap: 500000,
};

const ACTIVITY_LABELS_ID: Record<AuthActivityType, string> = {
  register: 'Daftar Akun',
  login: 'Login Berhasil',
  login_failed: 'Login Gagal',
  logout: 'Keluar / Logout',
  password_reset: 'Reset Password',
  plan_activated: 'Aktivasi Paket',
};

function formatDateTimeWib(isoString?: string): string {
  if (!isoString) return '-';
  const d = new Date(isoString);
  if (Number.isNaN(d.getTime())) return isoString;
  return d.toLocaleString('id-ID', {
    timeZone: 'Asia/Jakarta',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

async function buildAccountsExcelBuffer(): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'CuanRapi';
  wb.created = new Date();

  const accountsSheet = wb.addWorksheet('Biodata & Akun', {
    views: [{ state: 'frozen', ySplit: 1 }],
  });
  accountsSheet.columns = [
    { header: 'No', key: 'no', width: 6 },
    { header: 'ID Akun', key: 'id', width: 38 },
    { header: 'Nama Pemilik', key: 'ownerName', width: 24 },
    { header: 'Nama Perusahaan / Usaha', key: 'companyName', width: 26 },
    { header: 'Email', key: 'email', width: 28 },
    { header: 'No. HP Pribadi', key: 'personalPhone', width: 16 },
    { header: 'Telp. Kantor', key: 'officePhone', width: 16 },
    { header: 'Alamat Usaha', key: 'address', width: 30 },
    { header: 'Kategori Usaha', key: 'businessType', width: 22 },
    { header: 'Paket Aktif', key: 'plan', width: 16 },
    { header: 'Status Pembayaran', key: 'paymentStatus', width: 16 },
    { header: 'Tanggal Aktif Paket (WIB)', key: 'planActivatedAt', width: 22 },
    { header: 'Nominal Paket Terakhir', key: 'lastPaymentAmount', width: 20 },
    { header: 'No. Invoice Terakhir', key: 'lastPaymentReceiptId', width: 18 },
    { header: 'Total Login', key: 'loginCount', width: 12 },
    { header: 'Login Terakhir (WIB)', key: 'lastLoginAt', width: 22 },
    { header: 'Tanggal Daftar (WIB)', key: 'createdAt', width: 22 },
    { header: 'Status & Enkripsi Password', key: 'passwordSecurity', width: 38 },
  ];

  const headerStyle = (sheet: ExcelJS.Worksheet) => {
    const headerRow = sheet.getRow(1);
    headerRow.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    headerRow.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FF0A2472' },
    };
    headerRow.alignment = { vertical: 'middle', horizontal: 'left' };
    headerRow.height = 24;
  };
  headerStyle(accountsSheet);

  if (db.users.length === 0) {
    accountsSheet.addRow({
      ownerName: 'Belum ada akun terdaftar',
    });
  } else {
    db.users.forEach((u, idx) => {
      accountsSheet.addRow({
        no: idx + 1,
        id: u.id,
        ownerName: u.ownerName,
        companyName: u.companyName,
        email: u.email,
        personalPhone: u.personalPhone,
        officePhone: u.officePhone || '-',
        address: u.address,
        businessType: u.businessType,
        plan: PLAN_LABELS_ID[u.plan] || u.plan,
        paymentStatus: u.paymentStatus === 'active' ? 'Aktif Berbayar' : 'Masa Trial',
        planActivatedAt: formatDateTimeWib(u.planActivatedAt),
        lastPaymentAmount: u.lastPaymentAmount ? `Rp ${u.lastPaymentAmount.toLocaleString('id-ID')}` : '-',
        lastPaymentReceiptId: u.lastPaymentReceiptId || '-',
        loginCount: u.loginCount ?? 0,
        lastLoginAt: formatDateTimeWib(u.lastLoginAt),
        createdAt: formatDateTimeWib(u.createdAt),
        passwordSecurity: 'Aktif · Tersimpan Aman (Scrypt + Salt Unik)',
      });
    });
  }

  const activitySheet = wb.addWorksheet('Aktivitas Daftar & Login', {
    views: [{ state: 'frozen', ySplit: 1 }],
  });
  activitySheet.columns = [
    { header: 'No', key: 'no', width: 6 },
    { header: 'Waktu (WIB)', key: 'timestamp', width: 22 },
    { header: 'Jenis Aktivitas', key: 'activityType', width: 18 },
    { header: 'Status', key: 'status', width: 11 },
    { header: 'Nama Perusahaan / Usaha', key: 'companyName', width: 26 },
    { header: 'Nama Pemilik', key: 'ownerName', width: 22 },
    { header: 'Email', key: 'email', width: 28 },
    { header: 'No. HP Pribadi', key: 'personalPhone', width: 16 },
    { header: 'Alamat Usaha', key: 'address', width: 28 },
    { header: 'Kategori Usaha', key: 'businessType', width: 20 },
    { header: 'Paket', key: 'plan', width: 16 },
    { header: 'Akun / Identifier Input', key: 'identifierUsed', width: 26 },
    { header: 'Perangkat', key: 'deviceLabel', width: 32 },
    { header: 'Alamat IP', key: 'ipAddress', width: 16 },
    { header: 'Keterangan', key: 'notes', width: 38 },
  ];
  headerStyle(activitySheet);

  const sortedActivities = [...db.authActivities].sort((a, b) =>
    b.timestamp.localeCompare(a.timestamp)
  );
  if (sortedActivities.length === 0) {
    activitySheet.addRow({
      activityType: 'Belum ada aktivitas daftar/login',
    });
  } else {
    sortedActivities.forEach((act, idx) => {
      const matchedUser = act.userId ? db.users.find((u) => u.id === act.userId) : undefined;
      activitySheet.addRow({
        no: idx + 1,
        timestamp: formatDateTimeWib(act.timestamp),
        activityType: ACTIVITY_LABELS_ID[act.activityType] || act.activityType,
        status: act.status === 'success' ? 'Berhasil' : 'Gagal',
        companyName: act.companyName || '-',
        ownerName: act.ownerName || '-',
        email: act.email || '-',
        personalPhone: act.personalPhone || matchedUser?.personalPhone || '-',
        address: act.address || matchedUser?.address || '-',
        businessType: act.businessType || '-',
        plan: act.plan ? PLAN_LABELS_ID[act.plan] || act.plan : '-',
        identifierUsed: act.identifierUsed || '-',
        deviceLabel: act.deviceLabel || '-',
        ipAddress: act.ipAddress || '-',
        notes: act.notes || '-',
      });
    });
  }

  const paymentsSheet = wb.addWorksheet('Riwayat Pembayaran Paket', {
    views: [{ state: 'frozen', ySplit: 1 }],
  });
  paymentsSheet.columns = [
    { header: 'No', key: 'no', width: 6 },
    { header: 'Waktu Aktivasi (WIB)', key: 'activatedAt', width: 22 },
    { header: 'No. Invoice', key: 'receiptId', width: 18 },
    { header: 'Nama Perusahaan / Usaha', key: 'companyName', width: 26 },
    { header: 'Nama Pemilik', key: 'ownerName', width: 22 },
    { header: 'Email', key: 'email', width: 28 },
    { header: 'Paket Sebelumnya', key: 'previousPlan', width: 18 },
    { header: 'Paket Aktif Baru', key: 'plan', width: 18 },
    { header: 'Nominal (IDR)', key: 'amount', width: 18 },
    { header: 'Metode Pembayaran', key: 'paymentMethod', width: 18 },
    { header: 'Status', key: 'status', width: 12 },
  ];
  headerStyle(paymentsSheet);

  const sortedPayments = [...(db.paymentLogs ?? [])].sort((a, b) =>
    b.activatedAt.localeCompare(a.activatedAt)
  );
  if (sortedPayments.length === 0) {
    paymentsSheet.addRow({
      receiptId: 'Belum ada transaksi aktivasi paket',
    });
  } else {
    sortedPayments.forEach((pay, idx) => {
      paymentsSheet.addRow({
        no: idx + 1,
        activatedAt: formatDateTimeWib(pay.activatedAt),
        receiptId: pay.receiptId,
        companyName: pay.companyName,
        ownerName: pay.ownerName,
        email: pay.email,
        previousPlan: PLAN_LABELS_ID[pay.previousPlan] || pay.previousPlan,
        plan: PLAN_LABELS_ID[pay.plan] || pay.plan,
        amount: `Rp ${pay.amount.toLocaleString('id-ID')}`,
        paymentMethod: 'QRIS Barcode',
        status: 'Lunas / Aktif',
      });
    });
  }

  const arrayBuffer = await wb.xlsx.writeBuffer();
  return Buffer.from(arrayBuffer);
}

function syncAccountsExcelWorkbook(precomputedBuffer?: Buffer): Promise<Buffer | null> {
  let resultBuffer: Buffer | null = precomputedBuffer ?? null;
  const task = async () => {
    try {
      ensureDataDir();
      const buffer = precomputedBuffer ?? (await buildAccountsExcelBuffer());
      writeFileAtomically(EXCEL_PATH, buffer);
      lastExcelSyncAt = new Date().toISOString();
      resultBuffer = buffer;
    } catch (err) {
      console.warn('Warning: unable to write accounts Excel workbook to disk:', err);
    }
  };
  excelWriteChain = excelWriteChain.then(task, task);
  return excelWriteChain.then(() => resultBuffer);
}

function getRequestIp(req: express.Request): string {
  const fwd = req.headers['x-forwarded-for'];
  if (typeof fwd === 'string' && fwd.trim()) {
    return fwd.split(',')[0].trim();
  }
  return req.socket?.remoteAddress || '-';
}

function getRequestDevice(req: express.Request): string {
  const ua = req.headers['user-agent'];
  return typeof ua === 'string' && ua.trim() ? ua.slice(0, 80) : 'Web Browser';
}

function recordAuthActivity(entry: Omit<AuthActivityRecord, 'id' | 'timestamp'>): AuthActivityRecord {
  const record: AuthActivityRecord = {
    id: crypto.randomUUID(),
    timestamp: new Date().toISOString(),
    ...entry,
  };
  db.authActivities.push(record);
  if (db.authActivities.length > 2000) {
    db.authActivities = db.authActivities.slice(-2000);
  }
  saveDb();
  void syncAccountsExcelWorkbook();
  broadcastMonitorEvent({
    type: 'auth-activity:created',
    activity: record,
    totalUsers: db.users.length,
    totalActivities: db.authActivities.length,
    lastExcelSyncAt: record.timestamp,
  });
  broadcastMonitorRefresh();
  return record;
}

// Generate initial Excel workbook on startup so file is always present
void syncAccountsExcelWorkbook();

function hashPassword(password: string, salt: string): string {
  return crypto.scryptSync(password, salt, 64).toString('hex');
}

function verifyPasswordHash(password: string, salt: string, expectedHex: string): boolean {
  if (!password || !salt || !expectedHex) return false;
  const candidate = Buffer.from(hashPassword(password, salt), 'hex');
  const expected = Buffer.from(expectedHex, 'hex');
  return candidate.length === expected.length && crypto.timingSafeEqual(candidate, expected);
}

function loadOrCreateSigningSecret(): string {
  const envSecret = process.env.SESSION_SECRET?.trim();
  if (envSecret) return envSecret;
  try {
    ensureDataDir();
    const secretFile = path.join(DATA_DIR, '.runtime-signing-secret');
    if (fs.existsSync(secretFile)) {
      const existing = fs.readFileSync(secretFile, 'utf-8').trim();
      if (existing.length >= 32) return existing;
    }
    const generated = crypto.randomBytes(32).toString('hex');
    fs.writeFileSync(secretFile, generated, { encoding: 'utf-8', mode: 0o600 });
    return generated;
  } catch {
    return crypto.randomBytes(32).toString('hex');
  }
}

const RUNTIME_SIGNING_SECRET = loadOrCreateSigningSecret();

function getUserPasswordVersion(user: StoredUser): string {
  return crypto.createHash('sha256').update(user.passwordSalt).digest('hex').slice(0, 12);
}

function buildTokenProfileSnapshot(user: StoredUser): UserProfile {
  const { passwordHash: _ph, passwordSalt: _ps, securityCode: _sc, ...clean } = user;
  return {
    id: clean.id,
    ownerName: clean.ownerName,
    companyName: clean.companyName,
    email: clean.email,
    personalPhone: clean.personalPhone,
    ...(clean.officePhone ? { officePhone: clean.officePhone } : {}),
    address: clean.address,
    businessType: clean.businessType,
    plan: clean.plan,
    trialExpiresAt: clean.trialExpiresAt,
    paymentStatus: clean.paymentStatus,
    ...(clean.paymentMethod ? { paymentMethod: clean.paymentMethod } : {}),
    ...(clean.planActivatedAt ? { planActivatedAt: clean.planActivatedAt } : {}),
    ...(typeof clean.lastPaymentAmount === 'number'
      ? { lastPaymentAmount: clean.lastPaymentAmount }
      : {}),
    ...(clean.lastPaymentReceiptId ? { lastPaymentReceiptId: clean.lastPaymentReceiptId } : {}),
    consultCallsUsed: clean.consultCallsUsed ?? 0,
    loginCount: clean.loginCount ?? 0,
    ...(clean.lastLoginAt ? { lastLoginAt: clean.lastLoginAt } : {}),
    hasCompletedTour: Boolean(clean.hasCompletedTour),
    createdAt: clean.createdAt,
  };
}

function signUserToken(user: StoredUser, pwvOverride?: string): string {
  const pwv = pwvOverride ?? (user.passwordSalt ? getUserPasswordVersion(user) : '');
  const payload = Buffer.from(
    JSON.stringify({
      uid: user.id,
      pwv,
      iat: Date.now(),
      nonce: crypto.randomBytes(12).toString('hex'),
      profile: buildTokenProfileSnapshot(user),
    }),
    'utf-8'
  ).toString('base64url');
  const sig = crypto
    .createHmac('sha256', RUNTIME_SIGNING_SECRET)
    .update(payload)
    .digest('base64url');
  return `usr.${payload}.${sig}`;
}

const revokedUserTokens = new Set<string>();

function hashSessionToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

function isTokenRevoked(token: string): boolean {
  if (!token) return true;
  if (revokedUserTokens.has(token)) return true;
  const tokenHash = hashSessionToken(token);
  return Boolean(db.revokedTokenHashes?.includes(tokenHash));
}

function revokeTokenPersisted(token: string) {
  if (!token) return;
  revokedUserTokens.add(token);
  const tokenHash = hashSessionToken(token);
  if (!Array.isArray(db.revokedTokenHashes)) {
    db.revokedTokenHashes = [];
  }
  if (!db.revokedTokenHashes.includes(tokenHash)) {
    db.revokedTokenHashes.push(tokenHash);
    if (db.revokedTokenHashes.length > 500) {
      db.revokedTokenHashes = db.revokedTokenHashes.slice(-500);
    }
  }
}

type TokenAuthFailureCode =
  | 'missing_auth_header'
  | 'empty_token'
  | 'token_revoked'
  | 'invalid_token_format'
  | 'signature_mismatch'
  | 'invalid_token_payload'
  | 'password_changed'
  | 'user_not_found';

type TokenAuthResult =
  | { ok: true; user: StoredUser; token: string; pwv?: string; rehydrated: boolean }
  | { ok: false; code: TokenAuthFailureCode; error: string };

const VALID_PLAN_IDS: SubscriptionPlanId[] = ['trial', 'murah', 'sedang', 'lengkap'];

function isValidSignedProfile(candidate: unknown, expectedUid: string): candidate is UserProfile {
  if (!candidate || typeof candidate !== 'object') return false;
  const p = candidate as Partial<UserProfile>;
  return (
    p.id === expectedUid &&
    typeof p.email === 'string' &&
    p.email.length > 0 &&
    typeof p.companyName === 'string' &&
    typeof p.ownerName === 'string' &&
    VALID_PLAN_IDS.includes(p.plan as SubscriptionPlanId)
  );
}

function syncSignedProfileIntoLocalUser(localUser: StoredUser, signedProfile: UserProfile) {
  const localTime = localUser.planActivatedAt ? Date.parse(localUser.planActivatedAt) : 0;
  const signedTime = signedProfile.planActivatedAt ? Date.parse(signedProfile.planActivatedAt) : 0;
  if (signedTime > localTime && VALID_PLAN_IDS.includes(signedProfile.plan)) {
    localUser.plan = signedProfile.plan;
    localUser.paymentStatus = signedProfile.paymentStatus || localUser.paymentStatus;
    if (signedProfile.paymentMethod) localUser.paymentMethod = signedProfile.paymentMethod;
    localUser.planActivatedAt = signedProfile.planActivatedAt;
    if (typeof signedProfile.lastPaymentAmount === 'number') {
      localUser.lastPaymentAmount = signedProfile.lastPaymentAmount;
    }
    if (signedProfile.lastPaymentReceiptId) {
      localUser.lastPaymentReceiptId = signedProfile.lastPaymentReceiptId;
    }
  }
}

function verifyUserTokenDetailed(token: string): TokenAuthResult {
  if (!token) {
    return {
      ok: false,
      code: 'empty_token',
      error: 'Token sesi kosong pada header Authorization. Silakan login kembali.',
    };
  }
  if (isTokenRevoked(token)) {
    return {
      ok: false,
      code: 'token_revoked',
      error: 'Sesi ini sudah dinonaktifkan karena sebelumnya Anda klik Keluar. Silakan login kembali.',
    };
  }

  if (token.startsWith('usr.')) {
    const parts = token.split('.');
    if (parts.length !== 3 || !parts[1] || !parts[2]) {
      return {
        ok: false,
        code: 'invalid_token_format',
        error: 'Format token sesi rusak atau tidak lengkap. Silakan login kembali.',
      };
    }
    const [, payload, sig] = parts;
    const expectedSig = crypto
      .createHmac('sha256', RUNTIME_SIGNING_SECRET)
      .update(payload)
      .digest('base64url');
    const sigBuf = Buffer.from(sig);
    const expectedBuf = Buffer.from(expectedSig);
    if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
      return {
        ok: false,
        code: 'signature_mismatch',
        error:
          'Tanda tangan token tidak cocok dengan SESSION_SECRET server saat ini. Pastikan nilai SESSION_SECRET sama di semua deployment Vercel lalu login ulang.',
      };
    }

    let parsed: { uid?: string; pwv?: string; iat?: number; profile?: unknown };
    try {
      parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf-8')) as {
        uid?: string;
        pwv?: string;
        iat?: number;
        profile?: unknown;
      };
    } catch {
      return {
        ok: false,
        code: 'invalid_token_payload',
        error: 'Isi token sesi tidak dapat dibaca. Silakan login kembali.',
      };
    }

    if (!parsed.uid || typeof parsed.uid !== 'string') {
      return {
        ok: false,
        code: 'invalid_token_payload',
        error: 'Data ID pengguna tidak ditemukan di dalam token sesi. Silakan login kembali.',
      };
    }

    const existingUser = db.users.find((u) => u.id === parsed.uid);
    if (existingUser) {
      if (existingUser.passwordSalt && parsed.pwv && parsed.pwv !== getUserPasswordVersion(existingUser)) {
        return {
          ok: false,
          code: 'password_changed',
          error: 'Password akun telah diperbarui sejak token ini dibuat. Silakan login dengan password terbaru.',
        };
      }
      if (isValidSignedProfile(parsed.profile, parsed.uid)) {
        syncSignedProfileIntoLocalUser(existingUser, parsed.profile);
      }
      return { ok: true, user: existingUser, token, pwv: parsed.pwv, rehydrated: false };
    }

    // Rehydrate user safely from HMAC-verified token snapshot on cold/different serverless instances
    if (isValidSignedProfile(parsed.profile, parsed.uid)) {
      const rehydratedUser: StoredUser = {
        ...parsed.profile,
        passwordHash: '',
        passwordSalt: '',
        securityCode: '',
      };
      db.users.push(rehydratedUser);
      if (!db.sessions.some((s) => s.token === token)) {
        db.sessions.push({
          token,
          userId: rehydratedUser.id,
          createdAt: new Date(parsed.iat || Date.now()).toISOString(),
        });
      }
      try {
        saveDb();
      } catch {
        // Ignore read-only filesystem write failures on serverless
      }
      return { ok: true, user: rehydratedUser, token, pwv: parsed.pwv, rehydrated: true };
    }

    return {
      ok: false,
      code: 'user_not_found',
      error:
        'Data akun belum ditemukan di instance server ini (token lama tanpa snapshot profil). Silakan login ulang sekali untuk memperbarui sesi.',
    };
  }

  // Legacy opaque session token fallback (stored locally in db.sessions)
  const session = db.sessions.find((s) => s.token === token);
  if (session) {
    const user = db.users.find((u) => u.id === session.userId);
    if (user) {
      return { ok: true, user, token, rehydrated: false };
    }
    return {
      ok: false,
      code: 'user_not_found',
      error: 'Data akun untuk token sesi lama tidak ditemukan di server. Silakan login ulang.',
    };
  }

  return {
    ok: false,
    code: 'invalid_token_format',
    error: 'Format token sesi tidak dikenali (bukan token Bearer aktif). Silakan login kembali.',
  };
}

function verifySignedUserToken(token: string): StoredUser | null {
  const result = verifyUserTokenDetailed(token);
  return result.ok ? result.user : null;
}

const SEDANG_CONSULT_CALL_LIMIT = 5;

const CAPTCHA_ALPHABET = '0123456789';
const CAPTCHA_TTL_MS = 15 * 60 * 1000;
const captchaStore = new Map<string, { code: string; expiresAt: number }>();

function pruneExpiredCaptchas() {
  const now = Date.now();
  for (const [id, entry] of captchaStore.entries()) {
    if (entry.expiresAt <= now) {
      captchaStore.delete(id);
    }
  }
}

function generateCaptchaChallenge(): { captchaId: string; challenge: string } {
  pruneExpiredCaptchas();
  let challenge = '';
  for (let i = 0; i < 6; i += 1) {
    challenge += CAPTCHA_ALPHABET[crypto.randomInt(0, CAPTCHA_ALPHABET.length)];
  }
  const nonce = crypto.randomUUID();
  const exp = Date.now() + CAPTCHA_TTL_MS;
  const codeHash = crypto
    .createHmac('sha256', RUNTIME_SIGNING_SECRET)
    .update(`${nonce}:${challenge}`)
    .digest('base64url');
  const payload = Buffer.from(
    JSON.stringify({ nonce, exp, h: codeHash }),
    'utf-8'
  ).toString('base64url');
  const sig = crypto
    .createHmac('sha256', RUNTIME_SIGNING_SECRET)
    .update(payload)
    .digest('base64url');
  const captchaId = `cap.${payload}.${sig}`;
  captchaStore.set(captchaId, {
    code: challenge,
    expiresAt: exp,
  });
  return { captchaId, challenge };
}

function verifyCaptchaChallenge(captchaId: string, inputCode: string): boolean {
  pruneExpiredCaptchas();
  const normalizedInput = String(inputCode || '').trim().toUpperCase();
  if (!captchaId || !normalizedInput) return false;

  const stored = captchaStore.get(captchaId);
  if (stored) {
    return stored.expiresAt > Date.now() && stored.code === normalizedInput;
  }

  // Stateless HMAC verification fallback for multi-instance / restart safety
  if (!captchaId.startsWith('cap.')) return false;
  const parts = captchaId.split('.');
  if (parts.length !== 3) return false;
  const [, payload, sig] = parts;
  const expectedSig = crypto
    .createHmac('sha256', RUNTIME_SIGNING_SECRET)
    .update(payload)
    .digest('base64url');
  const sigBuf = Buffer.from(sig);
  const expectedBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
    return false;
  }
  try {
    const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf-8')) as {
      nonce?: string;
      exp?: number;
      h?: string;
    };
    if (!parsed.nonce || !parsed.exp || !parsed.h || parsed.exp <= Date.now()) {
      return false;
    }
    const candidateHash = crypto
      .createHmac('sha256', RUNTIME_SIGNING_SECRET)
      .update(`${parsed.nonce}:${normalizedInput}`)
      .digest('base64url');
    const cBuf = Buffer.from(candidateHash);
    const eBuf = Buffer.from(parsed.h);
    return cBuf.length === eBuf.length && crypto.timingSafeEqual(cBuf, eBuf);
  } catch {
    return false;
  }
}

function sanitizeUser(user: StoredUser): UserProfile {
  const { passwordHash: _ph, passwordSalt: _ps, securityCode: _sc, ...profile } = user;
  return {
    ...profile,
    consultCallsUsed: profile.consultCallsUsed ?? 0,
    loginCount: profile.loginCount ?? 0,
  };
}

function getConsultationQuota(user: StoredUser) {
  const used = user.consultCallsUsed ?? 0;
  if (user.plan === 'lengkap') {
    return {
      eligible: true,
      unlimited: true,
      limit: null as number | null,
      used,
      remaining: null as number | null,
      reason: '',
      code: 'ok' as const,
    };
  }
  if (user.plan === 'sedang') {
    const remaining = Math.max(0, SEDANG_CONSULT_CALL_LIMIT - used);
    if (remaining <= 0) {
      return {
        eligible: false,
        unlimited: false,
        limit: SEDANG_CONSULT_CALL_LIMIT,
        used,
        remaining: 0,
        reason: `Kuota panggilan konsultasi Paket Sedang (${SEDANG_CONSULT_CALL_LIMIT}/${SEDANG_CONSULT_CALL_LIMIT}x) telah habis. Silakan upgrade ke Paket Lengkap untuk konsultasi tanpa batas.`,
        code: 'quota-exceeded' as const,
      };
    }
    return {
      eligible: true,
      unlimited: false,
      limit: SEDANG_CONSULT_CALL_LIMIT,
      used,
      remaining,
      reason: '',
      code: 'ok' as const,
    };
  }
  return {
    eligible: false,
    unlimited: false,
    limit: 0,
    used: 0,
    remaining: 0,
    reason:
      'Jaringan konsultasi ke Founder tersedia untuk Paket Sedang (maks. 5x panggilan) dan Paket Lengkap (tanpa batas). Akun Trial dan Paket Murah belum dapat terhubung ke Founder.',
    code: 'plan-locked' as const,
  };
}

function extractBearerToken(req: express.Request): {
  ok: true;
  token: string;
} | {
  ok: false;
  code: 'missing_auth_header' | 'empty_token';
  error: string;
} {
  const authHeader = req.headers.authorization;
  if (!authHeader || !/^Bearer\s+/i.test(authHeader)) {
    return {
      ok: false,
      code: 'missing_auth_header',
      error: 'Token sesi tidak terkirim ke server (header Authorization Bearer kosong). Silakan login kembali.',
    };
  }
  const token = authHeader.replace(/^Bearer\s+/i, '').trim();
  if (!token) {
    return {
      ok: false,
      code: 'empty_token',
      error: 'Token sesi kosong setelah kata Bearer. Silakan login kembali.',
    };
  }
  return { ok: true, token };
}

function authenticateRequestDetailed(req: express.Request): TokenAuthResult {
  const extracted = extractBearerToken(req);
  if (!extracted.ok) {
    return extracted;
  }
  return verifyUserTokenDetailed(extracted.token);
}

function logAuthFailure(routeLabel: string, req: express.Request, result: Exclude<TokenAuthResult, { ok: true }>) {
  const authHeader = req.headers.authorization || '';
  const rawToken = /^Bearer\s+/i.test(authHeader) ? authHeader.replace(/^Bearer\s+/i, '').trim() : '';
  console.warn(`[auth] ${routeLabel} 401`, {
    code: result.code,
    hasAuthHeader: Boolean(authHeader),
    tokenPrefix: rawToken ? rawToken.slice(0, 6) : '',
    hasSessionSecretEnv: Boolean(process.env.SESSION_SECRET?.trim()),
    isVercel: IS_VERCEL,
    dbUsersCount: db.users.length,
  });
}

function findUserByToken(token: string): StoredUser | null {
  const result = verifyUserTokenDetailed(token);
  return result.ok ? result.user : null;
}

function getAuthUser(req: express.Request): StoredUser | null {
  const result = authenticateRequestDetailed(req);
  return result.ok ? result.user : null;
}

function findFounderByToken(token: string): FounderSessionRecord | null {
  if (!token || isTokenRevoked(token)) return null;
  const stored = db.founderSessions.find((s) => s.token === token);
  if (stored) return stored;
  return verifySignedFounderToken(token);
}

function getAuthFounder(req: express.Request): FounderSessionRecord | null {
  const authHeader = req.headers.authorization;
  if (!authHeader?.startsWith('Bearer ')) return null;
  return findFounderByToken(authHeader.slice(7).trim());
}

const app = express();
app.use(express.json({ limit: '2mb' }));

// Health check
app.get('/api/health', (_req, res) => {
  res.json({ ok: true });
});

// Auth: Register
app.post('/api/auth/register', (req, res) => {
  const {
    ownerName,
    companyName,
    email,
    personalPhone,
    officePhone,
    address,
    businessType,
    password,
  } = req.body ?? {};

  if (!ownerName || !companyName || !email || !personalPhone || !address || !businessType || !password) {
    res.status(400).json({ error: 'Semua kolom wajib harus diisi.' });
    return;
  }

  if (String(password).length < 6) {
    res.status(400).json({ error: 'Password minimal 6 karakter.' });
    return;
  }

  const normalizedCompany = String(companyName).trim().toLowerCase();
  const existing = db.users.find(
    (u) => u.companyName.trim().toLowerCase() === normalizedCompany || u.email.trim().toLowerCase() === String(email).trim().toLowerCase()
  );

  if (existing) {
    res.status(409).json({ error: 'Nama perusahaan atau email sudah terdaftar.' });
    return;
  }

  const salt = crypto.randomBytes(16).toString('hex');
  const passwordHash = hashPassword(String(password), salt);
  const now = new Date();
  const trialEnd = new Date(now.getTime() + 90 * 24 * 60 * 60 * 1000);

  const newUser: StoredUser = {
    id: crypto.randomUUID(),
    ownerName: String(ownerName).trim(),
    companyName: String(companyName).trim(),
    email: String(email).trim(),
    personalPhone: String(personalPhone).trim(),
    officePhone: officePhone ? String(officePhone).trim() : undefined,
    address: String(address).trim(),
    businessType: String(businessType).trim(),
    plan: 'trial',
    trialExpiresAt: trialEnd.toISOString(),
    paymentStatus: 'trial',
    consultCallsUsed: 0,
    loginCount: 1,
    lastLoginAt: now.toISOString(),
    hasCompletedTour: false,
    createdAt: now.toISOString(),
    passwordHash,
    passwordSalt: salt,
    securityCode: '',
  };

  db.users.push(newUser);

  const token = signUserToken(newUser);
  db.sessions.push({
    token,
    userId: newUser.id,
    createdAt: now.toISOString(),
  });

  // Welcome message in consultation room
  const defaultRoomId = `room-${newUser.id}`;
  db.messages.push({
    id: crypto.randomUUID(),
    roomId: defaultRoomId,
    senderRole: 'consultant',
    senderName: 'Tim Konsultan Cuanrapi',
    text: `Selamat datang ${newUser.ownerName} (${newUser.companyName})! Silakan chat di sini untuk menyepakati jadwal konsultasi tatap muka virtual dengan founder kami.`,
    timestamp: now.toISOString(),
  });

  recordAuthActivity({
    userId: newUser.id,
    activityType: 'register',
    ownerName: newUser.ownerName,
    companyName: newUser.companyName,
    email: newUser.email,
    personalPhone: newUser.personalPhone,
    address: newUser.address,
    businessType: newUser.businessType,
    plan: newUser.plan,
    identifierUsed: newUser.companyName,
    status: 'success',
    notes: 'Pendaftaran akun baru + password terenkripsi tersimpan (Trial 90 Hari)',
    deviceLabel: getRequestDevice(req),
    ipAddress: getRequestIp(req),
  });

  res.status(201).json({
    token,
    user: sanitizeUser(newUser),
  });
});

// Auth: Issue Alphanumeric CAPTCHA Challenge
app.get('/api/auth/captcha', (_req, res) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.setHeader('Pragma', 'no-cache');
  const challenge = generateCaptchaChallenge();
  res.json(challenge);
});

// Auth: Login (Nama Perusahaan / Email / Pemilik / No HP + Password + Server-Validated CAPTCHA)
app.post('/api/auth/login', (req, res) => {
  const { companyName, accountIdentifier, password, captchaId, captchaInput } = req.body ?? {};
  const rawIdentifier = String(accountIdentifier ?? companyName ?? '').trim();
  const identifier = rawIdentifier.toLowerCase();

  if (!identifier || !password || !captchaId || !captchaInput) {
    res.status(400).json({
      error: 'Nama Perusahaan / Akun, password, dan kode CAPTCHA wajib diisi.',
    });
    return;
  }

  if (!verifyCaptchaChallenge(String(captchaId), String(captchaInput))) {
    captchaStore.delete(String(captchaId));
    res.status(400).json({
      error: 'Kode CAPTCHA tidak valid atau sudah kedaluwarsa. Silakan muat ulang CAPTCHA.',
    });
    return;
  }

  const normalizedPhoneInput = rawIdentifier.replace(/[^0-9]/g, '');
  const candidateUsers = db.users.filter((u) => {
    const storedPhoneDigits = u.personalPhone.replace(/[^0-9]/g, '');
    return (
      u.companyName.trim().toLowerCase() === identifier ||
      u.email.trim().toLowerCase() === identifier ||
      u.personalPhone.trim().toLowerCase() === identifier ||
      (normalizedPhoneInput.length >= 8 && storedPhoneDigits === normalizedPhoneInput) ||
      u.ownerName.trim().toLowerCase() === identifier
    );
  });

  if (candidateUsers.length === 0) {
    recordAuthActivity({
      activityType: 'login_failed',
      ownerName: '-',
      companyName: rawIdentifier,
      email: identifier.includes('@') ? rawIdentifier : '-',
      identifierUsed: rawIdentifier,
      status: 'failed',
      notes: 'Percobaan login dengan akun yang tidak ditemukan',
      deviceLabel: getRequestDevice(req),
      ipAddress: getRequestIp(req),
    });
    res.status(401).json({ error: 'Nama perusahaan / akun atau password salah.' });
    return;
  }

  const matchedUser = candidateUsers.find((u) =>
    verifyPasswordHash(String(password), u.passwordSalt, u.passwordHash)
  );

  if (!matchedUser) {
    const primaryCandidate = candidateUsers[0];
    recordAuthActivity({
      userId: primaryCandidate.id,
      activityType: 'login_failed',
      ownerName: primaryCandidate.ownerName,
      companyName: primaryCandidate.companyName,
      email: primaryCandidate.email,
      businessType: primaryCandidate.businessType,
      plan: primaryCandidate.plan,
      identifierUsed: rawIdentifier,
      status: 'failed',
      notes: 'Password tidak sesuai saat percobaan login',
      deviceLabel: getRequestDevice(req),
      ipAddress: getRequestIp(req),
    });
    res.status(401).json({ error: 'Nama perusahaan / akun atau password salah.' });
    return;
  }

  // Consume CAPTCHA only on successful authentication
  captchaStore.delete(String(captchaId));

  const nowIso = new Date().toISOString();
  matchedUser.loginCount = (matchedUser.loginCount ?? 0) + 1;
  matchedUser.lastLoginAt = nowIso;

  const token = signUserToken(matchedUser);
  db.sessions.push({
    token,
    userId: matchedUser.id,
    createdAt: nowIso,
  });

  recordAuthActivity({
    userId: matchedUser.id,
    activityType: 'login',
    ownerName: matchedUser.ownerName,
    companyName: matchedUser.companyName,
    email: matchedUser.email,
    personalPhone: matchedUser.personalPhone,
    address: matchedUser.address,
    businessType: matchedUser.businessType,
    plan: matchedUser.plan,
    identifierUsed: rawIdentifier,
    status: 'success',
    notes: `Login ke-${matchedUser.loginCount} berhasil`,
    deviceLabel: getRequestDevice(req),
    ipAddress: getRequestIp(req),
  });

  res.json({
    token,
    user: sanitizeUser(matchedUser),
  });
});

// Auth: Me
app.get('/api/auth/me', (req, res) => {
  const auth = authenticateRequestDetailed(req);
  if (!auth.ok) {
    logAuthFailure('GET /api/auth/me', req, auth);
    res.status(401).json({ error: auth.error, code: auth.code });
    return;
  }
  res.json({ user: sanitizeUser(auth.user) });
});

// Auth: Logout (revokes only current session token; other logins remain reusable)
app.post('/api/auth/logout', (req, res) => {
  const authHeader = req.headers.authorization;
  if (authHeader?.startsWith('Bearer ')) {
    const token = authHeader.slice(7).trim();
    const user = findUserByToken(token);
    revokeTokenPersisted(token);
    db.sessions = db.sessions.filter((s) => s.token !== token);
    if (user) {
      recordAuthActivity({
        userId: user.id,
        activityType: 'logout',
        ownerName: user.ownerName,
        companyName: user.companyName,
        email: user.email,
        businessType: user.businessType,
        plan: user.plan,
        identifierUsed: user.companyName,
        status: 'success',
        notes: 'Pengguna keluar dari sesi saat ini',
        deviceLabel: getRequestDevice(req),
        ipAddress: getRequestIp(req),
      });
    } else {
      saveDb();
    }
  }
  res.json({ ok: true });
});

// Password Reset OTP Management (Persistent DB + Stateless HMAC Reset Token for Vercel)
function pruneExpiredPasswordResets() {
  const now = Date.now();
  const before = db.passwordResets.length;
  db.passwordResets = db.passwordResets.filter(
    (entry) => !entry.used && entry.expiresAt > now
  );
  if (db.passwordResets.length !== before) {
    saveDb();
  }
}

function getActiveResetRecord(email: string, nonce?: string): PasswordResetRecord | undefined {
  const now = Date.now();
  return db.passwordResets.find(
    (entry) =>
      !entry.used &&
      entry.expiresAt > now &&
      entry.email === email &&
      (!nonce || entry.nonce === nonce)
  );
}

// Track recent resend requests in memory as fast rate-limit complement to db.passwordResets
const resetCooldownByEmail = new Map<string, number>();

function checkResetCooldownSeconds(email: string): number {
  const now = Date.now();
  const memLast = resetCooldownByEmail.get(email) ?? 0;
  const dbRecord = getActiveResetRecord(email);
  const lastAt = Math.max(memLast, dbRecord?.createdAt ?? 0);
  const elapsed = now - lastAt;
  if (elapsed < RESET_RESEND_COOLDOWN_MS) {
    return Math.ceil((RESET_RESEND_COOLDOWN_MS - elapsed) / 1000);
  }
  return 0;
}

// Status endpoint (non-sensitive) so UI knows if real email delivery is ready
app.get('/api/auth/forgot-password/status', (_req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const provider = getEmailProvider();
  res.json({
    configured: provider !== 'none',
    provider,
    cooldownSeconds: RESET_RESEND_COOLDOWN_SECONDS,
  });
});

// Auth: Forgot Password — Step 1 Handler (Request OTP via Real Email)
async function handleForgotPasswordRequest(req: express.Request, res: express.Response) {
  pruneExpiredPasswordResets();
  const rawEmail = String(req.body?.email ?? '').trim().toLowerCase();
  if (!rawEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(rawEmail)) {
    res.status(400).json({ error: 'Masukkan alamat email yang valid.' });
    return;
  }

  if (!isEmailServiceConfigured()) {
    res.status(503).json({
      code: 'EMAIL_NOT_CONFIGURED',
      error:
        'Layanan email belum aktif. Konfigurasikan RESEND_API_KEY atau kredensial SMTP (SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS) pada Environment Variables server.',
    });
    return;
  }

  const waitSec = checkResetCooldownSeconds(rawEmail);
  if (waitSec > 0) {
    res.status(429).json({
      retryAfterSeconds: waitSec,
      error: `Tunggu ${waitSec} detik sebelum meminta kode OTP baru.`,
    });
    return;
  }

  resetCooldownByEmail.set(rawEmail, Date.now());
  const user = db.users.find((u) => u.email.trim().toLowerCase() === rawEmail);

  // Neutral response to prevent account email enumeration
  const neutralResponseMessage =
    'Jika alamat email tersebut terdaftar, kode OTP 6 digit telah dikirim ke kotak masuk atau folder Spam Anda.';

  if (!user) {
    const dummyToken = createDummyResetToken(RUNTIME_SIGNING_SECRET, rawEmail);
    res.json({
      ok: true,
      delivery: 'email',
      resetToken: dummyToken,
      cooldownSeconds: RESET_RESEND_COOLDOWN_SECONDS,
      message: neutralResponseMessage,
    });
    return;
  }

  // Invalidate any prior active OTP records for this email
  db.passwordResets = db.passwordResets.filter((entry) => entry.email !== rawEmail);

  const pwVersion = getUserPasswordVersion(user);
  const { code, record, resetToken } = createResetChallengePair(
    RUNTIME_SIGNING_SECRET,
    rawEmail,
    user.id,
    pwVersion
  );

  db.passwordResets.push(record);
  saveDb();

  try {
    await sendPasswordResetOtpEmail({
      toEmail: user.email,
      ownerName: user.ownerName,
      companyName: user.companyName,
      code,
    });
    res.json({
      ok: true,
      delivery: 'email',
      resetToken,
      cooldownSeconds: RESET_RESEND_COOLDOWN_SECONDS,
      message: neutralResponseMessage,
    });
  } catch (err) {
    console.error('Failed to send password reset OTP email:', err);
    db.passwordResets = db.passwordResets.filter((entry) => entry.id !== record.id);
    resetCooldownByEmail.delete(rawEmail);
    saveDb();
    res.status(502).json({
      error:
        'Gagal mengirim email OTP. Pastikan kredensial RESEND_API_KEY / SMTP dan alamat MAIL_FROM sudah valid.',
    });
  }
}

app.post('/api/auth/forgot-password', handleForgotPasswordRequest);
app.post('/api/auth/forgot-password/request', handleForgotPasswordRequest);

// Helper to verify OTP against persistent record AND/OR stateless HMAC resetToken (for Vercel)
function validateResetOtpSubmission(params: {
  email: string;
  otp: string;
  resetToken?: string;
}):
  | { ok: true; record?: PasswordResetRecord; userId?: string; pwVersion?: string }
  | { ok: false; status: number; error: string } {
  const { email, otp, resetToken } = params;
  const now = Date.now();

  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || otp.length !== 6) {
    return {
      ok: false,
      status: 400,
      error: 'Masukkan alamat email dan kode OTP 6 digit yang valid.',
    };
  }

  const tokenPayload = resetToken
    ? verifySignedResetToken(RUNTIME_SIGNING_SECRET, resetToken)
    : null;

  if (tokenPayload && tokenPayload.dummy) {
    return {
      ok: false,
      status: 400,
      error: 'Kode OTP tidak valid atau sudah kedaluwarsa. Silakan kirim ulang kode.',
    };
  }

  const record = getActiveResetRecord(email, tokenPayload?.nid);

  if (record) {
    if (record.used || record.expiresAt <= now) {
      db.passwordResets = db.passwordResets.filter((e) => e.id !== record.id);
      saveDb();
      return {
        ok: false,
        status: 400,
        error: 'Kode OTP sudah kedaluwarsa atau telah digunakan. Silakan minta kode baru.',
      };
    }

    if (record.attemptsLeft <= 0) {
      db.passwordResets = db.passwordResets.filter((e) => e.id !== record.id);
      saveDb();
      return {
        ok: false,
        status: 400,
        error: 'Batas percobaan OTP habis. Silakan kirim ulang kode OTP baru.',
      };
    }

    const matched = verifyOtpHash(otp, record.salt, record.codeHash);
    if (!matched) {
      record.attemptsLeft -= 1;
      if (record.attemptsLeft <= 0) {
        db.passwordResets = db.passwordResets.filter((e) => e.id !== record.id);
        saveDb();
        return {
          ok: false,
          status: 400,
          error: 'Batas percobaan OTP habis. Silakan kirim ulang kode OTP baru.',
        };
      }
      saveDb();
      return {
        ok: false,
        status: 400,
        error: `Kode OTP tidak sesuai. Sisa percobaan: ${record.attemptsLeft} kali.`,
      };
    }

    return { ok: true, record, userId: record.userId, pwVersion: record.pwVersion };
  }

  // Stateless HMAC resetToken fallback when running across ephemeral serverless instances (Vercel)
  if (tokenPayload) {
    if (tokenPayload.email !== email || tokenPayload.exp <= now) {
      return {
        ok: false,
        status: 400,
        error: 'Kode OTP tidak ditemukan atau sudah kedaluwarsa. Silakan kirim ulang kode.',
      };
    }
    const matched = verifyOtpHash(otp, tokenPayload.salt, tokenPayload.h);
    if (!matched) {
      return {
        ok: false,
        status: 400,
        error: 'Kode OTP tidak sesuai. Periksa kembali angka 6 digit dari email Anda.',
      };
    }
    return { ok: true, userId: tokenPayload.uid, pwVersion: tokenPayload.pwv };
  }

  return {
    ok: false,
    status: 400,
    error: 'Kode OTP tidak ditemukan atau sudah kedaluwarsa. Silakan kirim ulang kode.',
  };
}

// Auth: Forgot Password — Step 2 (Verify 6-digit email OTP)
app.post('/api/auth/forgot-password/verify', (req, res) => {
  pruneExpiredPasswordResets();
  const rawEmail = String(req.body?.email ?? '').trim().toLowerCase();
  const cleanOtp = String(req.body?.otp ?? req.body?.code ?? '').replace(/\D/g, '');
  const resetToken = typeof req.body?.resetToken === 'string' ? req.body.resetToken.trim() : '';

  const check = validateResetOtpSubmission({ email: rawEmail, otp: cleanOtp, resetToken });
  if (!check.ok) {
    res.status(check.status).json({ error: check.error });
    return;
  }

  // Ensure token still matches current password version (single-use across stateless instances)
  if (check.userId && check.pwVersion) {
    const user = db.users.find((u) => u.id === check.userId);
    if (!user || getUserPasswordVersion(user) !== check.pwVersion) {
      res.status(400).json({
        error: 'Kode OTP sudah tidak berlaku. Silakan kirim ulang kode OTP baru.',
      });
      return;
    }
  }

  res.json({ ok: true, verified: true });
});

// Auth: Reset Password — Step 3 Handler (Verify OTP & update password securely)
function handleResetPasswordSubmit(req: express.Request, res: express.Response) {
  pruneExpiredPasswordResets();
  const rawEmail = String(req.body?.email ?? '').trim().toLowerCase();
  const cleanOtp = String(req.body?.otp ?? req.body?.code ?? '').replace(/\D/g, '');
  const newPassword = String(req.body?.newPassword ?? '');
  const confirmPassword =
    req.body?.confirmPassword !== undefined ? String(req.body.confirmPassword) : newPassword;
  const resetToken = typeof req.body?.resetToken === 'string' ? req.body.resetToken.trim() : '';

  if (newPassword.length < 6) {
    res.status(400).json({ error: 'Kata sandi baru minimal 6 karakter.' });
    return;
  }
  if (newPassword !== confirmPassword) {
    res.status(400).json({ error: 'Konfirmasi kata sandi baru belum sama.' });
    return;
  }

  const check = validateResetOtpSubmission({ email: rawEmail, otp: cleanOtp, resetToken });
  if (!check.ok) {
    res.status(check.status).json({ error: check.error });
    return;
  }

  const user = check.userId
    ? db.users.find((u) => u.id === check.userId)
    : db.users.find((u) => u.email.trim().toLowerCase() === rawEmail);

  if (!user || (check.pwVersion && getUserPasswordVersion(user) !== check.pwVersion)) {
    if (check.record) {
      db.passwordResets = db.passwordResets.filter((e) => e.id !== check.record!.id);
      saveDb();
    }
    res.status(400).json({
      error: 'Kode OTP sudah tidak berlaku atau akun tidak ditemukan. Silakan kirim ulang kode.',
    });
    return;
  }

  // Re-hash new password with fresh unique per-user salt (scrypt)
  const freshSalt = crypto.randomBytes(16).toString('hex');
  user.passwordSalt = freshSalt;
  user.passwordHash = hashPassword(newPassword, freshSalt);

  // Revoke all old active sessions for this user
  db.sessions = db.sessions.filter((s) => s.userId !== user.id);

  // Invalidate OTP record so it cannot be reused
  db.passwordResets = db.passwordResets.filter(
    (entry) => entry.email !== rawEmail && entry.userId !== user.id
  );
  resetCooldownByEmail.delete(rawEmail);

  recordAuthActivity({
    userId: user.id,
    activityType: 'password_reset',
    ownerName: user.ownerName,
    companyName: user.companyName,
    email: user.email,
    personalPhone: user.personalPhone,
    address: user.address,
    businessType: user.businessType,
    plan: user.plan,
    identifierUsed: user.email,
    status: 'success',
    notes: 'Kata sandi diperbarui melalui verifikasi OTP email',
    deviceLabel: getRequestDevice(req),
    ipAddress: getRequestIp(req),
  });

  res.json({
    ok: true,
    message:
      'Kata sandi Anda berhasil diperbarui. Silakan masuk menggunakan kata sandi baru Anda.',
  });
}

app.post('/api/auth/reset-password', handleResetPasswordSubmit);
app.post('/api/auth/forgot-password/reset', handleResetPasswordSubmit);

// Auth: Tour Complete
app.post('/api/auth/tour-complete', (req, res) => {
  const user = getAuthUser(req);
  if (!user) {
    res.status(401).json({ error: 'Sesi tidak valid.' });
    return;
  }
  user.hasCompletedTour = true;
  saveDb();
  res.json({ user: sanitizeUser(user) });
});

// Subscription Payment & Instant Plan Activation (QRIS Barcode Only)
app.post('/api/subscription/pay', (req, res) => {
  const auth = authenticateRequestDetailed(req);
  if (!auth.ok) {
    logAuthFailure('POST /api/subscription/pay', req, auth);
    res.status(401).json({ error: auth.error, code: auth.code });
    return;
  }
  const user = auth.user;

  const rawPlan = String(req.body?.plan ?? req.body?.planId ?? '').trim().toLowerCase();
  const validPlans: Exclude<SubscriptionPlanId, 'trial'>[] = ['murah', 'sedang', 'lengkap'];
  if (!validPlans.includes(rawPlan as Exclude<SubscriptionPlanId, 'trial'>)) {
    res.status(400).json({ error: 'Kode paket tidak valid. Pilih Paket Murah, Sedang, atau Lengkap.' });
    return;
  }
  const selectedPlan = rawPlan as Exclude<SubscriptionPlanId, 'trial'>;

  const paymentMethod = req.body?.paymentMethod ? String(req.body.paymentMethod).trim() : 'qris_barcode';
  if (paymentMethod !== 'qris_barcode') {
    res.status(400).json({ error: 'Pembayaran hanya tersedia melalui Barcode QRIS resmi CuanRapi.' });
    return;
  }

  // Always enforce authoritative server-side price (reject mismatched client amount if provided)
  const expectedAmount = PACKAGE_PRICES_IDR[selectedPlan];
  if (req.body?.amount !== undefined && req.body?.amount !== null && req.body?.amount !== '') {
    const submittedAmount = parsePositiveIntAmount(req.body.amount);
    if (submittedAmount !== expectedAmount) {
      res.status(400).json({
        error: `Nominal pembayaran tidak sesuai untuk ${PLAN_LABELS_ID[selectedPlan]} (seharusnya Rp ${expectedAmount.toLocaleString('id-ID')}).`,
      });
      return;
    }
  }

  const nowIso = new Date().toISOString();
  const previousPlan = user.plan;
  const receiptId = `INV-${Date.now().toString().slice(-6)}-${crypto.randomInt(10, 99)}`;

  // Persist updated package details on user record
  user.plan = selectedPlan;
  user.paymentStatus = 'active';
  user.paymentMethod = 'qris_barcode';
  user.planActivatedAt = nowIso;
  user.lastPaymentAmount = expectedAmount;
  user.lastPaymentReceiptId = receiptId;

  const paymentLog: PaymentLogRecord = {
    id: crypto.randomUUID(),
    receiptId,
    userId: user.id,
    companyName: user.companyName,
    ownerName: user.ownerName,
    email: user.email,
    plan: selectedPlan,
    previousPlan,
    amount: expectedAmount,
    paymentMethod: 'qris_barcode',
    status: 'paid',
    activatedAt: nowIso,
  };
  db.paymentLogs.push(paymentLog);

  const sanitizedUser = sanitizeUser(user);

  // Issue a fresh self-contained signed token containing the newly activated package snapshot
  const updatedToken = signUserToken(user, auth.pwv);
  if (!db.sessions.some((s) => s.token === updatedToken)) {
    db.sessions.push({
      token: updatedToken,
      userId: user.id,
      createdAt: nowIso,
    });
  }

  // Record Founder activity log (atomically saves DB, broadcasts to Founder WS, and syncs Excel workbook)
  recordAuthActivity({
    userId: user.id,
    activityType: 'plan_activated',
    ownerName: user.ownerName,
    companyName: user.companyName,
    email: user.email,
    personalPhone: user.personalPhone,
    address: user.address,
    businessType: user.businessType,
    plan: selectedPlan,
    identifierUsed: receiptId,
    status: 'success',
    notes: `Aktivasi ${PLAN_LABELS_ID[selectedPlan]} (Rp ${expectedAmount.toLocaleString('id-ID')}) dari ${PLAN_LABELS_ID[previousPlan] || previousPlan} · Invoice ${receiptId}`,
    deviceLabel: getRequestDevice(req),
    ipAddress: getRequestIp(req),
  });

  // Sync updated profile across all logged-in devices & Founder console immediately
  broadcastToUserDevices(user.id, {
    type: 'sync:user-updated',
    user: sanitizedUser,
  });
  broadcastMonitorRefresh();

  res.json({
    ok: true,
    user: sanitizedUser,
    session: {
      token: updatedToken,
      userId: user.id,
      plan: selectedPlan,
      paymentStatus: user.paymentStatus,
      planActivatedAt: nowIso,
      updatedAt: nowIso,
    },
    receiptId,
    plan: selectedPlan,
    amount: expectedAmount,
    paymentLog,
  });
});

// Transactions: List
app.get('/api/transactions', (req, res) => {
  const user = getAuthUser(req);
  if (!user) {
    res.status(401).json({ error: 'Silakan login terlebih dahulu.' });
    return;
  }
  const items = db.transactions
    .filter((t) => t.userId === user.id)
    .sort((a, b) => b.date.localeCompare(a.date) || b.createdAt.localeCompare(a.createdAt));
  res.json({ transactions: items });
});

const VALID_TX_CATEGORIES: TransactionCategory[] = [
  'revenue',
  'cogs',
  'expense',
  'asset',
  'liability',
  'equity',
  'drawing',
];

function isValidIsoDate(val: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(val);
}

function parsePositiveIntAmount(raw: unknown): number {
  if (typeof raw === 'number') {
    return Number.isFinite(raw) ? Math.round(raw) : 0;
  }
  const str = String(raw ?? '').trim();
  if (!str) return 0;
  const digitsOnly = str.replace(/\D/g, '');
  if (!digitsOnly) return 0;
  const parsed = Number(digitsOnly);
  return Number.isFinite(parsed) ? Math.round(parsed) : 0;
}

// Transactions: Create
app.post('/api/transactions', (req, res) => {
  const user = getAuthUser(req);
  if (!user) {
    res.status(401).json({ error: 'Silakan login terlebih dahulu.' });
    return;
  }

  const {
    date,
    presetKey,
    description,
    category,
    debitAccount,
    creditAccount,
    amount,
    paymentMethod,
    notes,
  } = req.body ?? {};

  const cleanDate = String(date || '').trim();
  const cleanDesc = String(description || '').trim();
  const cleanDebit = String(debitAccount || '').trim();
  const cleanCredit = String(creditAccount || '').trim();
  const numAmount = parsePositiveIntAmount(amount);
  const validCategory = VALID_TX_CATEGORIES.includes(category) ? (category as TransactionCategory) : null;
  const validMethod: Transaction['paymentMethod'] =
    paymentMethod === 'bank' || paymentMethod === 'credit' ? paymentMethod : 'cash';

  if (
    !isValidIsoDate(cleanDate) ||
    !cleanDesc ||
    !validCategory ||
    !cleanDebit ||
    !cleanCredit ||
    cleanDebit === cleanCredit ||
    !Number.isFinite(numAmount) ||
    numAmount <= 0
  ) {
    res.status(400).json({
      error:
        'Data transaksi tidak valid. Pastikan tanggal (YYYY-MM-DD), keterangan, akun debit/kredit berbeda, dan nominal lebih dari 0.',
    });
    return;
  }

  const newTx: Transaction = {
    id: crypto.randomUUID(),
    userId: user.id,
    date: cleanDate,
    presetKey: String(presetKey || 'custom'),
    description: cleanDesc,
    category: validCategory,
    debitAccount: cleanDebit,
    creditAccount: cleanCredit,
    amount: numAmount,
    paymentMethod: validMethod,
    notes: notes ? String(notes).trim() : undefined,
    createdAt: new Date().toISOString(),
  };

  db.transactions.push(newTx);
  saveDb();
  broadcastToUserDevices(user.id, {
    type: 'sync:tx-created',
    transaction: newTx,
  });
  broadcastMonitorRefresh();
  res.status(201).json({ transaction: newTx });
});

// Transactions: Update existing transaction
app.patch('/api/transactions/:id', (req, res) => {
  const user = getAuthUser(req);
  if (!user) {
    res.status(401).json({ error: 'Silakan login terlebih dahulu.' });
    return;
  }

  const existing = db.transactions.find(
    (t) => t.id === req.params.id && t.userId === user.id
  );
  if (!existing) {
    res.status(404).json({ error: 'Transaksi tidak ditemukan.' });
    return;
  }

  const {
    date,
    presetKey,
    description,
    category,
    debitAccount,
    creditAccount,
    amount,
    paymentMethod,
    notes,
  } = req.body ?? {};

  const nextDate = date !== undefined ? String(date).trim() : existing.date;
  const nextDesc = description !== undefined ? String(description).trim() : existing.description;
  const nextDebit = debitAccount !== undefined ? String(debitAccount).trim() : existing.debitAccount;
  const nextCredit =
    creditAccount !== undefined ? String(creditAccount).trim() : existing.creditAccount;
  const nextAmount = amount !== undefined ? parsePositiveIntAmount(amount) : existing.amount;
  const nextCategory =
    category !== undefined
      ? VALID_TX_CATEGORIES.includes(category)
        ? (category as TransactionCategory)
        : null
      : existing.category;
  const nextMethod: Transaction['paymentMethod'] =
    paymentMethod === 'bank' || paymentMethod === 'credit' || paymentMethod === 'cash'
      ? paymentMethod
      : existing.paymentMethod;

  if (
    !isValidIsoDate(nextDate) ||
    !nextDesc ||
    !nextCategory ||
    !nextDebit ||
    !nextCredit ||
    nextDebit === nextCredit ||
    !Number.isFinite(nextAmount) ||
    nextAmount <= 0
  ) {
    res.status(400).json({
      error: 'Perubahan transaksi tidak valid. Periksa tanggal, akun, dan nominal > 0.',
    });
    return;
  }

  existing.date = nextDate;
  if (presetKey !== undefined) existing.presetKey = String(presetKey);
  existing.description = nextDesc;
  existing.category = nextCategory;
  existing.debitAccount = nextDebit;
  existing.creditAccount = nextCredit;
  existing.amount = nextAmount;
  existing.paymentMethod = nextMethod;
  existing.notes = notes !== undefined ? String(notes).trim() || undefined : existing.notes;

  saveDb();
  broadcastToUserDevices(user.id, {
    type: 'sync:tx-updated',
    transaction: existing,
  });
  broadcastMonitorRefresh();
  res.json({ transaction: existing });
});

// Transactions: Delete
app.delete('/api/transactions/:id', (req, res) => {
  const user = getAuthUser(req);
  if (!user) {
    res.status(401).json({ error: 'Silakan login terlebih dahulu.' });
    return;
  }
  const before = db.transactions.length;
  db.transactions = db.transactions.filter((t) => !(t.id === req.params.id && t.userId === user.id));
  if (db.transactions.length !== before) {
    saveDb();
    broadcastToUserDevices(user.id, {
      type: 'sync:tx-deleted',
      transactionId: req.params.id,
    });
    broadcastMonitorRefresh();
  }
  res.json({ ok: true });
});

// Bookkeeping: Get & Save Period-End Adjustments (Depreciation & Accrued Expenses)
app.get('/api/bookkeeping/adjustments', (req, res) => {
  const user = getAuthUser(req);
  if (!user) {
    res.status(401).json({ error: 'Silakan login terlebih dahulu.' });
    return;
  }
  const adj = db.adjustments[user.id] ?? { depreciation: 0, accruedExpense: 0 };
  res.json({ adjustments: adj });
});

app.put('/api/bookkeeping/adjustments', (req, res) => {
  const user = getAuthUser(req);
  if (!user) {
    res.status(401).json({ error: 'Silakan login terlebih dahulu.' });
    return;
  }
  const dep = Math.max(0, Math.round(Number(req.body?.depreciation) || 0));
  const acc = Math.max(0, Math.round(Number(req.body?.accruedExpense) || 0));
  const updated: BookkeepingAdjustments = {
    depreciation: dep,
    accruedExpense: acc,
    updatedAt: new Date().toISOString(),
  };
  db.adjustments[user.id] = updated;
  saveDb();
  broadcastToUserDevices(user.id, {
    type: 'sync:adjustments-updated',
    adjustments: updated,
  });
  res.json({ adjustments: updated });
});

// Consultations: Get appointments & messages for room (Paket Sedang up to 5x calls & Paket Lengkap unlimited)
app.get('/api/consultations', (req, res) => {
  const user = getAuthUser(req);
  if (!user) {
    res.status(401).json({ error: 'Silakan login terlebih dahulu.' });
    return;
  }

  const isConsultantMode = req.query.mode === 'consultant';
  const quota = getConsultationQuota(user);
  if (!isConsultantMode && user.plan !== 'lengkap' && user.plan !== 'sedang') {
    res.status(403).json({
      error: quota.reason,
      code: quota.code,
      quota,
    });
    return;
  }

  const roomId = typeof req.query.roomId === 'string' && req.query.roomId ? req.query.roomId : `room-${user.id}`;

  const appointments = isConsultantMode
    ? db.appointments
    : db.appointments.filter((a) => a.userId === user.id);

  const messages = db.messages.filter((m) => m.roomId === roomId);

  res.json({
    roomId,
    quota,
    appointments: [...appointments].sort((a, b) => a.date.localeCompare(b.date) || a.time.localeCompare(b.time)),
    messages,
  });
});

// Consultations: Create appointment (Paket Sedang <= 5x calls & Paket Lengkap unlimited)
app.post('/api/consultations/appointments', (req, res) => {
  const user = getAuthUser(req);
  if (!user) {
    res.status(401).json({ error: 'Silakan login terlebih dahulu.' });
    return;
  }

  const quota = getConsultationQuota(user);
  if (!quota.eligible) {
    res.status(403).json({
      error: quota.reason,
      code: quota.code,
      quota,
    });
    return;
  }

  const { date, time, topic, consultantName, roomId } = req.body ?? {};
  if (!date || !time || !topic) {
    res.status(400).json({ error: 'Tanggal, waktu, dan topik konsultasi wajib diisi.' });
    return;
  }

  const newApp: Appointment = {
    id: crypto.randomUUID(),
    userId: user.id,
    companyName: user.companyName,
    ownerName: user.ownerName,
    date: String(date),
    time: String(time),
    topic: String(topic).trim(),
    consultantName: String(consultantName || 'M. Jafar Armansyah'),
    status: 'requested',
    roomId: roomId || `room-${user.id}`,
    createdAt: new Date().toISOString(),
  };

  db.appointments.push(newApp);
  saveDb();

  broadcastToUserDevices(user.id, {
    type: 'appointment:updated',
    appointment: newApp,
  });
  broadcastToRoom(newApp.roomId, {
    type: 'appointment:updated',
    appointment: newApp,
  });
  broadcastMonitorEvent({
    type: 'appointment:created',
    appointment: newApp,
  });
  broadcastMonitorRefresh();

  res.status(201).json({ appointment: newApp });
});

// Consultations: Update appointment status (confirm / complete)
app.patch('/api/consultations/appointments/:id', (req, res) => {
  const user = getAuthUser(req);
  if (!user) {
    res.status(401).json({ error: 'Silakan login terlebih dahulu.' });
    return;
  }

  if (user.plan !== 'lengkap' && user.plan !== 'sedang') {
    res.status(403).json({
      error: 'Hanya pengguna Paket Sedang atau Paket Lengkap yang dapat mengakses janji temu.',
    });
    return;
  }

  const { status, consultantName } = req.body ?? {};
  const appointment = db.appointments.find((a) => a.id === req.params.id);
  if (!appointment) {
    res.status(404).json({ error: 'Janji temu tidak ditemukan.' });
    return;
  }

  if (status === 'requested' || status === 'confirmed' || status === 'completed') {
    appointment.status = status;
  }
  if (consultantName) {
    appointment.consultantName = String(consultantName);
  }
  saveDb();

  broadcastToUserDevices(appointment.userId, {
    type: 'appointment:updated',
    appointment,
  });
  broadcastToRoom(appointment.roomId, {
    type: 'appointment:updated',
    appointment,
  });
  broadcastMonitorEvent({
    type: 'appointment:updated',
    appointment,
  });
  broadcastMonitorRefresh();

  res.json({ appointment });
});

// Founder Auth: Login (Name dropdown + Password)
app.post('/api/founder/login', (req, res) => {
  const { founderName, password } = req.body ?? {};
  const normalizedFounderName = String(founderName || '').trim();
  const matched =
    FOUNDER_ROSTER.find((f) => f.name === normalizedFounderName) ||
    FOUNDER_ROSTER.find((f) => f.name.toLowerCase() === normalizedFounderName.toLowerCase());
  if (!matched) {
    res.status(400).json({ error: 'Pilih nama founder resmi yang terdaftar.' });
    return;
  }
  if (!password || !verifyFounderPasscode(String(password))) {
    res.status(401).json({ error: 'Password Founder tidak sesuai.' });
    return;
  }
  const token = signFounderToken(matched.name, matched.roleTitle);
  const record: FounderSessionRecord = {
    token,
    founderName: matched.name,
    roleTitle: matched.roleTitle,
    createdAt: new Date().toISOString(),
  };
  db.founderSessions.push(record);
  saveDb();
  res.json({
    token,
    founderName: record.founderName,
    roleTitle: record.roleTitle,
  });
});

// Founder Auth: Me
app.get('/api/founder/me', (req, res) => {
  const founder = getAuthFounder(req);
  if (!founder) {
    res.status(401).json({ error: 'Sesi Founder tidak valid.' });
    return;
  }
  res.json({
    founderName: founder.founderName,
    roleTitle: founder.roleTitle,
  });
});

// Founder Auth: Logout
app.post('/api/founder/logout', (req, res) => {
  const authHeader = req.headers.authorization;
  if (authHeader?.startsWith('Bearer ')) {
    const token = authHeader.slice(7).trim();
    revokeTokenPersisted(token);
    db.founderSessions = db.founderSessions.filter((s) => s.token !== token);
    saveDb();
  }
  res.json({ ok: true });
});

// Safety: Report or Block in Call Room
app.post('/api/safety/report', (req, res) => {
  const { roomId, reporterName, targetName, reason, actionType } = req.body ?? {};
  if (!roomId || !reason) {
    res.status(400).json({ error: 'Alasan pelaporan wajib diisi.' });
    return;
  }
  const report: SafetyReport = {
    id: crypto.randomUUID(),
    roomId: String(roomId),
    reporterName: String(reporterName || 'Peserta'),
    targetName: String(targetName || 'Lawan Bicara'),
    reason: String(reason).trim(),
    actionType: actionType === 'block' ? 'block' : 'report',
    createdAt: new Date().toISOString(),
  };
  db.safetyReports.push(report);
  saveDb();
  res.status(201).json({ ok: true, report });
});

// Founder Portal: Overview statistics, registered MSME directory, appointments & live room monitoring
app.get('/api/founder/overview', (req, res) => {
  const founder = getAuthFounder(req);
  if (!founder) {
    res.status(401).json({ error: 'Silakan login sebagai Founder terlebih dahulu.' });
    return;
  }
  const totalUsers = db.users.length;
  const payingCustomersCount = db.users.filter(
    (u) => u.paymentStatus === 'active' || u.plan !== 'trial'
  ).length;
  const trialUsersCount = totalUsers - payingCustomersCount;

  const planOrder: SubscriptionPlanId[] = ['trial', 'murah', 'sedang', 'lengkap'];
  const planBreakdown: PlanBreakdownItem[] = planOrder.map((plan) => {
    const count = db.users.filter((u) => u.plan === plan).length;
    return {
      plan,
      count,
      percentage: totalUsers > 0 ? Math.round((count / totalUsers) * 100) : 0,
    };
  });

  const typeCounts = new Map<string, number>();
  for (const u of db.users) {
    const key = u.businessType || 'Lainnya';
    typeCounts.set(key, (typeCounts.get(key) ?? 0) + 1);
  }
  const businessTypeBreakdown: BusinessTypeStat[] = Array.from(typeCounts.entries())
    .map(([businessType, count]) => ({
      businessType,
      count,
      percentage: totalUsers > 0 ? Math.round((count / totalUsers) * 100) : 0,
    }))
    .sort((a, b) => b.count - a.count);

  const txCountByUser = new Map<string, number>();
  const txVolByUser = new Map<string, number>();
  let totalCashFlowVolume = 0;
  for (const tx of db.transactions) {
    txCountByUser.set(tx.userId, (txCountByUser.get(tx.userId) ?? 0) + 1);
    txVolByUser.set(tx.userId, (txVolByUser.get(tx.userId) ?? 0) + tx.amount);
    totalCashFlowVolume += tx.amount;
  }

  const appCountByUser = new Map<string, number>();
  for (const appItem of db.appointments) {
    appCountByUser.set(appItem.userId, (appCountByUser.get(appItem.userId) ?? 0) + 1);
  }

  const allPeers = Array.from(clients.values());
  const deviceCountByUser = new Map<string, number>();
  for (const dev of userDeviceSockets.values()) {
    deviceCountByUser.set(dev.userId, (deviceCountByUser.get(dev.userId) ?? 0) + 1);
  }

  const businesses: RegisteredBusinessSummary[] = db.users
    .map((u) => {
      const roomId = `room-${u.id}`;
      const roomPeers = allPeers.filter((p) => p.roomId === roomId);
      const userDevices = deviceCountByUser.get(u.id) ?? 0;
      const connectedDeviceCount = Math.max(
        userDevices,
        roomPeers.filter((p) => p.role === 'client').length
      );
      return {
        id: u.id,
        companyName: u.companyName,
        ownerName: u.ownerName,
        businessType: u.businessType,
        plan: u.plan,
        paymentStatus: u.paymentStatus,
        transactionCount: txCountByUser.get(u.id) ?? 0,
        totalVolume: txVolByUser.get(u.id) ?? 0,
        appointmentCount: appCountByUser.get(u.id) ?? 0,
        roomId,
        isOnline: roomPeers.length > 0 || userDevices > 0,
        inCall: roomPeers.some((p) => p.inCall),
        connectedDeviceCount,
        consultCallsUsed: u.consultCallsUsed ?? 0,
        consultCallLimit: u.plan === 'sedang' ? SEDANG_CONSULT_CALL_LIMIT : null,
        loginCount: u.loginCount ?? 0,
        lastLoginAt: u.lastLoginAt,
        planActivatedAt: u.planActivatedAt,
        createdAt: u.createdAt,
      };
    })
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));

  const sortedAppointments = [...db.appointments].sort((a, b) => {
    const rank = (s: Appointment['status']) =>
      s === 'requested' ? 0 : s === 'confirmed' ? 1 : s === 'completed' ? 2 : 3;
    return (
      rank(a.status) - rank(b.status) ||
      b.createdAt.localeCompare(a.createdAt) ||
      a.date.localeCompare(b.date) ||
      a.time.localeCompare(b.time)
    );
  });

  // Collect all known consultation rooms from users, appointments, messages, and live WS peers
  const roomIds = new Set<string>();
  for (const u of db.users) roomIds.add(`room-${u.id}`);
  for (const a of db.appointments) roomIds.add(a.roomId);
  for (const m of db.messages) roomIds.add(m.roomId);
  for (const p of allPeers) roomIds.add(p.roomId);

  const liveRooms: LiveRoomMonitor[] = Array.from(roomIds)
    .map((roomId) => {
      const matchingUser = db.users.find((u) => `room-${u.id}` === roomId);
      const matchingApp = db.appointments.find((a) => a.roomId === roomId);
      const peers = allPeers
        .filter((p) => p.roomId === roomId)
        .map((p) => ({
          peerId: p.peerId,
          role: p.role,
          name: p.name,
          inCall: p.inCall,
          camActive: p.camActive,
          micActive: p.micActive,
          roleLabel: p.roleLabel,
        }));
      const roomMsgs = db.messages.filter((m) => m.roomId === roomId);
      return {
        roomId,
        companyName: matchingUser?.companyName || matchingApp?.companyName || roomId,
        ownerName: matchingUser?.ownerName || matchingApp?.ownerName || 'UMKM Terdaftar',
        plan: matchingUser?.plan,
        consultCallsUsed: matchingUser?.consultCallsUsed ?? 0,
        consultCallLimit: matchingUser?.plan === 'sedang' ? SEDANG_CONSULT_CALL_LIMIT : null,
        peers,
        inCallCount: peers.filter((p) => p.inCall).length,
        messageCount: roomMsgs.length,
        lastMessage: roomMsgs.length > 0 ? roomMsgs[roomMsgs.length - 1] : undefined,
      };
    })
    .sort((a, b) => {
      if (b.inCallCount !== a.inCallCount) return b.inCallCount - a.inCallCount;
      if (b.peers.length !== a.peers.length) return b.peers.length - a.peers.length;
      return b.messageCount - a.messageCount;
    });

  const sortedAuthActivities = [...db.authActivities]
    .sort((a, b) => b.timestamp.localeCompare(a.timestamp))
    .slice(0, 250);

  const payload: FounderOverviewResponse = {
    stats: {
      totalUsers,
      payingCustomersCount,
      trialUsersCount,
      totalTransactions: db.transactions.length,
      totalCashFlowVolume,
      totalAppointments: db.appointments.length,
      pendingAppointments: db.appointments.filter((a) => a.status === 'requested').length,
      confirmedAppointments: db.appointments.filter((a) => a.status === 'confirmed').length,
      completedAppointments: db.appointments.filter((a) => a.status === 'completed').length,
      onlineUsersCount: allPeers.length + userDeviceSockets.size,
      activeCallRoomsCount: liveRooms.filter((r) => r.inCallCount > 0).length,
      connectedDevicesCount: userDeviceSockets.size,
      connectedFoundersCount: monitorSockets.size,
    },
    planBreakdown,
    businessTypeBreakdown,
    businesses,
    appointments: sortedAppointments,
    liveRooms,
    authActivities: sortedAuthActivities,
    lastExcelSyncAt,
  };

  res.json(payload);
});

// Founder Portal: Saved Registration & Login Activity Log
app.get('/api/founder/auth-activities', (req, res) => {
  const founder = getAuthFounder(req);
  if (!founder) {
    res.status(401).json({ error: 'Silakan login sebagai Founder terlebih dahulu.' });
    return;
  }
  const activities = [...db.authActivities].sort((a, b) =>
    b.timestamp.localeCompare(a.timestamp)
  );
  res.json({ activities, lastExcelSyncAt });
});

// Founder Portal: Export Account Biodata & Register/Login Activities as Excel (.xlsx)
app.get('/api/founder/export-accounts-excel', async (req, res) => {
  const founder = getAuthFounder(req);
  if (!founder) {
    res.status(401).json({ error: 'Silakan login sebagai Founder terlebih dahulu.' });
    return;
  }
  const buffer = await buildAccountsExcelBuffer();
  await syncAccountsExcelWorkbook(buffer);
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.setHeader(
    'Content-Type',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  );
  res.setHeader(
    'Content-Disposition',
    'attachment; filename="CuanRapi-Biodata-Akun-Aktivitas.xlsx"'
  );
  res.send(buffer);
});

// Founder Portal: ACC / Confirm / Complete appointment directly from Founder console
app.patch('/api/founder/appointments/:id', (req, res) => {
  const founder = getAuthFounder(req);
  if (!founder) {
    res.status(401).json({ error: 'Silakan login sebagai Founder terlebih dahulu.' });
    return;
  }

  const { status, consultantName } = req.body ?? {};
  const appointment = db.appointments.find((a) => a.id === req.params.id);
  if (!appointment) {
    res.status(404).json({ error: 'Janji temu tidak ditemukan.' });
    return;
  }

  if (
    status === 'requested' ||
    status === 'confirmed' ||
    status === 'completed' ||
    status === 'rejected'
  ) {
    appointment.status = status;
  }
  if (consultantName) {
    appointment.consultantName = String(consultantName).trim();
  }
  saveDb();

  broadcastToUserDevices(appointment.userId, {
    type: 'appointment:updated',
    appointment,
  });
  broadcastToRoom(appointment.roomId, {
    type: 'appointment:updated',
    appointment,
  });
  broadcastMonitorEvent({
    type: 'appointment:updated',
    appointment,
  });
  broadcastMonitorRefresh();

  res.json({ appointment });
});

// Founder Portal: Inspect room messages & active peers for monitoring & calling
app.get('/api/founder/rooms/:roomId', (req, res) => {
  const founder = getAuthFounder(req);
  if (!founder) {
    res.status(401).json({ error: 'Silakan login sebagai Founder terlebih dahulu.' });
    return;
  }

  const roomId = req.params.roomId;
  const messages = db.messages.filter((m) => m.roomId === roomId);
  const appointments = db.appointments
    .filter((a) => a.roomId === roomId)
    .sort((a, b) => a.date.localeCompare(b.date) || a.time.localeCompare(b.time));
  const peers = Array.from(clients.values())
    .filter((c) => c.roomId === roomId)
    .map((c) => ({
      peerId: c.peerId,
      role: c.role,
      name: c.name,
      inCall: c.inCall,
      camActive: c.camActive,
      micActive: c.micActive,
      roleLabel: c.roleLabel,
    }));

  res.json({ roomId, messages, appointments, peers });
});

// Gemini AI: Generate Quiz for Business Module
app.post('/api/ai/quiz', async (req, res) => {
  const ai = createServerGeminiClient();
  if (!ai) {
    res.status(503).json({
      error: 'Gemini API key belum dikonfigurasi pada Secrets server.',
    });
    return;
  }

  const { moduleTitle, moduleSummary, sectionsText, language, difficulty } = req.body ?? {};
  if (!moduleTitle) {
    res.status(400).json({ error: 'Data materi tidak lengkap.' });
    return;
  }

  const langLabel =
    language === 'en'
      ? 'English'
      : language === 'zh'
      ? 'Mandarin Chinese (Simplified Chinese)'
      : 'Bahasa Indonesia';

  const difficultyGuide =
    difficulty === 'hard'
      ? 'Challenging analytical & scenario-based MSME case questions'
      : difficulty === 'easy'
      ? 'Foundational definition & concept check questions'
      : 'Practical intermediate MSME application & calculation questions';

  try {
    const prompt = `Generate 5 engaging interactive quiz-game multiple-choice questions in ${langLabel} for MSME (UMKM) business learners based strictly on this module:
Title: ${moduleTitle}
Difficulty Level: ${difficultyGuide}
Summary: ${moduleSummary || ''}
Sub-materials & Examples:
${sectionsText || ''}

Each question must be concise and game-ready with 4 plausible options, 1 correct index (0-3), and a crisp educational explanation.`;

    const response = await ai.models.generateContent({
      model: 'gemini-2.5-flash',
      contents: prompt,
      config: {
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              question: { type: Type.STRING },
              options: {
                type: Type.ARRAY,
                items: { type: Type.STRING },
              },
              correctIndex: { type: Type.INTEGER },
              explanation: { type: Type.STRING },
            },
            required: ['question', 'options', 'correctIndex', 'explanation'],
          },
        },
      },
    });

    const parsed = JSON.parse((response.text ?? '[]').trim());
    res.json({ questions: parsed });
  } catch (err: unknown) {
    const gErr = classifyGeminiError(err);
    console.error('Gemini Quiz Error:', err);
    res.status(gErr.status).json({ error: gErr.message });
  }
});

async function handleTutorSseStream(req: express.Request, res: express.Response) {
  const {
    message,
    history,
    language,
    moduleTitle,
    moduleSummary,
    activeTopic,
    activeQuiz,
    generatedQuestionsContext,
  } = req.body ?? {};

  const cleanMessage = String(message || '').trim();
  if (!cleanMessage) {
    res.status(400).json({ error: 'Pesan tidak boleh kosong.' });
    return;
  }

  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();

  if (!isGeminiConfigured()) {
    res.write(`data: ${JSON.stringify({ mode: 'preview-fallback' })}\n\n`);
    res.write('data: [DONE]\n\n');
    res.end();
    return;
  }

  const abortController = new AbortController();
  req.on('close', () => {
    abortController.abort();
  });

  res.write(`data: ${JSON.stringify({ mode: 'gemini-live' })}\n\n`);

  try {
    const normalizedLang =
      language === 'en' || language === 'zh' ? language : 'id';

    for await (const chunk of streamGeminiTutorReply(
      {
        message: cleanMessage,
        history: Array.isArray(history) ? history : [],
        language: normalizedLang,
        moduleTitle: String(moduleTitle || activeTopic || ''),
        moduleSummary: moduleSummary ? String(moduleSummary) : undefined,
        activeQuiz: activeQuiz ?? undefined,
        generatedQuestionsContext: generatedQuestionsContext
          ? String(generatedQuestionsContext)
          : undefined,
      },
      abortController.signal
    )) {
      if (abortController.signal.aborted) break;
      res.write(`data: ${JSON.stringify({ chunk })}\n\n`);
    }

    if (!abortController.signal.aborted) {
      res.write(`data: ${JSON.stringify({ done: true })}\n\n`);
      res.write('data: [DONE]\n\n');
      res.end();
    }
  } catch (err: unknown) {
    if (abortController.signal.aborted) return;
    const gErr = classifyGeminiError(err);
    console.error('Gemini Streaming Error:', err);
    res.write(`data: ${JSON.stringify({ error: gErr.message, code: gErr.code })}\n\n`);
    res.write('data: [DONE]\n\n');
    res.end();
  }
}

// Gemini AI: Real-Time Streaming Chat Endpoints (Module Assistant & Study Studio)
app.post('/api/ai/chat/stream', handleTutorSseStream);
app.post('/api/ai/study-chat/stream', handleTutorSseStream);

// Gemini AI: Business Learning Tutor Chat (Non-streaming fallback)
app.post('/api/ai/chat', async (req, res) => {
  const { moduleTitle, moduleSummary, language, message, history } = req.body ?? {};
  if (!message) {
    res.status(400).json({ error: 'Pesan tidak boleh kosong.' });
    return;
  }

  const langLabel =
    language === 'en'
      ? 'English'
      : language === 'zh'
      ? 'Mandarin Chinese (Simplified)'
      : 'Bahasa Indonesia';

  const contextHistory = Array.isArray(history)
    ? history
        .slice(-8)
        .map((m: { role: string; text: string }) => `${m.role === 'user' ? 'User' : 'Tutor'}: ${m.text}`)
        .join('\n')
    : '';

  try {
    const promptText = `${contextHistory ? `Previous conversation:\n${contextHistory}\n\n` : ''}User question: ${message}`;
    const systemInstruction = `You are CuanRapi's dedicated MSME (UMKM) business & finance learning assistant.
Answer strictly in ${langLabel}.
Current learning topic: "${moduleTitle}" (${moduleSummary || ''}).
Give clear, structured, actionable, friendly explanations tailored to small business owners and students studying this topic. Keep answers concise (2-4 short paragraphs or bullet points).`;

    const reply = await tanyaGemini(promptText, systemInstruction);
    res.json({ reply });
  } catch (err: unknown) {
    const gErr = classifyGeminiError(err);
    console.error('Gemini Chat Error:', err);
    res.status(gErr.status).json({ error: gErr.message, code: gErr.code });
  }
});

// Gemini AI: Generator Soal Otomatis (Structured JSON Output)
app.post('/api/ai/generate-questions', async (req, res) => {
  const ai = createServerGeminiClient();
  if (!ai) {
    res.status(503).json({
      error:
        'Layanan Gemini AI belum aktif karena GEMINI_API_KEY belum diatur di panel Settings > Secrets.',
    });
    return;
  }

  const { topic, count, difficulty, questionType } = req.body ?? {};
  const cleanTopic = String(topic || '').trim();
  if (!cleanTopic) {
    res.status(400).json({ error: 'Silakan masukkan topik atau materi terlebih dahulu.' });
    return;
  }

  const allowedCounts = [3, 5, 10];
  const questionCount = allowedCounts.includes(Number(count)) ? Number(count) : 5;

  const difficultyMap: Record<string, string> = {
    mudah: 'Mudah (konsep dasar, definisi inti, dan pemahaman awal yang jelas)',
    menengah: 'Menengah (penerapan konsep, analisis hubungan antar variabel, dan perhitungan praktis)',
    sulit: 'Sulit (analisis mendalam, sintesis multi-konsep, dan pemecahan masalah kompleks)',
  };
  const difficultyDesc = difficultyMap[String(difficulty)] ?? difficultyMap.menengah;

  const typeKey =
    questionType === 'isian_singkat' || questionType === 'studi_kasus'
      ? questionType
      : 'pilihan_ganda';

  const typeInstruction =
    typeKey === 'pilihan_ganda'
      ? 'Buat soal PILIHAN GANDA. Wajib isi "options" dengan tepat 4 pilihan jawaban yang masuk akal (tanpa awalan huruf "A.", "B.", dst. karena huruf opsi akan ditampilkan oleh antarmuka), dan isi "correctIndex" dengan angka 0, 1, 2, atau 3 sesuai indeks jawaban benar pada "options". Isi "answerKey" dengan teks jawaban yang benar.'
      : typeKey === 'isian_singkat'
      ? 'Buat soal ISIAN SINGKAT. Set "options" sebagai array kosong [], set "correctIndex" menjadi -1, dan isi "answerKey" dengan jawaban singkat yang tepat dan ringkas.'
      : 'Buat soal STUDI KASUS singkat yang realistis (konteks bisnis, UMKM, atau praktik dunia nyata sesuai topik). Set "options" sebagai array kosong [], set "correctIndex" menjadi -1, dan isi "answerKey" dengan ringkasan solusi ideal/poin utama jawaban.';

  try {
    const prompt = `Anda adalah pembuat soal profesional berbahasa Indonesia.
Buat tepat ${questionCount} soal berkualitas tinggi dalam Bahasa Indonesia berdasarkan ketentuan berikut:
- Topik / Materi: "${cleanTopic}"
- Tingkat Kesulitan: ${difficultyDesc}
- Tipe Soal: ${typeInstruction}

Aturan Wajib:
1. Gunakan Bahasa Indonesia yang baku, jelas, ramah pelajar/mahasiswa/pelaku UMKM, dan nyaman dibaca.
2. Untuk setiap soal, sertakan:
   - "id": nomor urut soal (1 sampai ${questionCount})
   - "question": teks pertanyaan yang jelas dan lengkap
   - "options": array string (4 item untuk pilihan ganda, atau [] untuk isian singkat / studi kasus)
   - "correctIndex": integer (0-3 untuk pilihan ganda, atau -1 untuk non-pilihan ganda)
   - "answerKey": kunci jawaban singkat & tegas
   - "steps": array berisi 2 hingga 4 langkah pembahasan ringkas ("Langkah 1: ...", "Langkah 2: ...", dst.) yang membantu pembelajar memahami cara mendapatkan jawabannya
   - "hint": 1 kalimat petunjuk singkat tanpa membocorkan jawaban langsung`;

    const response = await ai.models.generateContent({
      model: 'gemini-2.5-flash',
      contents: prompt,
      config: {
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              id: { type: Type.INTEGER },
              question: { type: Type.STRING },
              options: {
                type: Type.ARRAY,
                items: { type: Type.STRING },
              },
              correctIndex: { type: Type.INTEGER },
              answerKey: { type: Type.STRING },
              steps: {
                type: Type.ARRAY,
                items: { type: Type.STRING },
              },
              hint: { type: Type.STRING },
            },
            required: ['id', 'question', 'options', 'correctIndex', 'answerKey', 'steps'],
          },
        },
      },
    });

    const rawText = (response.text ?? '[]').trim();
    const parsed = JSON.parse(rawText);
    res.json({ questions: Array.isArray(parsed) ? parsed : [] });
  } catch (err: unknown) {
    console.error('Gemini Generate Questions Error:', err);
    const gErr = classifyGeminiError(err);
    res.status(gErr.status).json({ error: gErr.message });
  }
});

// Gemini AI: Asisten Belajar Chatbot (Non-streaming fallback)
app.post('/api/ai/study-chat', async (req, res) => {
  const { message, history, activeTopic, generatedQuestionsContext } = req.body ?? {};
  const cleanMessage = String(message || '').trim();
  if (!cleanMessage) {
    res.status(400).json({ error: 'Pesan pertanyaan tidak boleh kosong.' });
    return;
  }

  const recentHistory = Array.isArray(history)
    ? history
        .slice(-14)
        .map(
          (item: { role?: string; text?: string }) =>
            `${item.role === 'user' ? 'Pengguna' : 'Asisten Belajar'}: ${String(item.text || '')}`
        )
        .join('\n')
    : '';

  const contextSection = generatedQuestionsContext
    ? `\nBerikut adalah daftar soal yang baru saja di-generate oleh pengguna sebagai konteks diskusi:\n${String(
        generatedQuestionsContext
      ).slice(0, 5000)}\n`
    : '';

  const topicSection = activeTopic ? `Topik utama saat ini: "${String(activeTopic)}".\n` : '';

  try {
    const promptText = `${topicSection}${contextSection}${
      recentHistory ? `\nRiwayat Percakapan Sebelumnya:\n${recentHistory}\n\n` : '\n'
    }Pertanyaan Pengguna Sekarang: ${cleanMessage}`;
    const systemInstruction = `Anda adalah Asisten Belajar AI CuanRapi yang cerdas, ramah, sabar, dan terstruktur.
Selalu jawab dalam Bahasa Indonesia yang jelas, hangat, mudah dipahami, dan tertata rapi (gunakan poin-poin atau langkah bernomor bila menjelaskan konsep atau membahas soal).
Jika pengguna bertanya tentang soal yang baru di-generate (misalnya "bahas nomor 1", "mengapa opsi B salah", dll.), rujuk langsung ke konteks daftar soal yang diberikan dan jelaskan alasannya secara runtut tanpa bertele-tele.`;

    const reply = await tanyaGemini(promptText, systemInstruction);
    res.json({ reply });
  } catch (err: unknown) {
    console.error('Gemini Study Chat Error:', err);
    const gErr = classifyGeminiError(err);
    res.status(gErr.status).json({ error: gErr.message, code: gErr.code });
  }
});

// Create HTTP server & WebSocket Server for 2-way Consultation Chat & WebRTC Video Signaling
const server = createServer(app);
const wss = new WebSocketServer({ server, path: '/ws' });

interface ClientMeta {
  ws: WebSocket;
  roomId: string;
  peerId: string;
  role: 'client' | 'consultant';
  name: string;
  inCall: boolean;
  camActive: boolean;
  micActive: boolean;
  roleLabel: string;
}

interface UserDeviceMeta {
  ws: WebSocket;
  userId: string;
  deviceId: string;
  deviceLabel: string;
  connectedAt: string;
}

interface RoomSignalingOffer {
  sdp: unknown;
  fromPeerId: string;
  fromRole: 'client';
  fromName: string;
}

interface RoomSignalingAnswer {
  sdp: unknown;
  fromPeerId: string;
  fromRole: 'consultant';
  fromName: string;
}

interface RoomSignalingIce {
  candidate: unknown;
  fromPeerId: string;
  fromRole: 'client' | 'consultant';
  fromName: string;
}

interface RoomSignalingState {
  offer: RoomSignalingOffer | null;
  answer: RoomSignalingAnswer | null;
  callerIce: RoomSignalingIce[];
  calleeIce: RoomSignalingIce[];
}

const clients = new Map<WebSocket, ClientMeta>();
const monitorSockets = new Set<WebSocket>();
const userDeviceSockets = new Map<WebSocket, UserDeviceMeta>();
const countedCallSessions = new Set<string>();
const roomSignaling = new Map<string, RoomSignalingState>();

function getOrCreateRoomSignaling(roomId: string): RoomSignalingState {
  let entry = roomSignaling.get(roomId);
  if (!entry) {
    entry = { offer: null, answer: null, callerIce: [], calleeIce: [] };
    roomSignaling.set(roomId, entry);
  }
  return entry;
}

function clearRoomSignaling(roomId: string) {
  roomSignaling.delete(roomId);
}

function broadcastToUserDevices(userId: string, payload: unknown, excludeWs?: WebSocket) {
  const serialized = JSON.stringify(payload);
  for (const [sock, meta] of userDeviceSockets.entries()) {
    if (meta.userId === userId && sock !== excludeWs && sock.readyState === WebSocket.OPEN) {
      sock.send(serialized);
    }
  }
}

function broadcastMonitorEvent(payload: unknown) {
  const serialized = JSON.stringify(payload);
  for (const sock of monitorSockets) {
    if (sock.readyState === WebSocket.OPEN) {
      sock.send(serialized);
    }
  }
}

function broadcastMonitorRefresh() {
  broadcastMonitorEvent({
    type: 'monitor:refresh',
    connectedDevicesCount: userDeviceSockets.size,
    connectedFoundersCount: monitorSockets.size,
  });
}

function getClientRoomEligibility(roomId: string): { allowed: boolean; reason: string } {
  const roomUser = db.users.find((u) => `room-${u.id}` === roomId);
  if (!roomUser) return { allowed: true, reason: '' };
  if (roomUser.plan === 'lengkap' || roomUser.plan === 'sedang') {
    return { allowed: true, reason: '' };
  }
  const quota = getConsultationQuota(roomUser);
  return { allowed: false, reason: quota.reason };
}

function broadcastToRoom(roomId: string, payload: unknown, excludeWs?: WebSocket) {
  const serialized = JSON.stringify(payload);
  for (const [sock, meta] of clients.entries()) {
    if (meta.roomId === roomId && sock !== excludeWs && sock.readyState === WebSocket.OPEN) {
      sock.send(serialized);
    }
  }
}

function broadcastPresence(roomId: string) {
  const peers = Array.from(clients.values())
    .filter((c) => c.roomId === roomId)
    .map((c) => ({
      peerId: c.peerId,
      role: c.role,
      name: c.name,
      inCall: c.inCall,
      camActive: c.camActive,
      micActive: c.micActive,
      roleLabel: c.roleLabel,
    }));
  broadcastToRoom(roomId, { type: 'room:presence', peers });
}

wss.on('connection', (ws) => {
  ws.on('message', (raw) => {
    try {
      const data = JSON.parse(raw.toString());
      if (data.type === 'ping') {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'pong' }));
        }
        return;
      }

      if (data.type === 'session:subscribe') {
        const sessionToken = String(data.token || '').trim();
        const matchedUser = findUserByToken(sessionToken);
        if (!matchedUser) {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'sync:unauthorized' }));
          }
          return;
        }
        userDeviceSockets.set(ws, {
          ws,
          userId: matchedUser.id,
          deviceId: String(data.deviceId || crypto.randomUUID()),
          deviceLabel: String(data.deviceLabel || 'Web Device'),
          connectedAt: new Date().toISOString(),
        });
        const userTransactions = db.transactions
          .filter((t) => t.userId === matchedUser.id)
          .sort((a, b) => b.date.localeCompare(a.date) || b.createdAt.localeCompare(a.createdAt));
        const userAppointments = db.appointments
          .filter((a) => a.userId === matchedUser.id)
          .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
        const deviceCount = Array.from(userDeviceSockets.values()).filter(
          (d) => d.userId === matchedUser.id
        ).length;
        const userAdjustments = db.adjustments[matchedUser.id] ?? {
          depreciation: 0,
          accruedExpense: 0,
        };
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(
            JSON.stringify({
              type: 'sync:state',
              user: sanitizeUser(matchedUser),
              transactions: userTransactions,
              adjustments: userAdjustments,
              appointments: userAppointments,
              deviceCount,
            })
          );
        }
        broadcastMonitorRefresh();
        return;
      }

      if (data.type === 'monitor:subscribe') {
        const founderToken = String(data.token || '').trim();
        const founder = findFounderByToken(founderToken);
        if (!founder) {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'monitor:unauthorized' }));
          }
          return;
        }
        monitorSockets.add(ws);
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(
            JSON.stringify({
              type: 'monitor:refresh',
              connectedDevicesCount: userDeviceSockets.size,
              connectedFoundersCount: monitorSockets.size,
            })
          );
        }
        broadcastMonitorRefresh();
        return;
      }

      if (data.type === 'join') {
        const isConsultant = data.role === 'consultant';
        const targetRoomId = String(data.roomId || 'default');

        // Enforce consultation eligibility (Paket Sedang up to 5x calls, Paket Lengkap unlimited)
        if (!isConsultant) {
          const eligibility = getClientRoomEligibility(targetRoomId);
          if (!eligibility.allowed) {
            if (ws.readyState === WebSocket.OPEN) {
              ws.send(
                JSON.stringify({
                  type: 'room:access-denied',
                  reason: eligibility.reason,
                })
              );
            }
            return;
          }
        }

        const peerId = String(data.peerId || crypto.randomUUID());

        // Remove any stale socket from the same peerId before registering the fresh socket
        for (const [existingWs, existingMeta] of clients.entries()) {
          if (existingWs !== ws && existingMeta.peerId === peerId) {
            clients.delete(existingWs);
          }
        }

        const meta: ClientMeta = {
          ws,
          roomId: targetRoomId,
          peerId,
          role: isConsultant ? 'consultant' : 'client',
          name: String(data.name || 'Peserta'),
          inCall: false,
          camActive: typeof data.camActive === 'boolean' ? data.camActive : true,
          micActive: typeof data.micActive === 'boolean' ? data.micActive : true,
          roleLabel: String(
            data.roleLabel || (isConsultant ? 'Konsultan Founder' : 'Pengguna UMKM')
          ),
        };
        clients.set(ws, meta);
        broadcastPresence(meta.roomId);
        broadcastMonitorRefresh();
        return;
      }

      const sender = clients.get(ws);
      if (!sender) return;

      if (data.type === 'chat:send') {
        const text = String(data.text || '').trim();
        if (!text) return;
        const msg: ConsultMessage = {
          id: crypto.randomUUID(),
          roomId: sender.roomId,
          senderRole: sender.role,
          senderName: sender.name,
          text,
          timestamp: new Date().toISOString(),
        };
        db.messages.push(msg);
        saveDb();
        broadcastToRoom(sender.roomId, { type: 'chat:message', message: msg });
        broadcastMonitorRefresh();
        return;
      }

      if (data.type === 'webrtc:join-call') {
        if (sender.role === 'client') {
          const roomUser = db.users.find((u) => `room-${u.id}` === sender.roomId);
          if (roomUser) {
            const callSessionId = String(data.callSessionId || sender.peerId);
            const sessionKey = `${roomUser.id}:${callSessionId}`;
            const quota = getConsultationQuota(roomUser);

            if (roomUser.plan !== 'lengkap' && roomUser.plan !== 'sedang') {
              if (ws.readyState === WebSocket.OPEN) {
                ws.send(
                  JSON.stringify({
                    type: 'room:access-denied',
                    reason: quota.reason,
                  })
                );
              }
              return;
            }

            if (roomUser.plan === 'sedang' && !countedCallSessions.has(sessionKey)) {
              if (!quota.eligible) {
                if (ws.readyState === WebSocket.OPEN) {
                  ws.send(
                    JSON.stringify({
                      type: 'room:access-denied',
                      reason: quota.reason,
                    })
                  );
                }
                return;
              }
              countedCallSessions.add(sessionKey);
              roomUser.consultCallsUsed = (roomUser.consultCallsUsed ?? 0) + 1;
              saveDb();
              broadcastToUserDevices(roomUser.id, {
                type: 'sync:user-updated',
                user: sanitizeUser(roomUser),
              });
            }
          }
        }

        if (sender.role === 'client') {
          // Caller starting a fresh call session clears stale room signaling state
          clearRoomSignaling(sender.roomId);
        }

        sender.inCall = true;
        if (typeof data.camActive === 'boolean') sender.camActive = data.camActive;
        if (typeof data.micActive === 'boolean') sender.micActive = data.micActive;
        broadcastPresence(sender.roomId);
        broadcastMonitorRefresh();
        broadcastToRoom(
          sender.roomId,
          {
            type: 'webrtc:peer-joined',
            peerId: sender.peerId,
            role: sender.role,
            name: sender.name,
            camActive: sender.camActive,
            micActive: sender.micActive,
            roleLabel: sender.roleLabel,
          },
          ws
        );

        // Also inform the newly joined caller/callee about any peer already active in this room's call
        let activeClientInRoom = false;
        for (const [otherWs, otherMeta] of clients.entries()) {
          if (
            otherWs !== ws &&
            otherMeta.roomId === sender.roomId &&
            otherMeta.inCall &&
            ws.readyState === WebSocket.OPEN
          ) {
            if (otherMeta.role === 'client') activeClientInRoom = true;
            ws.send(
              JSON.stringify({
                type: 'webrtc:peer-joined',
                peerId: otherMeta.peerId,
                role: otherMeta.role,
                name: otherMeta.name,
                camActive: otherMeta.camActive,
                micActive: otherMeta.micActive,
                roleLabel: otherMeta.roleLabel,
              })
            );
          }
        }

        // Replay persisted offer + caller ICE candidates if consultant (callee) joins after client (caller)
        const sig = roomSignaling.get(sender.roomId);
        if (
          sig &&
          sender.role === 'consultant' &&
          activeClientInRoom &&
          sig.offer &&
          ws.readyState === WebSocket.OPEN
        ) {
          ws.send(
            JSON.stringify({
              type: 'webrtc:offer',
              sdp: sig.offer.sdp,
              fromPeerId: sig.offer.fromPeerId,
              fromRole: sig.offer.fromRole,
              fromName: sig.offer.fromName,
            })
          );
          for (const iceEntry of sig.callerIce) {
            ws.send(
              JSON.stringify({
                type: 'webrtc:ice',
                candidate: iceEntry.candidate,
                fromPeerId: iceEntry.fromPeerId,
                fromRole: iceEntry.fromRole,
                fromName: iceEntry.fromName,
              })
            );
          }
        }
        return;
      }

      if (data.type === 'webrtc:leave-call') {
        sender.inCall = false;
        clearRoomSignaling(sender.roomId);
        broadcastPresence(sender.roomId);
        broadcastMonitorRefresh();
        broadcastToRoom(
          sender.roomId,
          {
            type: 'webrtc:peer-left',
            peerId: sender.peerId,
            role: sender.role,
          },
          ws
        );
        return;
      }

      if (data.type === 'webrtc:media-state') {
        if (typeof data.camActive === 'boolean') sender.camActive = data.camActive;
        if (typeof data.micActive === 'boolean') sender.micActive = data.micActive;
        if (data.roleLabel) sender.roleLabel = String(data.roleLabel);
        broadcastPresence(sender.roomId);
        return;
      }

      // Role-enforced WebRTC signaling: User ('client') = Caller (Offer), Konsultan ('consultant') = Callee (Answer)
      if (data.type === 'webrtc:offer' && data.sdp) {
        if (sender.role !== 'client') {
          console.warn(
            `[Signaling] Blocked offer attempt from non-caller role=${sender.role} room=${sender.roomId}`
          );
          return;
        }
        const sig = getOrCreateRoomSignaling(sender.roomId);
        sig.offer = {
          sdp: data.sdp,
          fromPeerId: sender.peerId,
          fromRole: 'client',
          fromName: sender.name,
        };
        sig.answer = null;
        sig.calleeIce = [];
        sig.callerIce = [];

        broadcastToRoom(
          sender.roomId,
          {
            type: 'webrtc:offer',
            sdp: data.sdp,
            fromPeerId: sender.peerId,
            fromRole: sender.role,
            fromName: sender.name,
          },
          ws
        );
        return;
      }

      if (data.type === 'webrtc:answer' && data.sdp) {
        if (sender.role !== 'consultant') {
          console.warn(
            `[Signaling] Blocked answer attempt from non-callee role=${sender.role} room=${sender.roomId}`
          );
          return;
        }
        const sig = getOrCreateRoomSignaling(sender.roomId);
        sig.answer = {
          sdp: data.sdp,
          fromPeerId: sender.peerId,
          fromRole: 'consultant',
          fromName: sender.name,
        };

        broadcastToRoom(
          sender.roomId,
          {
            type: 'webrtc:answer',
            sdp: data.sdp,
            fromPeerId: sender.peerId,
            fromRole: sender.role,
            fromName: sender.name,
          },
          ws
        );
        return;
      }

      if (data.type === 'webrtc:ice' && data.candidate) {
        const sig = getOrCreateRoomSignaling(sender.roomId);
        const iceItem: RoomSignalingIce = {
          candidate: data.candidate,
          fromPeerId: sender.peerId,
          fromRole: sender.role,
          fromName: sender.name,
        };
        if (sender.role === 'client') {
          if (sig.callerIce.length < 120) sig.callerIce.push(iceItem);
        } else {
          if (sig.calleeIce.length < 120) sig.calleeIce.push(iceItem);
        }

        broadcastToRoom(
          sender.roomId,
          {
            type: 'webrtc:ice',
            candidate: data.candidate,
            fromPeerId: sender.peerId,
            fromRole: sender.role,
            fromName: sender.name,
          },
          ws
        );
        return;
      }

      if (data.type === 'webrtc:request-offer' || data.type === 'webrtc:request-ice-restart') {
        const sig = roomSignaling.get(sender.roomId);
        if (
          data.type === 'webrtc:request-offer' &&
          sender.role === 'consultant' &&
          sig?.offer &&
          ws.readyState === WebSocket.OPEN
        ) {
          ws.send(
            JSON.stringify({
              type: 'webrtc:offer',
              sdp: sig.offer.sdp,
              fromPeerId: sig.offer.fromPeerId,
              fromRole: sig.offer.fromRole,
              fromName: sig.offer.fromName,
            })
          );
          for (const iceEntry of sig.callerIce) {
            ws.send(
              JSON.stringify({
                type: 'webrtc:ice',
                candidate: iceEntry.candidate,
                fromPeerId: iceEntry.fromPeerId,
                fromRole: iceEntry.fromRole,
                fromName: iceEntry.fromName,
              })
            );
          }
          return;
        }

        broadcastToRoom(
          sender.roomId,
          {
            ...data,
            fromPeerId: sender.peerId,
            fromRole: sender.role,
            fromName: sender.name,
          },
          ws
        );
        return;
      }
    } catch (e) {
      console.error('WS message parse error:', e);
    }
  });

  ws.on('close', () => {
    const hadMonitor = monitorSockets.delete(ws);
    const hadUserDevice = userDeviceSockets.delete(ws);
    const meta = clients.get(ws);
    if (meta) {
      clients.delete(ws);
      if (meta.inCall) {
        clearRoomSignaling(meta.roomId);
        broadcastToRoom(meta.roomId, {
          type: 'webrtc:peer-left',
          peerId: meta.peerId,
          role: meta.role,
        });
      }
      broadcastPresence(meta.roomId);
      broadcastMonitorRefresh();
    } else if (hadMonitor || hadUserDevice) {
      broadcastMonitorRefresh();
    }
  });
});

async function startServer() {
  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`Cuanrapi server running on http://localhost:${PORT}`);
  });
}

if (!IS_VERCEL) {
  startServer();
}

export default app;
