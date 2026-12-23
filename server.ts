import 'dotenv/config';
import express, { Request, Response, NextFunction } from 'express';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { initializeApp, cert, getApps, type App, type ServiceAccount } from 'firebase-admin/app';
import { getAuth, type Auth } from 'firebase-admin/auth';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';
import { PRODUCTION_SECURITY_HEADERS } from './src/lib/securityHeaders';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const distDir = path.resolve(__dirname, 'dist');
const indexHtmlPath = path.join(distDir, 'index.html');

function resolvePort(): number {
  const portArg = process.argv.find((arg) => arg.startsWith('--port='));
  if (portArg) {
    const parsed = Number(portArg.slice('--port='.length));
    if (Number.isInteger(parsed) && parsed > 0 && parsed <= 65535) {
      return parsed;
    }
  }
  return Number(process.env.PORT) || 3000;
}

// ==========================================
// Firebase Admin SDK Initialization (Optional)
// ==========================================

interface FirebaseAppletConfig {
  projectId?: string;
  firestoreDatabaseId?: string;
}

let adminAuth: Auth | null = null;
let adminDb: Firestore | null = null;

function loadServiceAccountFromEnvOrFile(): ServiceAccount | null {
  const inlineJson = process.env.FIREBASE_SERVICE_ACCOUNT_JSON?.trim();
  if (inlineJson) {
    return JSON.parse(inlineJson) as ServiceAccount;
  }

  const envPath = process.env.GOOGLE_APPLICATION_CREDENTIALS?.trim();
  if (envPath) {
    const resolved = path.isAbsolute(envPath) ? envPath : path.resolve(__dirname, envPath);
    if (fs.existsSync(resolved)) {
      return JSON.parse(fs.readFileSync(resolved, 'utf8')) as ServiceAccount;
    }
  }

  // Search both ./local/ and project root for serviceAccountKey.json or *-firebase-adminsdk-*.json
  const searchDirs = [path.resolve(__dirname, 'local'), __dirname];
  for (const dir of searchDirs) {
    if (!fs.existsSync(dir)) continue;

    const defaultKeyPath = path.join(dir, 'serviceAccountKey.json');
    if (fs.existsSync(defaultKeyPath)) {
      return JSON.parse(fs.readFileSync(defaultKeyPath, 'utf8')) as ServiceAccount;
    }

    try {
      const entries = fs.readdirSync(dir);
      const keyFile = entries.find(
        (name) => name.includes('-firebase-adminsdk-') && name.endsWith('.json')
      );
      if (keyFile) {
        return JSON.parse(fs.readFileSync(path.join(dir, keyFile), 'utf8')) as ServiceAccount;
      }
    } catch {
      // Ignore directory read errors
    }
  }

  return null;
}

function initFirebaseAdmin(): void {
  try {
    const configPath = path.resolve(__dirname, 'firebase-applet-config.json');
    const appletConfig: FirebaseAppletConfig = fs.existsSync(configPath)
      ? (JSON.parse(fs.readFileSync(configPath, 'utf8')) as FirebaseAppletConfig)
      : {};

    const serviceAccount = loadServiceAccountFromEnvOrFile();
    if (!serviceAccount) {
      console.warn(
        '[Admin API] Firebase Admin credentials not found. Place serviceAccountKey.json in project root or set GOOGLE_APPLICATION_CREDENTIALS / FIREBASE_SERVICE_ACCOUNT_JSON to enable /api/admin/*.'
      );
      return;
    }

    const adminApp: App =
      getApps().length > 0
        ? getApps()[0]
        : initializeApp({
            credential: cert(serviceAccount),
            projectId: appletConfig.projectId || serviceAccount.projectId,
          });

    adminAuth = getAuth(adminApp);
    adminDb = appletConfig.firestoreDatabaseId
      ? getFirestore(adminApp, appletConfig.firestoreDatabaseId)
      : getFirestore(adminApp);

    console.log(
      `[Admin API] Firebase Admin SDK ready (project=${appletConfig.projectId || serviceAccount.projectId}, db=${appletConfig.firestoreDatabaseId || '(default)'})`
    );
  } catch (err) {
    console.error('[Admin API] Failed to initialize Firebase Admin SDK:', err);
    adminAuth = null;
    adminDb = null;
  }
}

initFirebaseAdmin();

const app = express();
const port = resolvePort();

// Hide Express server fingerprint
app.disable('x-powered-by');
app.set('trust proxy', 1);

// Enforce security headers & secure cookie defaults on every response
app.use((req: Request, res: Response, next: NextFunction) => {
  for (const [header, value] of Object.entries(PRODUCTION_SECURITY_HEADERS)) {
    res.setHeader(header, value);
  }

  const originalCookie = res.cookie.bind(res);
  res.cookie = ((name: string, value: unknown, options: express.CookieOptions = {}) => {
    const isHttps = req.secure || req.headers['x-forwarded-proto'] === 'https';
    return originalCookie(name, value, {
      httpOnly: true,
      sameSite: 'strict',
      secure: isHttps,
      ...options,
    });
  }) as typeof res.cookie;

  next();
});

// ==========================================
// Admin API Routes (/api/admin/*)
// ==========================================

app.use('/api', express.json({ limit: '16kb' }));
app.use('/api', (_req: Request, res: Response, next: NextFunction) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  res.setHeader('Pragma', 'no-cache');
  next();
});

async function requireAdmin(req: Request, res: Response, next: NextFunction): Promise<void> {
  if (!adminAuth || !adminDb) {
    res.status(503).json({
      error:
        '後端尚未設定 Firebase Admin 服務帳戶憑證。請從 Firebase Console 下載金鑰並存為 serviceAccountKey.json（或設定 GOOGLE_APPLICATION_CREDENTIALS / FIREBASE_SERVICE_ACCOUNT_JSON）。',
    });
    return;
  }

  const authHeader = req.headers.authorization || '';
  if (!authHeader.startsWith('Bearer ')) {
    res.status(401).json({ error: '缺少登入驗證權杖，請重新登入後再試' });
    return;
  }

  const idToken = authHeader.slice('Bearer '.length).trim();
  if (!idToken) {
    res.status(401).json({ error: '無效的登入驗證權杖' });
    return;
  }

  try {
    const decoded = await adminAuth.verifyIdToken(idToken, true);
    const userSnap = await adminDb.collection('users').doc(decoded.uid).get();
    const userData = userSnap.data();

    if (!userSnap.exists || userData?.role !== 'admin') {
      res.status(403).json({ error: '權限不足：僅系統管理員可執行此操作' });
      return;
    }

    res.locals.adminUid = decoded.uid;
    next();
  } catch (err) {
    console.warn('[Admin API] Token verification failed:', err instanceof Error ? err.message : err);
    res.status(401).json({ error: '登入憑證已失效或過期，請重新登入後再試' });
  }
}

function validatePasswordStrength(password: string): string | null {
  if (!password || password.length < 8) {
    return '密碼長度至少需要 8 碼';
  }
  if (!/[A-Za-z]/.test(password) || !/[0-9]/.test(password)) {
    return '密碼需同時包含英文字母與數字';
  }
  return null;
}

app.get('/api/admin/status', requireAdmin, (_req: Request, res: Response) => {
  res.json({ configured: true });
});

app.post('/api/admin/reset-password', requireAdmin, async (req: Request, res: Response) => {
  const { targetUid, newPassword } = (req.body || {}) as {
    targetUid?: unknown;
    newPassword?: unknown;
  };

  if (typeof targetUid !== 'string' || !targetUid.trim() || targetUid.length > 128) {
    res.status(400).json({ error: '無效的目標帳號 UID' });
    return;
  }

  if (typeof newPassword !== 'string') {
    res.status(400).json({ error: '請提供有效的新密碼' });
    return;
  }

  const strengthError = validatePasswordStrength(newPassword);
  if (strengthError) {
    res.status(400).json({ error: strengthError });
    return;
  }

  try {
    await adminAuth!.updateUser(targetUid.trim(), { password: newPassword });
    await adminAuth!.revokeRefreshTokens(targetUid.trim());
    res.json({ success: true });
  } catch (err) {
    const code =
      err && typeof err === 'object' && 'code' in err && typeof err.code === 'string'
        ? err.code
        : '';
    if (code === 'auth/user-not-found') {
      res.status(404).json({ error: 'Firebase Auth 中查無此帳號' });
      return;
    }
    console.error('[Admin API] Failed to reset user password:', err);
    res.status(500).json({ error: '重設密碼失敗，請稍後再試' });
  }
});

app.delete('/api/admin/users/:uid', requireAdmin, async (req: Request, res: Response) => {
  const targetUid = (req.params.uid || '').trim();
  if (!targetUid || targetUid.length > 128) {
    res.status(400).json({ error: '無效的帳號 UID' });
    return;
  }

  if (targetUid === res.locals.adminUid) {
    res.status(400).json({ error: '無法刪除目前正在登入的管理員帳號' });
    return;
  }

  try {
    const targetRef = adminDb!.collection('users').doc(targetUid);
    const targetSnap = await targetRef.get();
    const targetUsername = String(targetSnap.data()?.username || '').toLowerCase();
    if (targetUsername === 'admin') {
      res.status(400).json({ error: '系統預設管理員 (Admin) 受系統保護，不可刪除' });
      return;
    }

    try {
      await adminAuth!.deleteUser(targetUid);
    } catch (authErr) {
      const code =
        authErr && typeof authErr === 'object' && 'code' in authErr && typeof authErr.code === 'string'
          ? authErr.code
          : '';
      if (code !== 'auth/user-not-found') {
        throw authErr;
      }
    }

    await targetRef.delete();
    res.json({ success: true });
  } catch (err) {
    console.error('[Admin API] Failed to delete user:', err);
    res.status(500).json({ error: '刪除帳號失敗，請稍後再試' });
  }
});

// Unknown API routes always return JSON 404 (never SPA index.html)
app.use('/api', (_req: Request, res: Response) => {
  res.status(404).json({ error: 'Not Found' });
});

// Reject unexpected HTTP methods for static SPA delivery
app.use((req: Request, res: Response, next: NextFunction) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.status(405).type('text/plain; charset=utf-8').send('Method Not Allowed');
    return;
  }
  next();
});

// Serve static assets from dist/ (ignoring dotfiles and directory listing)
app.use(
  express.static(distDir, {
    index: false,
    dotfiles: 'ignore',
    fallthrough: true,
    setHeaders: (res, filePath) => {
      const basename = path.basename(filePath);
      if (
        basename === 'index.html' ||
        basename === 'sw.js' ||
        basename === 'manifest.webmanifest' ||
        basename === 'robots.txt'
      ) {
        res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
        res.setHeader('Pragma', 'no-cache');
      } else if (filePath.includes(`${path.sep}assets${path.sep}`)) {
        res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      } else {
        res.setHeader('Cache-Control', 'public, max-age=3600');
      }
    },
  })
);

// Do not fall back to index.html for dotfiles (/.env, /.git) or missing non-page assets (/sitemap.xml, .js, .css, .json)
app.use((req: Request, res: Response, next: NextFunction) => {
  const cleanPath = req.path.split('?')[0];
  const segments = cleanPath.split('/').filter(Boolean);
  const hasDotfile = segments.some((seg) => seg.startsWith('.'));
  if (hasDotfile || path.extname(cleanPath)) {
    res.setHeader('Cache-Control', 'no-store');
    res.status(404).type('text/plain; charset=utf-8').send('Not Found');
    return;
  }
  next();
});

// SPA fallback for HTML navigation routes
app.get('*', (_req: Request, res: Response) => {
  if (!fs.existsSync(indexHtmlPath)) {
    res.status(503).type('text/plain; charset=utf-8').send('Application build not found.');
    return;
  }
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  res.sendFile(indexHtmlPath);
});

// Safe error handler that never leaks stack traces
app.use((_err: unknown, req: Request, res: Response, _next: NextFunction) => {
  if (req.path.startsWith('/api/')) {
    res.status(500).json({ error: 'Internal Server Error' });
    return;
  }
  res.status(500).type('text/plain; charset=utf-8').send('Internal Server Error');
});

app.listen(port, '0.0.0.0', () => {
  console.log(`Secure server listening on http://0.0.0.0:${port}`);
});
