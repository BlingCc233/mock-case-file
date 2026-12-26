"use strict";

const { join } = require("node:path");
const { readFileSync, writeFileSync, existsSync, mkdirSync, unlinkSync } = require("node:fs");
const signingAccounts = require("./signing-accounts.cjs");

// Signing (CA) credentials are stored encrypted; case-system (执法系统) credentials are only
// persisted after the user successfully logs in (encrypted via safeStorage) so later logins
// can reuse them; entering a new password and logging in successfully overwrites the old one.
function createCredentialsVault({ userDataDir, safeStorage = null } = {}) {
  const dir = userDataDir || join(process.cwd(), ".profiles");
  const storeFile = join(dir, "credentials-v2.json");

  // Older builds stored case-system passwords in credentials.json; remove that legacy file on sight.
  try {
    const legacyFile = join(dir, "credentials.json");
    if (existsSync(legacyFile)) unlinkSync(legacyFile);
  } catch {}

  function emptyStore() {
    return { signingOverrides: {}, caseAccounts: {}, loginHistory: [] };
  }

  function normalizeHistory(raw) {
    if (!Array.isArray(raw)) return [];
    const seen = new Map();
    for (const entry of raw) {
      const username = String(entry?.username || "").trim();
      if (!username) continue;
      const next = {
        username,
        lastLoginAt: Number(entry?.lastLoginAt) || 0,
        loginCount: Math.max(1, Number(entry?.loginCount) || 1),
        organId: String(entry?.organId || ""),
        organName: String(entry?.organName || "")
      };
      const prev = seen.get(username);
      if (!prev || next.lastLoginAt > prev.lastLoginAt) seen.set(username, next);
    }
    return [...seen.values()].sort((a, b) => b.lastLoginAt - a.lastLoginAt).slice(0, 50);
  }

  function normalizeStore(raw) {
    const data = raw && typeof raw === "object" ? raw : {};
    const overrides = data.signingOverrides && typeof data.signingOverrides === "object" ? data.signingOverrides : {};
    const caseAccounts = data.caseAccounts && typeof data.caseAccounts === "object" ? data.caseAccounts : {};
    return { signingOverrides: overrides, caseAccounts, loginHistory: normalizeHistory(data.loginHistory) };
  }

  function readStore() {
    if (!existsSync(storeFile)) return emptyStore();
    try {
      const raw = JSON.parse(readFileSync(storeFile, "utf8"));
      const normalized = normalizeStore(raw);
      if (!Array.isArray(raw?.loginHistory)) {
        try { writeStore(normalized); } catch {}
      }
      return normalized;
    } catch {
      return emptyStore();
    }
  }

  function writeStore(data) {
    mkdirSync(dir, { recursive: true });
    writeFileSync(storeFile, JSON.stringify(normalizeStore(data), null, 2), "utf8");
  }

  function encryptSecret(secret) {
    const canProtect = Boolean(safeStorage && typeof safeStorage.isEncryptionAvailable === "function" && safeStorage.isEncryptionAvailable());
    return {
      encrypted: (canProtect ? safeStorage.encryptString(String(secret)) : Buffer.from(String(secret), "utf8")).toString("base64"),
      protected: canProtect
    };
  }

  function decryptSecret(record) {
    if (!record || !record.encrypted) return "";
    const buf = Buffer.from(record.encrypted, "base64");
    if (record.protected && safeStorage && safeStorage.isEncryptionAvailable()) {
      return safeStorage.decryptString(buf);
    }
    return buf.toString("utf8");
  }

  function customSigningMap() {
    const store = readStore();
    const out = {};
    for (const [officer, rec] of Object.entries(store.signingOverrides || {})) {
      try {
        const password = decryptSecret(rec);
        if (rec.username && password) out[officer] = { username: rec.username, password };
      } catch {}
    }
    return out;
  }

  function saveSigningOverride({ officer, idCard, password }) {
    const name = String(officer || "").trim();
    const account = String(idCard || "").trim();
    if (!name || !account) throw new Error("执法人员姓名与签章身份证号不能为空");
    const pwd = String(password || "").trim() || account.slice(-6);
    const store = readStore();
    store.signingOverrides = store.signingOverrides || {};
    store.signingOverrides[name] = {
      username: account,
      ...encryptSecret(pwd),
      updatedAt: Date.now()
    };
    writeStore(store);
    return { officer: name, account: signingAccounts.maskedUsername(account) };
  }

  function findSigningCredential(officerName) {
    return signingAccounts.forOfficer(officerName, customSigningMap());
  }

  function findCaseCredential(username) {
    const name = String(username || "").trim();
    if (!name) return null;
    const rec = readStore().caseAccounts?.[name];
    if (!rec || !rec.encrypted) return null;
    try {
      const password = decryptSecret(rec);
      return password ? { username: name, password } : null;
    } catch {
      return null;
    }
  }

  function rememberCaseCredential(username, password) {
    const name = String(username || "").trim();
    const secret = String(password || "");
    if (!name || !secret) return null;
    const store = readStore();
    store.caseAccounts = store.caseAccounts || {};
    store.caseAccounts[name] = { ...encryptSecret(secret), updatedAt: Date.now() };
    writeStore(store);
    return { username: name, saved: true };
  }

  function listSavedCaseUsernames() {
    return Object.keys(readStore().caseAccounts || {});
  }

  function listLoginHistory() {
    return readStore().loginHistory;
  }

  function recordLoginHistory(username, info = {}) {
    const name = String(username || "").trim();
    if (!name) return null;
    const store = readStore();
    const previous = store.loginHistory.find((entry) => entry.username === name);
    const entry = {
      username: name,
      lastLoginAt: Date.now(),
      loginCount: (Number(previous?.loginCount) || 0) + 1,
      organId: String(info.organId || previous?.organId || ""),
      organName: String(info.organName || previous?.organName || "")
    };
    store.loginHistory = [entry, ...store.loginHistory.filter((item) => item.username !== name)].slice(0, 50);
    writeStore(store);
    return entry;
  }

  function listStatus() {
    const store = readStore();
    const customSign = customSigningMap();
    return {
      loginHistory: store.loginHistory,
      savedUsers: Object.keys(store.caseAccounts || {}),
      signing: signingAccounts.publicStatus(customSign)
    };
  }

  return {
    saveSigningOverride,
    findSigningCredential,
    findCaseCredential,
    rememberCaseCredential,
    listSavedCaseUsernames,
    listLoginHistory,
    recordLoginHistory,
    listStatus,
    SEALS: signingAccounts.SEALS
  };
}

module.exports = { createCredentialsVault };
