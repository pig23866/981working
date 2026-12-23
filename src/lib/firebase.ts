import { initializeApp, getApps, getApp, deleteApp } from 'firebase/app';
import {
  getAuth,
  signInWithEmailAndPassword,
  signOut,
  onAuthStateChanged,
  createUserWithEmailAndPassword,
  updatePassword,
  reauthenticateWithCredential,
  EmailAuthProvider,
  sendPasswordResetEmail,
  User,
  Auth,
} from 'firebase/auth';
import {
  getFirestore,
  collection,
  doc,
  getDoc,
  setDoc,
  updateDoc,
  deleteDoc,
  onSnapshot,
  getDocs,
  writeBatch,
  getDocFromServer,
  Firestore,
  query,
  orderBy,
  limit,
  where,
} from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';
import { Assignment, CourseEntry, Subject, AuditLogEntry, AppUser, AssignmentProgress } from '../types';

// Initialize Firebase App instance
export const app = getApps().length > 0 ? getApp() : initializeApp(firebaseConfig);

// Initialize Firebase Auth
export const auth: Auth = getAuth(app);

// Email domain mapping for username-based login (e.g. "98102" -> "98102@981working.app")
export const AUTH_EMAIL_DOMAIN = (
  import.meta.env.VITE_AUTH_EMAIL_DOMAIN || '981working.app'
)
  .trim()
  .toLowerCase();

export function toAuthEmail(usernameOrEmail: string): string {
  const clean = usernameOrEmail.trim().toLowerCase();
  if (clean.includes('@')) return clean;
  return `${clean}@${AUTH_EMAIL_DOMAIN}`;
}

export function fromAuthEmail(email: string): string {
  const clean = email.trim().toLowerCase();
  const suffix = `@${AUTH_EMAIL_DOMAIN}`;
  if (clean.endsWith(suffix)) {
    return clean.slice(0, -suffix.length);
  }
  return clean.split('@')[0] || clean;
}

// ==========================================
// 0. Firebase Authentication Helpers
// ==========================================

export async function signInWithFirebase(usernameOrEmail: string, password: string) {
  return signInWithEmailAndPassword(auth, toAuthEmail(usernameOrEmail), password);
}

export async function signOutFromFirebase(): Promise<void> {
  await signOut(auth);
}

export function subscribeToFirebaseAuth(callback: (user: User | null) => void): () => void {
  return onAuthStateChanged(auth, callback);
}

export async function getCurrentIdToken(): Promise<string> {
  const user = auth.currentUser;
  if (!user) {
    throw new Error('尚未登入，請重新登入後再試');
  }
  return user.getIdToken();
}

export async function changeOwnFirebasePassword(
  currentPassword: string,
  newPassword: string
): Promise<void> {
  const user = auth.currentUser;
  if (!user || !user.email) {
    throw new Error('尚未登入或帳號缺少 Email 資訊，請重新登入後再試');
  }
  const credential = EmailAuthProvider.credential(user.email, currentPassword);
  await reauthenticateWithCredential(user, credential);
  await updatePassword(user, newPassword);
}

export async function sendUserPasswordResetEmail(usernameOrEmail: string): Promise<void> {
  await sendPasswordResetEmail(auth, toAuthEmail(usernameOrEmail));
}

/**
 * Provision a new Firebase Auth account without displacing the currently signed-in admin session.
 * Uses an ephemeral secondary Firebase app instance and cleans it up immediately afterwards.
 */
export async function createFirebaseUserAsAdmin(
  usernameOrEmail: string,
  password: string
): Promise<{ uid: string; email: string }> {
  const email = toAuthEmail(usernameOrEmail);
  const secondaryApp = initializeApp(firebaseConfig, `provision-${Date.now()}`);
  const secondaryAuth = getAuth(secondaryApp);
  try {
    const credential = await createUserWithEmailAndPassword(secondaryAuth, email, password);
    const uid = credential.user.uid;
    await signOut(secondaryAuth);
    return { uid, email };
  } finally {
    await deleteApp(secondaryApp).catch(() => {});
  }
}

// Initialize Cloud Firestore database with specified firestoreDatabaseId if configured
export const db: Firestore = firebaseConfig.firestoreDatabaseId
  ? getFirestore(app, firebaseConfig.firestoreDatabaseId)
  : getFirestore(app);

// Connection test as prescribed by Firebase guidelines
export async function testFirestoreConnection(): Promise<boolean> {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
    return true;
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.warn('Firestore is currently operating in offline mode.');
    }
    return false;
  }
}

// Auto-run test connection is triggered on demand after authentication to avoid unauthenticated startup traffic

// ==========================================
// 1. Assignments Cloud Sync (作業雲端同步模組)
// ==========================================

const ASSIGNMENTS_COLLECTION = 'assignments';

/**
 * 監聽雲端作業即時異動 (Real-time onSnapshot)
 * 管理員監聽全部作業；一般學生分別監聽全班作業與自己的私人作業（不需複合索引）
 */
export function subscribeToAssignments(
  user: { role: 'admin' | 'user'; uid: string },
  onUpdate: (assignments: Assignment[]) => void,
  onError?: (error: Error) => void
): () => void {
  const colRef = collection(db, ASSIGNMENTS_COLLECTION);

  if (user.role === 'admin') {
    return onSnapshot(
      colRef,
      (snapshot) => {
        const items: Assignment[] = [];
        snapshot.forEach((docSnap) => {
          const data = docSnap.data() as Assignment;
          items.push({
            ...data,
            id: docSnap.id,
          });
        });
        items.sort((a, b) => new Date(a.deadline).getTime() - new Date(b.deadline).getTime());
        onUpdate(items);
      },
      (err) => {
        console.error('Firestore assignments subscription error:', err);
        if (onError) onError(err);
      }
    );
  }

  let classItems: Assignment[] = [];
  let personalItems: Assignment[] = [];
  const emitMerged = () => {
    const merged = new Map<string, Assignment>();
    classItems.forEach((item) => merged.set(item.id, item));
    personalItems.forEach((item) => merged.set(item.id, item));
    const list = Array.from(merged.values());
    list.sort((a, b) => new Date(a.deadline).getTime() - new Date(b.deadline).getTime());
    onUpdate(list);
  };

  const unsubClass = onSnapshot(
    query(colRef, where('scope', '==', 'class')),
    (snapshot) => {
      const items: Assignment[] = [];
      snapshot.forEach((docSnap) => {
        const data = docSnap.data() as Assignment;
        items.push({ ...data, id: docSnap.id });
      });
      classItems = items;
      emitMerged();
    },
    (err) => {
      console.error('Firestore class assignments subscription error:', err);
      if (onError) onError(err);
    }
  );

  const unsubPersonal = onSnapshot(
    query(colRef, where('ownerUid', '==', user.uid)),
    (snapshot) => {
      const items: Assignment[] = [];
      snapshot.forEach((docSnap) => {
        const data = docSnap.data() as Assignment;
        items.push({ ...data, id: docSnap.id });
      });
      personalItems = items;
      emitMerged();
    },
    (err) => {
      console.error('Firestore personal assignments subscription error:', err);
      if (onError) onError(err);
    }
  );

  return () => {
    unsubClass();
    unsubPersonal();
  };
}

/**
 * Recursively removes undefined fields from an object so Firestore setDoc does not throw
 * "Unsupported field value: undefined"
 */
export function removeUndefinedFields<T extends Record<string, any>>(obj: T): Record<string, any> {
  if (obj === null || typeof obj !== 'object') return obj;
  if (Array.isArray(obj)) {
    return obj.map((item) => (typeof item === 'object' && item !== null ? removeUndefinedFields(item) : item));
  }
  const cleaned: Record<string, any> = {};
  for (const [key, value] of Object.entries(obj)) {
    if (value !== undefined) {
      cleaned[key] = typeof value === 'object' && value !== null ? removeUndefinedFields(value) : value;
    }
  }
  return cleaned;
}

/**
 * 儲存或更新單筆作業至雲端 Firestore (自動過濾 undefined 欄位)
 */
export async function saveAssignmentToCloud(assignment: Assignment): Promise<void> {
  try {
    const docRef = doc(db, ASSIGNMENTS_COLLECTION, assignment.id);
    const sanitized = removeUndefinedFields({
      ...assignment,
      scope: assignment.scope === 'personal' ? 'personal' : 'class',
      ownerUsername: assignment.scope === 'personal' ? (assignment.ownerUsername || '').toLowerCase() : '',
      ownerUid: assignment.scope === 'personal' ? assignment.ownerUid || '' : '',
      createdBy: assignment.createdBy || '',
      description: assignment.description || '',
      notes: assignment.notes || '',
      subtasks: assignment.subtasks || [],
      attachments: assignment.attachments || [],
    });
    await setDoc(docRef, sanitized, { merge: true });
  } catch (err) {
    console.error('Failed to save assignment to Firestore:', err);
  }
}

/**
 * 從雲端 Firestore 刪除單筆作業
 */
export async function deleteAssignmentFromCloud(id: string): Promise<void> {
  const docRef = doc(db, ASSIGNMENTS_COLLECTION, id);
  await deleteDoc(docRef);
}

/**
 * 清空雲端所有「全班作業」清單（保留各學生私人作業）
 */
export async function clearAllAssignmentsInCloud(): Promise<void> {
  const colRef = collection(db, ASSIGNMENTS_COLLECTION);
  const snapshot = await getDocs(colRef);
  if (snapshot.empty) return;

  const batch = writeBatch(db);
  let deleteCount = 0;
  snapshot.docs.forEach((docSnap) => {
    const data = docSnap.data() as Assignment;
    if (data.scope !== 'personal') {
      batch.delete(docSnap.ref);
      deleteCount++;
    }
  });
  if (deleteCount > 0) {
    await batch.commit();
  }
}

// ==========================================
// 2. Schedule / Courses Cloud Sync (課表同步)
// ==========================================

const SCHEDULE_COLLECTION = 'schedule';

/**
 * 監聽雲端課表即時異動
 */
export function subscribeToSchedule(
  onUpdate: (courses: CourseEntry[]) => void,
  onError?: (error: Error) => void
): () => void {
  const colRef = collection(db, SCHEDULE_COLLECTION);
  return onSnapshot(
    colRef,
    (snapshot) => {
      if (snapshot.empty) {
        onUpdate([]);
        return;
      }
      const items: CourseEntry[] = [];
      snapshot.forEach((docSnap) => {
        items.push(docSnap.data() as CourseEntry);
      });
      items.sort((a, b) => a.dayOfWeek - b.dayOfWeek || a.period - b.period);
      onUpdate(items);
    },
    (err) => {
      console.error('Firestore schedule subscription error:', err);
      if (onError) onError(err);
    }
  );
}

/**
 * 批次儲存整份課表至雲端 Firestore
 */
export async function saveScheduleToCloud(courses: CourseEntry[]): Promise<void> {
  const colRef = collection(db, SCHEDULE_COLLECTION);
  const existingSnapshot = await getDocs(colRef);
  const batch = writeBatch(db);

  // Remove existing
  existingSnapshot.docs.forEach((docSnap) => {
    batch.delete(docSnap.ref);
  });

  // Write new courses
  courses.forEach((c) => {
    const docRef = doc(db, SCHEDULE_COLLECTION, c.id);
    batch.set(docRef, c);
  });

  await batch.commit();
}

// ==========================================
// 3. Subjects Cloud Sync (課程科目同步)
// ==========================================

const SUBJECTS_COLLECTION = 'subjects';

/**
 * 監聽雲端科目分類即時異動
 */
export function subscribeToSubjects(
  onUpdate: (subjects: Subject[]) => void,
  onError?: (error: Error) => void
): () => void {
  const colRef = collection(db, SUBJECTS_COLLECTION);
  return onSnapshot(
    colRef,
    (snapshot) => {
      if (snapshot.empty) {
        onUpdate([]);
        return;
      }
      const items: Subject[] = [];
      snapshot.forEach((docSnap) => {
        items.push(docSnap.data() as Subject);
      });
      onUpdate(items);
    },
    (err) => {
      console.error('Firestore subjects subscription error:', err);
      if (onError) onError(err);
    }
  );
}

/**
 * 批次儲存科目資料至雲端 Firestore
 */
export async function saveSubjectsToCloud(subjects: Subject[]): Promise<void> {
  const colRef = collection(db, SUBJECTS_COLLECTION);
  const existingSnapshot = await getDocs(colRef);
  const batch = writeBatch(db);

  existingSnapshot.docs.forEach((docSnap) => {
    batch.delete(docSnap.ref);
  });

  subjects.forEach((s) => {
    const docRef = doc(db, SUBJECTS_COLLECTION, s.id);
    batch.set(docRef, s);
  });

  await batch.commit();
}

// ==========================================
// 4. Audit Logs Cloud Sync (安全日誌雲端串接)
// ==========================================

const AUDIT_LOGS_COLLECTION = 'audit_logs';

/**
 * 寫入單筆安全日誌至雲端 Firestore (過濾 undefined 欄位防報錯)
 */
export async function saveAuditLogToCloud(log: AuditLogEntry): Promise<void> {
  try {
    const docRef = doc(db, AUDIT_LOGS_COLLECTION, log.id);
    const sanitized = removeUndefinedFields({
      id: log.id,
      timestamp: log.timestamp,
      category: log.category,
      action: log.action,
      level: log.level || 'info',
      actor: {
        ...(log.actor || { username: 'System', displayName: 'System', role: 'user' }),
        uid: auth.currentUser?.uid || log.actor?.uid || '',
      },
      target: log.target || '',
      details: log.details || '',
      hash: log.hash || '',
      metadata: log.metadata || {},
    });
    await setDoc(docRef, sanitized);
  } catch (err) {
    console.error('Failed to save audit log to Firestore:', err);
  }
}

/**
 * 監聽雲端日誌即時異動（讓管理員跨裝置即時看見最新日誌）
 */
export function subscribeToAuditLogs(
  onUpdate: (logs: AuditLogEntry[]) => void,
  onError?: (error: Error) => void
): () => void {
  const colRef = collection(db, AUDIT_LOGS_COLLECTION);
  const q = query(colRef, orderBy('timestamp', 'desc'), limit(300));
  return onSnapshot(
    q,
    (snapshot) => {
      const items: AuditLogEntry[] = [];
      snapshot.forEach((docSnap) => {
        items.push(docSnap.data() as AuditLogEntry);
      });
      onUpdate(items);
    },
    (err) => {
      console.error('Firestore audit logs subscription error:', err);
      if (onError) onError(err);
    }
  );
}

/**
 * 主動自雲端取得完整日誌列表
 */
export async function fetchAuditLogsFromCloud(): Promise<AuditLogEntry[]> {
  try {
    const colRef = collection(db, AUDIT_LOGS_COLLECTION);
    const q = query(colRef, orderBy('timestamp', 'desc'), limit(300));
    const snapshot = await getDocs(q);
    const items: AuditLogEntry[] = [];
    snapshot.forEach((docSnap) => {
      items.push(docSnap.data() as AuditLogEntry);
    });
    return items;
  } catch (err) {
    console.error('Failed to fetch audit logs from Firestore:', err);
    return [];
  }
}

/**
 * 清空雲端所有日誌記錄 (管理員權限)
 */
export async function clearAuditLogsInCloud(): Promise<void> {
  try {
    const colRef = collection(db, AUDIT_LOGS_COLLECTION);
    const snapshot = await getDocs(colRef);
    if (snapshot.empty) return;

    const batch = writeBatch(db);
    snapshot.docs.forEach((docSnap) => {
      batch.delete(docSnap.ref);
    });
    await batch.commit();
  } catch (err) {
    console.error('Failed to clear audit logs in Firestore:', err);
  }
}

// ==========================================
// 5. User Accounts Cloud Sync (帳號資料庫同步模組)
// ==========================================

const USERS_COLLECTION = 'users';

export async function updateUserLastLogin(uid: string): Promise<void> {
  if (!uid) return;
  try {
    await updateDoc(doc(db, USERS_COLLECTION, uid), {
      lastLoginAt: new Date().toISOString(),
    });
  } catch (err) {
    console.warn(`Failed to update lastLoginAt for ${uid}:`, err);
  }
}

/**
 * 寫入或更新單筆使用者資料至雲端 Firestore（以 Firebase Auth UID 為文件 ID，絕不儲存密碼或 passwordHash）
 */
export async function saveUserToCloud(user: AppUser): Promise<boolean> {
  if (!user.uid) {
    console.error('Cannot save user profile without Firebase Auth uid.');
    return false;
  }
  try {
    const docRef = doc(db, USERS_COLLECTION, user.uid);
    const sanitized = removeUndefinedFields({
      uid: user.uid,
      username: user.username,
      displayName: user.displayName,
      role: user.role,
      email: user.email || toAuthEmail(user.username),
      createdAt: user.createdAt || new Date().toISOString(),
      lastLoginAt: user.lastLoginAt || '',
    });
    await setDoc(docRef, sanitized, { merge: true });
    return true;
  } catch (err) {
    console.error(`Failed to save user ${user.username} (${user.uid}) to Firestore:`, err);
    return false;
  }
}

/**
 * 批次上傳多組使用者資料至雲端 Firestore
 */
export async function batchSaveUsersToCloud(users: AppUser[]): Promise<{ success: number; failed: number }> {
  let success = 0;
  let failed = 0;
  for (const user of users) {
    const ok = await saveUserToCloud(user);
    if (ok) success++;
    else failed++;
  }
  return { success, failed };
}

/**
 * 從雲端 Firestore 刪除指定使用者資料 (依 Firebase Auth UID)
 */
export async function deleteUserFromCloud(uid: string): Promise<boolean> {
  try {
    const docRef = doc(db, USERS_COLLECTION, uid);
    await deleteDoc(docRef);
    return true;
  } catch (err) {
    console.error(`Failed to delete user ${uid} from Firestore:`, err);
    return false;
  }
}

/**
 * 監聽雲端帳號列表即時異動 (僅管理員使用)
 */
export function subscribeToUsers(
  onUpdate: (users: AppUser[]) => void,
  onError?: (error: Error) => void
): () => void {
  const colRef = collection(db, USERS_COLLECTION);
  return onSnapshot(
    colRef,
    (snapshot) => {
      const items: AppUser[] = [];
      snapshot.forEach((docSnap) => {
        const data = docSnap.data() as AppUser;
        items.push({ ...data, uid: data.uid || docSnap.id });
      });
      onUpdate(items);
    },
    (err) => {
      console.error('Firestore users subscription error:', err);
      if (onError) onError(err);
    }
  );
}

/**
 * 依 Firebase Auth UID 讀取單一使用者設定檔
 */
export async function fetchUserProfileByUid(uid: string): Promise<AppUser | null> {
  if (!uid) return null;
  try {
    const snap = await getDoc(doc(db, USERS_COLLECTION, uid));
    if (!snap.exists()) return null;
    const data = snap.data() as AppUser;
    return { ...data, uid: data.uid || snap.id };
  } catch (err) {
    console.error(`Failed to fetch user profile for ${uid}:`, err);
    return null;
  }
}

/**
 * 主動從雲端拉取所有使用者資料 (僅管理員使用)
 */
export async function fetchUsersFromCloud(): Promise<AppUser[]> {
  try {
    const colRef = collection(db, USERS_COLLECTION);
    const snapshot = await getDocs(colRef);
    const items: AppUser[] = [];
    snapshot.forEach((docSnap) => {
      const data = docSnap.data() as AppUser;
      items.push({ ...data, uid: data.uid || docSnap.id });
    });
    return items;
  } catch (err) {
    console.error('Failed to fetch users from Firestore:', err);
    return [];
  }
}

// ==========================================
// 6. Assignment Progress Sync (個人作業獨立完成進度)
// ==========================================

const PROGRESS_COLLECTION = 'assignment_progress';

/**
 * 儲存或更新單筆學員作業進度至雲端 Firestore
 */
export async function saveAssignmentProgressToCloud(progress: AssignmentProgress): Promise<boolean> {
  try {
    const docRef = doc(db, PROGRESS_COLLECTION, progress.id);
    const sanitized = removeUndefinedFields({
      id: progress.id,
      assignmentId: progress.assignmentId,
      ownerUid: progress.ownerUid,
      username: progress.username.toLowerCase(),
      displayName: progress.displayName,
      status: progress.status,
      completedAt: progress.completedAt || '',
      updatedAt: progress.updatedAt || new Date().toISOString(),
    });
    await setDoc(docRef, sanitized, { merge: true });
    return true;
  } catch (err) {
    console.error(`Failed to save progress ${progress.id} to Firestore:`, err);
    return false;
  }
}

/**
 * 監聽特定學員的所有作業進度 (學員專用，依 ownerUid 隔離)
 */
export function subscribeToUserProgress(
  uid: string,
  onUpdate: (progresses: AssignmentProgress[]) => void,
  onError?: (error: Error) => void
): () => void {
  const colRef = collection(db, PROGRESS_COLLECTION);
  const q = query(colRef, where('ownerUid', '==', uid));
  return onSnapshot(
    q,
    (snapshot) => {
      const items: AssignmentProgress[] = [];
      snapshot.forEach((docSnap) => {
        items.push(docSnap.data() as AssignmentProgress);
      });
      onUpdate(items);
    },
    (err) => {
      console.error('Firestore user progress subscription error:', err);
      if (onError) onError(err);
    }
  );
}

/**
 * 監聽全班所有作業進度 (管理員專用)
 */
export function subscribeToAllProgress(
  onUpdate: (progresses: AssignmentProgress[]) => void,
  onError?: (error: Error) => void
): () => void {
  const colRef = collection(db, PROGRESS_COLLECTION);
  return onSnapshot(
    colRef,
    (snapshot) => {
      const items: AssignmentProgress[] = [];
      snapshot.forEach((docSnap) => {
        items.push(docSnap.data() as AssignmentProgress);
      });
      onUpdate(items);
    },
    (err) => {
      console.error('Firestore all progress subscription error:', err);
      if (onError) onError(err);
    }
  );
}

/**
 * 主動自雲端取得全體作業進度記錄
 */
export async function fetchAllProgressFromCloud(): Promise<AssignmentProgress[]> {
  try {
    const colRef = collection(db, PROGRESS_COLLECTION);
    const snapshot = await getDocs(colRef);
    const items: AssignmentProgress[] = [];
    snapshot.forEach((docSnap) => {
      items.push(docSnap.data() as AssignmentProgress);
    });
    return items;
  } catch (err) {
    console.error('Failed to fetch all progress from Firestore:', err);
    return [];
  }
}

/**
 * 刪除某作業的所有相關學員進度 (當作業被刪除時呼叫)
 */
export async function deleteAssignmentProgressForAssignment(assignmentId: string): Promise<void> {
  try {
    const colRef = collection(db, PROGRESS_COLLECTION);
    const q = query(colRef, where('assignmentId', '==', assignmentId));
    const snapshot = await getDocs(q);
    if (snapshot.empty) return;
    const batch = writeBatch(db);
    snapshot.docs.forEach((docSnap) => {
      batch.delete(docSnap.ref);
    });
    await batch.commit();
  } catch (err) {
    console.error(`Failed to delete progress for assignment ${assignmentId}:`, err);
  }
}

// ==========================================
// 7. Global Manual Sync / Refresh (全局手動刷新同步)
// ==========================================

/**
 * 手動主動強制從雲端拉取最新作業、課表與（依角色授權之）日誌、帳號與進度資料
 */
export async function manualSyncAllData(requester: {
  role: 'admin' | 'user';
  uid: string;
  username: string;
}): Promise<{
  assignments: Assignment[];
  courses: CourseEntry[];
  logs: AuditLogEntry[];
  users: AppUser[];
  progresses: AssignmentProgress[];
}> {
  const isAdmin = requester.role === 'admin';

  // Fetch assignments (scoped for non-admin students)
  const assignCol = collection(db, ASSIGNMENTS_COLLECTION);
  const assignments: Assignment[] = [];
  if (isAdmin) {
    const assignSnapshot = await getDocs(assignCol);
    assignSnapshot.forEach((docSnap) => {
      const data = docSnap.data() as Assignment;
      assignments.push({ ...data, id: docSnap.id });
    });
  } else {
    const [classSnap, personalSnap] = await Promise.all([
      getDocs(query(assignCol, where('scope', '==', 'class'))),
      getDocs(query(assignCol, where('ownerUid', '==', requester.uid))),
    ]);
    const merged = new Map<string, Assignment>();
    classSnap.forEach((docSnap) => {
      const data = docSnap.data() as Assignment;
      merged.set(docSnap.id, { ...data, id: docSnap.id });
    });
    personalSnap.forEach((docSnap) => {
      const data = docSnap.data() as Assignment;
      merged.set(docSnap.id, { ...data, id: docSnap.id });
    });
    assignments.push(...merged.values());
  }
  assignments.sort((a, b) => new Date(a.deadline).getTime() - new Date(b.deadline).getTime());

  // Fetch schedule
  const schedSnapshot = await getDocs(collection(db, SCHEDULE_COLLECTION));
  const courses: CourseEntry[] = [];
  schedSnapshot.forEach((docSnap) => {
    courses.push(docSnap.data() as CourseEntry);
  });
  courses.sort((a, b) => a.dayOfWeek - b.dayOfWeek || a.period - b.period);

  // Only admins fetch audit logs, user list, and full class progress
  const logs = isAdmin ? await fetchAuditLogsFromCloud() : [];
  const users = isAdmin ? await fetchUsersFromCloud() : [];

  let progresses: AssignmentProgress[] = [];
  if (isAdmin) {
    progresses = await fetchAllProgressFromCloud();
  } else if (requester.uid) {
    try {
      const q = query(
        collection(db, PROGRESS_COLLECTION),
        where('ownerUid', '==', requester.uid)
      );
      const snap = await getDocs(q);
      snap.forEach((docSnap) => {
        progresses.push(docSnap.data() as AssignmentProgress);
      });
    } catch (err) {
      console.error('Failed to fetch user progress from Firestore:', err);
    }
  }

  return { assignments, courses, logs, users, progresses };
}
