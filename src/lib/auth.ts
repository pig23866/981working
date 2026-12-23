import type { User } from 'firebase/auth';
import { AppUser, SessionUser, UserRole } from '../types';
import { loadWithIntegrity, saveWithIntegrity, removeWithIntegrity } from './integrity';
import { logAuditEvent } from './auditLogger';
import {
  AUTH_EMAIL_DOMAIN,
  changeOwnFirebasePassword,
  createFirebaseUserAsAdmin,
  deleteUserFromCloud,
  fetchUserProfileByUid,
  fetchUsersFromCloud,
  fromAuthEmail,
  getCurrentIdToken,
  saveUserToCloud,
  sendUserPasswordResetEmail,
  signInWithFirebase,
  signOutFromFirebase,
  toAuthEmail,
  updateUserLastLogin,
} from './firebase';

const USERS_STORAGE_KEY = 'hw_auth_users_v3';
const SESSION_STORAGE_KEY = 'hw_auth_session_v3';
const ATTEMPTS_STORAGE_KEY = 'hw_auth_login_attempts_v2';
const MAX_FAILED_ATTEMPTS = 5;
const LOCKOUT_DURATION_MS = 15 * 60 * 1000; // 15 minutes
const SESSION_TTL_MS = 2 * 60 * 60 * 1000; // 2 hours sliding session timeout

// Official student display-name roster (no passwords or secrets stored in frontend code)
export const OFFICIAL_STUDENT_SEEDS: { username: string; displayName: string }[] = [
  { username: '98005', displayName: '余品馬吉' },
  { username: '98015', displayName: '丁學澤' },
  { username: '98043', displayName: '陳威亦' },
  { username: '98058', displayName: '翟益洋' },
  { username: '98066', displayName: '賴宇翔' },
  { username: '98068', displayName: '羅千驊' },
  { username: '98102', displayName: '莊侑憲' },
  { username: '98132', displayName: '鍾禮喧' },
  { username: '98156', displayName: '劉清鋐' },
  { username: '98184', displayName: '謝瑋澤' },
  { username: '98210', displayName: '葉恩齊' },
  { username: '98267', displayName: '陳慧珊' },
  { username: '98271', displayName: '江昕娣' },
  { username: '98402', displayName: '謝昀芳' },
];

// ==========================================
// 1. Local Cache Helpers (Admin only, no passwordHash)
// ==========================================

export function loadUsers(): AppUser[] {
  if (!localStorage.getItem(USERS_STORAGE_KEY)) {
    return [];
  }
  const parsed = loadWithIntegrity<AppUser[]>(USERS_STORAGE_KEY, [], (details) => {
    logAuditEvent({
      category: 'security',
      action: '完整性自動修復',
      level: 'security',
      actor: { username: 'System', displayName: '安全保護引擎', role: 'admin' },
      target: USERS_STORAGE_KEY,
      details,
    });
  });
  return Array.isArray(parsed) ? parsed : [];
}

export function saveUsers(users: AppUser[]): void {
  const sanitized = users.map((u) => ({
    uid: u.uid,
    username: u.username,
    displayName: u.displayName,
    role: u.role,
    email: u.email,
    createdAt: u.createdAt,
    lastLoginAt: u.lastLoginAt,
  }));
  saveWithIntegrity(USERS_STORAGE_KEY, sanitized);
}

export function syncUsersFromCloud(cloudUsers: AppUser[]): void {
  if (!cloudUsers || cloudUsers.length === 0) return;
  const normalized = cloudUsers.map((u) => {
    const seed = OFFICIAL_STUDENT_SEEDS.find(
      (s) => s.username.toLowerCase() === u.username.toLowerCase()
    );
    return {
      uid: u.uid,
      username: u.username,
      displayName: seed ? seed.displayName : u.displayName,
      role: u.role,
      email: u.email,
      createdAt: u.createdAt,
      lastLoginAt: u.lastLoginAt,
    };
  });
  saveUsers(normalized);
}

export async function syncUsersWithCloud(externalCloudUsers?: AppUser[]): Promise<{
  totalUsers: number;
  uploadedToCloud: number;
}> {
  try {
    const cloudUsers = externalCloudUsers || (await fetchUsersFromCloud());
    syncUsersFromCloud(cloudUsers);
    return { totalUsers: cloudUsers.length, uploadedToCloud: 0 };
  } catch (err) {
    console.error('Failed to sync users from cloud:', err);
    return { totalUsers: loadUsers().length, uploadedToCloud: 0 };
  }
}

// ==========================================
// 2. Client-side Brute-Force Protection
// ==========================================

interface LoginAttemptRecord {
  failedCount: number;
  lockedUntil?: number;
  lastAttemptAt: number;
}

function loadLoginAttempts(): Record<string, LoginAttemptRecord> {
  if (!localStorage.getItem(ATTEMPTS_STORAGE_KEY)) {
    return {};
  }
  return loadWithIntegrity<Record<string, LoginAttemptRecord>>(
    ATTEMPTS_STORAGE_KEY,
    {},
    (details) => {
      logAuditEvent({
        category: 'security',
        action: '登入鎖定紀錄異常修復',
        level: 'security',
        actor: { username: 'System', displayName: '安全保護引擎', role: 'admin' },
        target: ATTEMPTS_STORAGE_KEY,
        details,
      });
    }
  );
}

function saveLoginAttempts(data: Record<string, LoginAttemptRecord>): void {
  saveWithIntegrity(ATTEMPTS_STORAGE_KEY, data);
}

export function checkAccountLockout(username: string): { isLocked: boolean; remainingMinutes: number } {
  const attempts = loadLoginAttempts();
  const record = attempts[username.toLowerCase()];
  if (!record || !record.lockedUntil) {
    return { isLocked: false, remainingMinutes: 0 };
  }

  const now = Date.now();
  if (now < record.lockedUntil) {
    const remainingMinutes = Math.ceil((record.lockedUntil - now) / 60000);
    return { isLocked: true, remainingMinutes };
  }

  delete attempts[username.toLowerCase()];
  saveLoginAttempts(attempts);
  return { isLocked: false, remainingMinutes: 0 };
}

function recordFailedAttempt(username: string): {
  isLocked: boolean;
  remainingAttempts: number;
  remainingMinutes: number;
} {
  const attempts = loadLoginAttempts();
  const key = username.toLowerCase();
  const now = Date.now();
  const current = attempts[key] || { failedCount: 0, lastAttemptAt: now };

  current.failedCount += 1;
  current.lastAttemptAt = now;

  if (current.failedCount >= MAX_FAILED_ATTEMPTS) {
    current.lockedUntil = now + LOCKOUT_DURATION_MS;
    attempts[key] = current;
    saveLoginAttempts(attempts);
    return { isLocked: true, remainingAttempts: 0, remainingMinutes: 15 };
  }

  attempts[key] = current;
  saveLoginAttempts(attempts);
  return {
    isLocked: false,
    remainingAttempts: MAX_FAILED_ATTEMPTS - current.failedCount,
    remainingMinutes: 0,
  };
}

function resetFailedAttempts(username: string): void {
  const attempts = loadLoginAttempts();
  const key = username.toLowerCase();
  if (attempts[key]) {
    delete attempts[key];
    saveLoginAttempts(attempts);
  }
}

// ==========================================
// 3. Firebase Auth Sign-In / Restore / Logout
// ==========================================

function getFirebaseErrorCode(err: unknown): string {
  if (err && typeof err === 'object' && 'code' in err && typeof err.code === 'string') {
    return err.code;
  }
  return '';
}

function mapFirebaseAuthError(code: string): string {
  switch (code) {
    case 'auth/invalid-email':
      return '帳號或 Email 格式不正確';
    case 'auth/invalid-credential':
    case 'auth/wrong-password':
    case 'auth/user-not-found':
      return '帳號或密碼錯誤，請重新確認';
    case 'auth/too-many-requests':
      return '嘗試次數過多，Firebase 安全防護已暫時鎖定，請稍後再試';
    case 'auth/user-disabled':
      return '此帳號已被管理員停用，請聯繫系統管理員';
    case 'auth/network-request-failed':
      return '網路連線異常，無法完成身分驗證，請檢查網路狀態';
    case 'auth/email-already-in-use':
      return '此帳號或 Email 已被註冊使用';
    case 'auth/weak-password':
      return '密碼強度不足，請使用至少 8 碼並包含英文與數字';
    case 'auth/requires-recent-login':
      return '為了帳號安全，請重新登入後再修改密碼';
    default:
      return '身分驗證失敗，請稍後再試';
  }
}

function buildSessionUserFromProfile(profile: AppUser, firebaseUser: User): SessionUser {
  const officialSeed = OFFICIAL_STUDENT_SEEDS.find(
    (s) => s.username.toLowerCase() === profile.username.toLowerCase()
  );
  return {
    uid: firebaseUser.uid,
    username: profile.username || fromAuthEmail(firebaseUser.email || ''),
    displayName: officialSeed ? officialSeed.displayName : profile.displayName,
    role: profile.role === 'admin' ? 'admin' : 'user',
    email: profile.email || firebaseUser.email || toAuthEmail(profile.username),
    expiresAt: Date.now() + SESSION_TTL_MS,
  };
}

export async function loginUserAsync(
  usernameInput: string,
  passwordInput: string
): Promise<{ success: boolean; user?: SessionUser; error?: string }> {
  const cleanUsername = usernameInput.trim();
  if (!cleanUsername) {
    return { success: false, error: '請輸入帳號或 Email' };
  }
  if (!passwordInput) {
    return { success: false, error: '請輸入密碼' };
  }

  const lockout = checkAccountLockout(cleanUsername);
  if (lockout.isLocked) {
    logAuditEvent({
      category: 'security',
      action: '防暴力破解攔截',
      level: 'security',
      actor: { username: cleanUsername, displayName: '未知連線', role: 'user' },
      details: `帳號「${cleanUsername}」已被安全系統鎖定，已自動阻擋登入請求 (剩餘 ${lockout.remainingMinutes} 分鐘)。`,
    });
    return {
      success: false,
      error: `該帳號因連續密碼錯誤次數過多已被安全鎖定，請於 ${lockout.remainingMinutes} 分鐘後再試。`,
    };
  }

  try {
    const credential = await signInWithFirebase(cleanUsername, passwordInput);
    const profile = await fetchUserProfileByUid(credential.user.uid);

    if (!profile) {
      await signOutFromFirebase().catch(() => {});
      return {
        success: false,
        error: '此帳號尚未完成權限設定或已被停用，請聯繫系統管理員',
      };
    }

    resetFailedAttempts(cleanUsername);

    const sessionUser = buildSessionUserFromProfile(profile, credential.user);
    saveCurrentSession(sessionUser);

    // Update lastLoginAt only (matches strict Firestore rules allowing owners to update only lastLoginAt)
    updateUserLastLogin(credential.user.uid).catch(() => {});

    logAuditEvent({
      category: 'auth',
      action: '登入成功',
      level: 'info',
      actor: sessionUser,
      details: `${sessionUser.role === 'admin' ? '系統管理員' : '學生'}「${sessionUser.displayName}」透過 Firebase Auth 成功登入。`,
    });

    return { success: true, user: sessionUser };
  } catch (err) {
    const code = getFirebaseErrorCode(err);
    const isCredentialError =
      code === 'auth/invalid-credential' ||
      code === 'auth/wrong-password' ||
      code === 'auth/user-not-found';

    if (isCredentialError) {
      const attempt = recordFailedAttempt(cleanUsername);
      if (attempt.isLocked) {
        return {
          success: false,
          error: `連續密碼錯誤達 ${MAX_FAILED_ATTEMPTS} 次！為防範暴力破解，本機端已啟動保護鎖定 15 分鐘。`,
        };
      }
      return {
        success: false,
        error: `${mapFirebaseAuthError(code)}（剩餘 ${attempt.remainingAttempts} 次嘗試機會）`,
      };
    }

    return { success: false, error: mapFirebaseAuthError(code) };
  }
}

export async function restoreFirebaseSession(firebaseUser: User | null): Promise<SessionUser | null> {
  if (!firebaseUser) {
    removeWithIntegrity(SESSION_STORAGE_KEY);
    return null;
  }

  const cached = loadCurrentSession();
  if (cached && cached.uid === firebaseUser.uid) {
    return cached;
  }

  const profile = await fetchUserProfileByUid(firebaseUser.uid);
  if (!profile) {
    await signOutFromFirebase().catch(() => {});
    removeWithIntegrity(SESSION_STORAGE_KEY);
    return null;
  }

  const sessionUser = buildSessionUserFromProfile(profile, firebaseUser);
  saveCurrentSession(sessionUser);
  return sessionUser;
}

// ==========================================
// 4. Password & User Management (Admin / Self)
// ==========================================

export function validatePasswordStrength(password: string): string | null {
  if (!password || password.length < 8) {
    return '密碼長度至少需要 8 碼';
  }
  if (!/[A-Za-z]/.test(password) || !/[0-9]/.test(password)) {
    return '密碼需同時包含英文字母與數字';
  }
  return null;
}

export function isSyntheticAuthEmail(email?: string): boolean {
  if (!email) return true;
  return email.trim().toLowerCase().endsWith(`@${AUTH_EMAIL_DOMAIN}`);
}

export async function changeOwnPasswordAsync(
  oldPassword: string,
  newPassword: string,
  currentUser: SessionUser
): Promise<{ success: boolean; error?: string }> {
  if (!oldPassword) {
    return { success: false, error: '請輸入目前舊密碼' };
  }
  const strengthError = validatePasswordStrength(newPassword);
  if (strengthError) {
    return { success: false, error: strengthError };
  }

  try {
    await changeOwnFirebasePassword(oldPassword, newPassword);
    logAuditEvent({
      category: 'auth',
      action: '修改密碼',
      level: 'info',
      actor: currentUser,
      target: currentUser.username,
      details: `使用者「${currentUser.displayName}」已透過 Firebase Auth 安全更新密碼。`,
    });
    return { success: true };
  } catch (err) {
    const code = getFirebaseErrorCode(err);
    const message =
      code === 'auth/invalid-credential' || code === 'auth/wrong-password'
        ? '目前舊密碼不正確'
        : code
          ? mapFirebaseAuthError(code)
          : err instanceof Error
            ? err.message
            : '密碼修改失敗';
    return { success: false, error: message };
  }
}

export async function adminResetUserPasswordAsync(
  targetUser: AppUser,
  newPassword: string,
  operatorActor: SessionUser
): Promise<{ success: boolean; error?: string }> {
  if (operatorActor.role !== 'admin') {
    logAuditEvent({
      category: 'security',
      action: '越權重設密碼攔截',
      level: 'security',
      actor: operatorActor,
      target: targetUser.username,
      details: `非管理員身分嘗試重設「${targetUser.username}」密碼，已被阻擋。`,
    });
    return { success: false, error: '權限不足：僅系統管理員可重設他人密碼' };
  }

  const strengthError = validatePasswordStrength(newPassword);
  if (strengthError) {
    return { success: false, error: strengthError };
  }

  try {
    const idToken = await getCurrentIdToken();
    const res = await fetch('/api/admin/reset-password', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`,
      },
      body: JSON.stringify({
        targetUid: targetUser.uid,
        newPassword,
      }),
    });

    const data = (await res.json().catch(() => ({}))) as { success?: boolean; error?: string };
    if (!res.ok) {
      return {
        success: false,
        error:
          data.error ||
          (res.status === 404 || res.status === 502 || res.status === 504
            ? '無法連線至管理後端 API，請確認已啟動 npm run dev:api 或 npm start'
            : `重設密碼失敗（HTTP ${res.status}）`),
      };
    }

    logAuditEvent({
      category: 'auth',
      action: '管理員重設密碼',
      level: 'info',
      actor: operatorActor,
      target: targetUser.username,
      details: `管理員「${operatorActor.displayName}」透過後端 Firebase Admin API 重設了「${targetUser.username}」的密碼並撤銷舊登入權杖。`,
    });

    return { success: true };
  } catch {
    return {
      success: false,
      error: '無法連線至後端 Admin API，請確認伺服器已啟動（npm run dev:api 或 npm start）。',
    };
  }
}

export async function sendPasswordResetAsync(
  targetUser: AppUser,
  operatorActor: SessionUser
): Promise<{ success: boolean; error?: string }> {
  if (operatorActor.role !== 'admin') {
    return { success: false, error: '權限不足：僅系統管理員可發送重設密碼信件' };
  }

  const email = targetUser.email || toAuthEmail(targetUser.username);
  if (isSyntheticAuthEmail(email)) {
    return {
      success: false,
      error: `帳號「${targetUser.username}」使用系統虛擬信箱（${email}），無法寄送重設信。請前往 Firebase Console → Authentication 直接重設密碼。`,
    };
  }

  try {
    await sendUserPasswordResetEmail(email);
    logAuditEvent({
      category: 'auth',
      action: '發送重設密碼信',
      level: 'info',
      actor: operatorActor,
      target: targetUser.username,
      details: `管理員「${operatorActor.displayName}」已向「${email}」寄送密碼重設信。`,
    });
    return { success: true };
  } catch (err) {
    const code = getFirebaseErrorCode(err);
    return { success: false, error: mapFirebaseAuthError(code) };
  }
}

export async function createUserAsync(
  params: {
    username: string;
    displayName: string;
    email?: string;
    password: string;
    role: UserRole;
  },
  operatorActor: SessionUser
): Promise<{ success: boolean; error?: string; user?: AppUser }> {
  if (operatorActor.role !== 'admin') {
    logAuditEvent({
      category: 'security',
      action: '越權建立帳號攔截',
      level: 'security',
      actor: operatorActor,
      target: params.username,
      details: `非管理員身分嘗試建立帳號「${params.username}」，已被阻擋。`,
    });
    return { success: false, error: '權限不足：僅系統管理員可建立帳號' };
  }

  const username = params.username.trim();
  const displayName = params.displayName.trim();
  const role = params.role === 'admin' ? 'admin' : 'user';
  const authEmail = params.email?.trim() ? params.email.trim().toLowerCase() : toAuthEmail(username);

  if (!username || username.length < 2) {
    return { success: false, error: '帳號長度至少需 2 個字元' };
  }
  if (/\s/.test(username)) {
    return { success: false, error: '帳號不可包含空格' };
  }
  if (!displayName) {
    return { success: false, error: '請輸入姓名或稱謂' };
  }
  const strengthError = validatePasswordStrength(params.password);
  if (strengthError) {
    return { success: false, error: strengthError };
  }

  const existing = loadUsers().some(
    (u) => u.username.toLowerCase() === username.toLowerCase()
  );
  if (existing) {
    return { success: false, error: `帳號「${username}」已存在，請使用其他帳號名稱` };
  }

  try {
    const { uid, email } = await createFirebaseUserAsAdmin(authEmail, params.password);
    const newUser: AppUser = {
      uid,
      username,
      displayName,
      role,
      email,
      createdAt: new Date().toISOString(),
    };

    const saved = await saveUserToCloud(newUser);
    if (!saved) {
      return {
        success: false,
        error: 'Firebase Auth 帳號已建立，但寫入 Firestore 權限資料失敗，請檢查 Firestore Security Rules。',
      };
    }

    const updatedUsers = [...loadUsers().filter((u) => u.uid !== uid), newUser];
    saveUsers(updatedUsers);

    logAuditEvent({
      category: 'user',
      action: '建立新帳號',
      level: 'info',
      actor: operatorActor,
      target: username,
      details: `已透過 Firebase Auth 建立新帳號「${displayName} (${username})」，身分：${role === 'admin' ? '系統管理員' : '學生'}。`,
    });

    return { success: true, user: newUser };
  } catch (err) {
    const code = getFirebaseErrorCode(err);
    return { success: false, error: mapFirebaseAuthError(code) };
  }
}

export async function deleteUserAsync(
  targetUser: AppUser,
  currentAdmin: SessionUser
): Promise<{ success: boolean; error?: string; warning?: string }> {
  if (currentAdmin.role !== 'admin') {
    logAuditEvent({
      category: 'security',
      action: '越權刪除帳號攔截',
      level: 'security',
      actor: currentAdmin,
      target: targetUser.username,
      details: `非管理員身分嘗試刪除帳號「${targetUser.username}」，已被阻擋。`,
    });
    return { success: false, error: '權限不足：僅系統管理員可刪除帳號' };
  }

  if (targetUser.uid === currentAdmin.uid) {
    return { success: false, error: '無法刪除目前正在登入的管理員帳號' };
  }
  if (targetUser.username.toLowerCase() === 'admin') {
    return { success: false, error: '系統預設管理員 (Admin) 受系統保護，不可刪除' };
  }

  // Prefer backend Admin API so both Firebase Auth credential and Firestore profile are removed
  let deletedViaAdminApi = false;
  try {
    const idToken = await getCurrentIdToken();
    const res = await fetch(`/api/admin/users/${encodeURIComponent(targetUser.uid)}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${idToken}` },
    });
    if (res.ok) {
      deletedViaAdminApi = true;
    } else if (res.status !== 404 && res.status !== 502 && res.status !== 503 && res.status !== 504) {
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      return { success: false, error: data.error || `刪除帳號失敗（HTTP ${res.status}）` };
    }
  } catch {
    // Backend Admin API unavailable; fall back to Firestore-only removal
  }

  if (!deletedViaAdminApi) {
    const ok = await deleteUserFromCloud(targetUser.uid);
    if (!ok) {
      return { success: false, error: '刪除 Firestore 使用者資料失敗，請檢查權限設定' };
    }
  }

  const remaining = loadUsers().filter((u) => u.uid !== targetUser.uid);
  saveUsers(remaining);

  logAuditEvent({
    category: 'user',
    action: '刪除帳號',
    level: 'warn',
    actor: currentAdmin,
    target: targetUser.username,
    details: deletedViaAdminApi
      ? `已透過後端 Admin API 完整刪除「${targetUser.displayName} (${targetUser.username})」的 Firebase Auth 憑證與 Firestore 資料。`
      : `已移除「${targetUser.displayName} (${targetUser.username})」之系統權限資料（後端 Admin API 未啟用，Firebase Auth 憑證可於 Console 同步刪除）。`,
  });

  return deletedViaAdminApi
    ? { success: true }
    : {
        success: true,
        warning: '已移除系統權限資料（後端 Admin API 未連線，如需同步刪除 Auth 憑證請啟動後端或至 Firebase Console 處理）。',
      };
}

// ==========================================
// 5. Session Storage Helpers
// ==========================================

export function loadCurrentSession(): SessionUser | null {
  try {
    const raw = localStorage.getItem(SESSION_STORAGE_KEY);
    if (!raw || raw === 'null') return null;

    let tampered = false;
    const session = loadWithIntegrity<SessionUser | null>(
      SESSION_STORAGE_KEY,
      null,
      (details) => {
        tampered = true;
        logAuditEvent({
          category: 'security',
          action: 'Session 竄改攔截',
          level: 'security',
          actor: { username: 'System', displayName: '安全保護引擎', role: 'admin' },
          target: SESSION_STORAGE_KEY,
          details,
        });
      }
    );

    if (tampered || !session || typeof session.uid !== 'string' || !session.uid) {
      removeWithIntegrity(SESSION_STORAGE_KEY);
      return null;
    }

    if (typeof session.expiresAt !== 'number' || Date.now() > session.expiresAt) {
      removeWithIntegrity(SESSION_STORAGE_KEY);
      return null;
    }

    return {
      uid: session.uid,
      username: session.username,
      displayName: session.displayName,
      role: session.role === 'admin' ? 'admin' : 'user',
      email: session.email,
      expiresAt: session.expiresAt,
    };
  } catch (e) {
    console.error('Failed to load session:', e);
    removeWithIntegrity(SESSION_STORAGE_KEY);
    return null;
  }
}

export function saveCurrentSession(user: SessionUser | null): void {
  try {
    sessionStorage.removeItem(SESSION_STORAGE_KEY);
    if (!user) {
      removeWithIntegrity(SESSION_STORAGE_KEY);
    } else {
      const normalized: SessionUser = {
        uid: user.uid,
        username: user.username,
        displayName: user.displayName,
        role: user.role,
        email: user.email,
        expiresAt: user.expiresAt ?? Date.now() + SESSION_TTL_MS,
      };
      saveWithIntegrity(SESSION_STORAGE_KEY, normalized);
    }
  } catch (e) {
    console.error('Failed to save session:', e);
  }
}

export function refreshSessionActivity(): SessionUser | null {
  const active = loadCurrentSession();
  if (!active) return null;
  const refreshed: SessionUser = {
    ...active,
    expiresAt: Date.now() + SESSION_TTL_MS,
  };
  saveCurrentSession(refreshed);
  return refreshed;
}

export function logoutSession(): void {
  saveCurrentSession(null);
  removeWithIntegrity(USERS_STORAGE_KEY);
  removeWithIntegrity('hw_tracker_assignments_v2');
  removeWithIntegrity('hw_tracker_schedule_courses_v1');
  removeWithIntegrity('hw_tracker_subjects_v2');
  signOutFromFirebase().catch(() => {});
}
