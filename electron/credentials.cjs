"use strict";

const { join } = require("node:path");
const { readFileSync, writeFileSync, existsSync, mkdirSync, unlinkSync } = require("node:fs");
const signingAccounts = require("./signing-accounts.cjs");

// Only the signing (CA) system credentials live in the app.
// Case-system (执法系统) passwords are supplied by the user at login time and never persisted;
// only successful login history (usernames, timestamps, organ info) is remembered so sessions can be reused.
function createCredentialsVault({ userDataDir, safeStorage = null } = {}) {
  const dir = userDataDir || join(process.cwd(), ".profiles");
  const storeFile = join(dir, "credentials-v2.json");

  // Older builds stored case-system passwords in credentials.json; remove that legacy file on sight.
  try {
    const legacyFile = join(dir, "credentials.json");
    if (existsSync(legacyFile)) unlinkSync(legacyFile);
  } catch {}

  function emptyStore() {
    return { signingOverrides: {}, loginHistory: [] };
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
    return { signingOverrides: overrides, loginHistory: normalizeHistory(data.loginHistory) };
  }

  function readStore() {
    if (!existsSync(storeFile)) return emptyStore();
    try {
      const raw = JSON.parse(readFileSync(storeFile, "utf8"));
      const normalized = normalizeStore(raw);
      // Scrub legacy case passwords (caseAccounts) from disk as soon as we read the store.
      if (raw?.caseAccounts || !Array.isArray(raw?.loginHistory)) {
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
      signing: signingAccounts.publicStatus(customSign)
    };
  }

  return {
    saveSigningOverride,
    findSigningCredential,
    listLoginHistory,
    recordLoginHistory,
    listStatus,
    SEALS: signingAccounts.SEALS
  };
}

module.exports = { createCredentialsVault };
