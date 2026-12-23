#!/usr/bin/env node
/**
 * Provision initial Firebase Auth accounts and Firestore users/{uid} profiles.
 * Reads project settings from firebase-applet-config.json (never hardcodes passwords).
 *
 * Usage (PowerShell):
 *   $env:ADMIN_PASSWORD = "YourStrongAdminPassword1!"
 *   $env:STUDENT_INITIAL_PASSWORD = "YourStrongStudentPassword1!"
 *   node scripts/provision-firebase-auth.mjs
 *
 * Optional env vars:
 *   AUTH_EMAIL_DOMAIN="981working.app"
 *   ADMIN_USERNAME="Admin"
 *   ADMIN_DISPLAY_NAME="系統管理員 (Admin)"
 *   FIREBASE_ADMIN_EMAIL / FIREBASE_ADMIN_PASSWORD  (if Firestore rules already lock writes)
 *
 * Usage (Bash):
 *   ADMIN_PASSWORD="..." STUDENT_INITIAL_PASSWORD="..." node scripts/provision-firebase-auth.mjs
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const configPath = path.resolve(__dirname, '..', 'firebase-applet-config.json');

if (!fs.existsSync(configPath)) {
  console.error('Missing firebase-applet-config.json');
  process.exit(1);
}

const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
const apiKey = process.env.FIREBASE_WEB_API_KEY || config.apiKey;
const projectId = config.projectId;
const databaseId = config.firestoreDatabaseId || '(default)';
const domain = (process.env.AUTH_EMAIL_DOMAIN || process.env.VITE_AUTH_EMAIL_DOMAIN || '981working.app')
  .trim()
  .toLowerCase();

const adminPassword = process.env.ADMIN_PASSWORD;
const studentPassword = process.env.STUDENT_INITIAL_PASSWORD;

if (!apiKey || !projectId) {
  console.error('Missing apiKey or projectId in firebase-applet-config.json');
  process.exit(1);
}

if (!adminPassword) {
  console.error('Please set ADMIN_PASSWORD environment variable (min 8 chars, letters + numbers).');
  process.exit(1);
}

const adminUsername = (process.env.ADMIN_USERNAME || 'Admin').trim();
const adminDisplayName = (process.env.ADMIN_DISPLAY_NAME || '系統管理員 (Admin)').trim();

const STUDENTS = [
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

function toEmail(username) {
  const clean = username.trim().toLowerCase();
  return clean.includes('@') ? clean : `${clean}@${domain}`;
}

async function ensureAuthUser(email, password) {
  const signUpRes = await fetch(
    `https://identitytoolkit.googleapis.com/v1/accounts:signUp?key=${encodeURIComponent(apiKey)}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password, returnSecureToken: true }),
    }
  );
  const signUpData = await signUpRes.json();

  if (signUpRes.ok) {
    return { uid: signUpData.localId, idToken: signUpData.idToken, created: true };
  }

  if (signUpData?.error?.message === 'EMAIL_EXISTS') {
    const signInRes = await fetch(
      `https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${encodeURIComponent(apiKey)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password, returnSecureToken: true }),
      }
    );
    const signInData = await signInRes.json();
    if (!signInRes.ok) {
      throw new Error(`Account ${email} already exists, but sign-in failed: ${signInData?.error?.message || signInRes.status}`);
    }
    return { uid: signInData.localId, idToken: signInData.idToken, created: false };
  }

  throw new Error(`Failed to create ${email}: ${signUpData?.error?.message || signUpRes.status}`);
}

async function upsertUserProfile({ uid, username, displayName, role, email }, idToken) {
  const docUrl = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
    projectId
  )}/databases/${encodeURIComponent(databaseId)}/documents/users/${encodeURIComponent(uid)}`;

  const now = new Date().toISOString();
  const res = await fetch(docUrl, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${idToken}`,
    },
    body: JSON.stringify({
      fields: {
        uid: { stringValue: uid },
        username: { stringValue: username },
        displayName: { stringValue: displayName },
        role: { stringValue: role },
        email: { stringValue: email },
        createdAt: { stringValue: now },
        lastLoginAt: { stringValue: '' },
      },
    }),
  });

  if (!res.ok) {
    const body = await res.text();
    throw new Error(`Failed to write users/${uid}: HTTP ${res.status} ${body}`);
  }
}

async function main() {
  console.log(`Project: ${projectId} | DB: ${databaseId} | Domain: @${domain}`);

  const adminEmail = toEmail(adminUsername);
  const adminAuth = await ensureAuthUser(adminEmail, adminPassword);
  console.log(`[Admin] ${adminEmail} -> uid=${adminAuth.uid} (${adminAuth.created ? 'created' : 'existing'})`);

  try {
    await upsertUserProfile(
      {
        uid: adminAuth.uid,
        username: adminUsername,
        displayName: adminDisplayName,
        role: 'admin',
        email: adminEmail,
      },
      adminAuth.idToken
    );
    console.log(`[Admin] Profile synced to users/${adminAuth.uid}`);
  } catch (err) {
    console.warn(`[Admin] Could not write users/${adminAuth.uid} automatically.`);
    console.warn(`If strict firestore.rules are already deployed, create users/${adminAuth.uid} manually in Firebase Console with role="admin".`);
    console.warn(`Details: ${err.message}`);
  }

  if (!studentPassword) {
    console.log('STUDENT_INITIAL_PASSWORD not set; skipping student accounts.');
    return;
  }

  for (const s of STUDENTS) {
    const email = toEmail(s.username);
    const studentAuth = await ensureAuthUser(email, studentPassword);
    console.log(`[Student] ${s.username} (${email}) -> uid=${studentAuth.uid} (${studentAuth.created ? 'created' : 'existing'})`);
    await upsertUserProfile(
      {
        uid: studentAuth.uid,
        username: s.username,
        displayName: s.displayName,
        role: 'user',
        email,
      },
      adminAuth.idToken
    );
  }

  console.log('Done! Remember to delete/rotate initial passwords and require users to change passwords after first login.');
}

main().catch((err) => {
  console.error('Provisioning failed:', err.message);
  process.exit(1);
});
