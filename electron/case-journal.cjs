"use strict";

const { createHash } = require("node:crypto");
const { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } = require("node:fs");
const path = require("node:path");

const sha256 = (value) => createHash("sha256").update(value).digest("hex");

const emptyEntry = () => ({ caseId: "", caseNumber: "", filing: "", uploads: {}, docs: {}, jumps: {}, approval: { submitted: false, levels: 0 } });

function createCaseJournal({ userDataDir }) {
  const file = path.join(userDataDir, "case-journal.json");

  function readAll() {
    if (!existsSync(file)) return {};
    try {
      return JSON.parse(readFileSync(file, "utf8"));
    } catch (error) {
      throw new Error(`办案进度记录已损坏，为避免重复立案已停止（${file}）：${error.message}`);
    }
  }

  function save(key, entry) {
    const all = readAll();
    all[key] = entry;
    mkdirSync(userDataDir, { recursive: true });
    writeFileSync(`${file}.tmp`, JSON.stringify(all), "utf8");
    renameSync(`${file}.tmp`, file);
  }

  function open(key) {
    const entry = { ...emptyEntry(), ...readAll()[key] };
    return { key, entry, save: () => save(key, entry) };
  }

  function openByCaseId(caseId) {
    const found = Object.entries(readAll()).find(([, entry]) => entry.caseId === caseId);
    const record = open(found ? found[0] : sha256(`case|${caseId}`));
    record.entry.caseId = caseId;
    return record;
  }

  return { open, openByCaseId };
}

module.exports = { createCaseJournal, sha256 };
