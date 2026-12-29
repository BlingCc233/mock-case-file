"use strict";

const { readFile } = require("node:fs/promises");
const path = require("node:path");
const { REAL_BRIGADE, SIM_BRIGADE, getBrigadeByOrganId } = require("./data/brigade-roster.cjs");
const { sha256 } = require("./case-journal.cjs");
const { SEALS } = require("./signing-accounts.cjs");
const {
  COMPENSATION_FLOW,
  buildBasicInfoPayload,
  buildAllCompensationPayloads
} = require("./compensation-templates.cjs");

const DEFAULT_SIGN_CONCURRENCY = 4;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function runnerError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

/**
 * Run async task factories with bounded concurrency.
 * If any task throws, no further queued tasks start, all already-in-flight tasks settle cleanly
 * (so completed sibling docs persist to case-journal without dangling promises), and the first error is rethrown.
 */
async function runConcurrentPool(taskFns, concurrency = DEFAULT_SIGN_CONCURRENCY) {
  const list = Array.isArray(taskFns) ? taskFns : [];
  if (!list.length) return [];
  const limit = Math.max(1, Math.min(Number(concurrency) || DEFAULT_SIGN_CONCURRENCY, list.length));
  const results = new Array(list.length);
  let cursor = 0;
  let firstError = null;

  const worker = async () => {
    while (!firstError) {
      const idx = cursor;
      if (idx >= list.length) break;
      cursor += 1;
      try {
        results[idx] = await list[idx]();
      } catch (err) {
        if (!firstError) firstError = err;
      }
    }
  };

  await Promise.allSettled(Array.from({ length: limit }, () => worker()));
  if (firstError) throw firstError;
  return results;
}

async function mapConcurrent(items, concurrency, mapper) {
  const arr = Array.isArray(items) ? items : [];
  return runConcurrentPool(arr.map((item, idx) => () => mapper(item, idx)), concurrency);
}

function createKeyedMutex() {
  const tails = new Map();
  return async function withKeyLock(key, fn) {
    const prev = tails.get(key) || Promise.resolve();
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    const chain = prev.then(() => gate);
    tails.set(key, chain);
    await prev;
    try {
      return await fn();
    } finally {
      release();
      if (tails.get(key) === chain) tails.delete(key);
    }
  };
}

function createInMemoryJournal() {
  const store = new Map();
  const empty = () => ({ caseId: "", caseNumber: "", filing: "", uploads: {}, docs: {}, jumps: {}, approval: { submitted: false, levels: 0 } });
  return {
    open(key) {
      if (!store.has(key)) store.set(key, empty());
      return { key, entry: store.get(key), save: () => {} };
    },
    openByCaseId(caseId) {
      for (const [key, entry] of store.entries()) {
        if (entry.caseId === caseId) return { key, entry, save: () => {} };
      }
      const key = sha256(`case|${caseId}`);
      const entry = { ...empty(), caseId };
      store.set(key, entry);
      return { key, entry, save: () => {} };
    }
  };
}

function assertOrgan(mode, userInfo, who) {
  if (!mode) return getBrigadeByOrganId(userInfo?.organId);
  const expected = mode === "simulation" ? SIM_BRIGADE : REAL_BRIGADE;
  if (userInfo?.organId && userInfo.organId !== expected.organId) {
    throw runnerError(
      "ORG_MISMATCH",
      `${who}账号所属组织是「${userInfo?.organName || "未知"}」，与当前${mode === "simulation" ? "模拟" : "正式"}模式要求的「${expected.organName}」不一致，未做任何写入`
    );
  }
  return expected;
}

function createCompensationRunner({
  apiClient,
  signingClient,
  journal = createInMemoryJournal(),
  concurrency = DEFAULT_SIGN_CONCURRENCY
}) {
  const docConcurrency = Math.max(1, Number(concurrency) || DEFAULT_SIGN_CONCURRENCY);
  const onlyBusinessError = (error) => {
    if (typeof error.code !== "number") throw error;
    return null;
  };

  async function resolveUploadItem(token, record, item, defaultName, inFlight = null) {
    if (!item) return "";
    if (item.storageId) return item.storageId;
    let buffer = item.buffer;
    if (!buffer && item.base64) {
      const raw = String(item.base64).includes("base64,") ? String(item.base64).split("base64,")[1] : String(item.base64);
      buffer = Buffer.from(raw, "base64");
    }
    if (!buffer && item.filePath) {
      buffer = await readFile(item.filePath);
    }
    if (!buffer) return "";
    const digest = sha256(buffer);
    if (record.entry.uploads[digest]) return record.entry.uploads[digest];
    if (inFlight && inFlight.has(digest)) return inFlight.get(digest);

    const doUpload = (async () => {
      const fileName = item.fileName || (item.filePath ? path.basename(item.filePath) : defaultName);
      const ext = path.extname(fileName).toLowerCase();
      const mimeType = item.mimeType || (ext === ".png" ? "image/png" : "image/jpeg");
      const uploaded = await apiClient.uploadCaseFile(token, { buffer, fileName, mimeType, caseId: record.entry.caseId });
      if (!uploaded?.storageId) throw new Error(`证据上传后未返回文件编号：${fileName}`);
      record.entry.uploads[digest] = uploaded.storageId;
      record.save();
      return uploaded.storageId;
    })();

    if (inFlight) {
      inFlight.set(digest, doUpload);
      try {
        return await doUpload;
      } finally {
        inFlight.delete(digest);
      }
    }
    return doUpload;
  }

  async function saveStageForm(token, caseId, linkTypeId, formObj) {
    const current = await apiClient.getStageLinkData(token, caseId, linkTypeId).catch(onlyBusinessError);
    return apiClient.saveStageLinkData(token, {
      id: current?.id || "",
      caseBasicinfoId: caseId,
      caseLinktypeId: linkTypeId,
      formData: JSON.stringify(formObj),
      status: 1,
      tag: ""
    });
  }

  async function jumpStage(token, record, linkTypeId) {
    const { entry } = record;
    if (entry.jumps[linkTypeId]) return;
    const current = await apiClient.getCaseById(token, entry.caseId).catch(onlyBusinessError);
    if (!String(current?.completeLink || "").includes(linkTypeId)) {
      await apiClient.jumpNextStage(token, { caseId: entry.caseId, caseLinktypeId: linkTypeId, tag: "" });
    }
    entry.jumps[linkTypeId] = true;
    record.save();
  }

  function pickPdfRecord(files, docDataId = "", excludeStorageIds = null) {
    const usable = (Array.isArray(files) ? files : []).filter((f) => f && f.storageId);
    if (!usable.length) return null;
    if (docDataId) {
      const exact = usable.filter((f) => f.docDataId === docDataId);
      if (exact.length) {
        return exact.sort((a, b) => String(b.createTime || "").localeCompare(String(a.createTime || "")))[0];
      }
    }
    const filtered = excludeStorageIds && excludeStorageIds.size
      ? usable.filter((f) => !excludeStorageIds.has(f.storageId))
      : usable;
    if (!filtered.length) return null;
    if (filtered.some((f) => f.createTime)) {
      return [...filtered].sort((a, b) => String(b.createTime || "").localeCompare(String(a.createTime || "")))[0];
    }
    return filtered[0];
  }

  async function waitForDocPdf(token, caseId, docId, { docDataId = "", excludeStorageIds = null, previousStorageId = "", retries = 24 } = {}) {
    let lastPicked = null;
    const delays = [120, 180, 250, 320];
    for (let attempt = 0; attempt < retries; attempt += 1) {
      const files = await apiClient.findDocPdfFiles(token, caseId, docId);
      const picked = pickPdfRecord(files, docDataId, excludeStorageIds);
      if (picked) {
        lastPicked = {
          storageId: picked.storageId,
          createTime: picked.createTime || "",
          docDataId: picked.docDataId || docDataId
        };
        if (!previousStorageId || lastPicked.storageId !== previousStorageId) {
          return lastPicked;
        }
      }
      await sleep(delays[attempt] || 400);
    }
    if (lastPicked) return lastPicked;
    throw new Error(`文书 PDF 尚未生成 (docId=${docId})`);
  }

  const unitRecord = (record, docId, note = "") => {
    const unit = `${docId}|${note}`;
    record.entry.docs[unit] = record.entry.docs[unit] || {};
    return record.entry.docs[unit];
  };

  function collectSiblingStorageIds(record, docId, currentNote) {
    const set = new Set();
    for (const [key, rec] of Object.entries(record.entry.docs || {})) {
      if (!key.startsWith(`${docId}|`) || key === `${docId}|${currentNote}`) continue;
      if (rec?.initialStorageId) set.add(rec.initialStorageId);
      if (rec?.result?.storageId) set.add(rec.result.storageId);
    }
    return set;
  }

  async function createSignAndFinalizeDoc({
    token,
    record,
    linkTypeId,
    docId,
    docKey,
    note = "",
    docDataObj,
    status = 1,
    markComplete = true,
    allowMulti = false,
    signContext,
    onLog
  }) {
    const rec = unitRecord(record, docId, note);
    if (rec.result?.storageId) return rec.result;

    const caseId = record.entry.caseId;
    const excludeStorageIds = allowMulti ? collectSiblingStorageIds(record, docId, note) : null;

    let docDataId = rec.docDataId || "";
    if (!docDataId) {
      const existing = await apiClient.findDocDataByCaseAndDoc(token, caseId, docId).catch(onlyBusinessError);
      const found = Array.isArray(existing)
        ? (allowMulti ? existing.find((r) => r.note === note) : existing[0])
        : null;
      docDataId = found?.id || "";
    }

    const saved = await apiClient.saveDocData(token, {
      id: docDataId,
      caseBasicinfoId: caseId,
      caseDoctypeId: docId,
      docData: JSON.stringify(docDataObj),
      status,
      linkTypeId,
      note
    });
    docDataId = saved?.id || docDataId;
    rec.docDataId = docDataId;

    const pdfBefore = await waitForDocPdf(token, caseId, docId, { docDataId, excludeStorageIds });
    rec.initialStorageId = pdfBefore.storageId;
    record.save();

    let signResult = { skipped: true, placements: [] };
    if (signContext) {
      const signForm = await apiClient.requestH5SignForm(token, pdfBefore.storageId);
      signResult = await signingClient.signDocumentViaOcr({
        signForm,
        docKey,
        signContext,
        onLog
      });
    }

    const latestPdf = signResult.skipped
      ? pdfBefore
      : await waitForDocPdf(token, caseId, docId, {
        docDataId,
        excludeStorageIds,
        previousStorageId: pdfBefore.storageId,
        retries: 15
      });

    if (markComplete && docDataId) {
      await apiClient.markDocComplete(token, docDataId);
    }

    rec.result = {
      title: note || docKey,
      docKey,
      docId,
      docDataId,
      storageId: latestPdf.storageId,
      createTime: latestPdf.createTime,
      placements: signResult.placements || []
    };
    record.save();
    return rec.result;
  }

  function buildSignContext(input, brigade) {
    const isSim = brigade.mode === "simulation" || input.mode === "simulation";
    const off1 = brigade.officers.find((o) => o.name === input.mainOfficer) || brigade.officers[0];
    const off2 = brigade.officers.find((o) => o.name === input.subOfficer) || brigade.officers[1] || off1;
    const mainSigner = (isSim && input.mainSignerOverride) ? input.mainSignerOverride : (off1.defaultSignerAlias || off1.name);
    const subSigner = (isSim && input.subSignerOverride) ? input.subSignerOverride : (off2.defaultSignerAlias || off2.name);
    const isSubRecorder = input.recorder === off2.name || input.recorder === subSigner || input.recorderRole === "sub";
    const recorderName = isSubRecorder ? subSigner : mainSigner;
    return {
      mainOfficer: mainSigner,
      subOfficer: subSigner,
      recorder: recorderName,
      leader: "史正健",
      officialSeal: SEALS.YJK_OFFICIAL_SEAL
    };
  }

  async function fileCase({ record, input, token, userInfo }) {
    const { entry } = record;
    if (entry.caseId) {
      const existingCase = await apiClient.getCaseById(token, entry.caseId).catch(onlyBusinessError);
      if (existingCase && (existingCase.caseNumber || existingCase.tempNo || existingCase.id)) {
        const num = existingCase.caseNumber || existingCase.tempNo;
        entry.caseNumber = num;
        record.save();
        return num;
      }
      // Cached caseId no longer exists on server (e.g. deleted in simulation sandbox); reset cleanly.
      Object.assign(entry, { caseId: "", caseNumber: "", filing: "", uploads: {}, docs: {}, jumps: {}, approval: { submitted: false, levels: 0 } });
      record.save();
    }

    if (entry.filing === "unknown" && !input.confirmRefile) {
      throw runnerError("FILING_UNKNOWN", "上次立案请求因网络异常中断，结果未知。请先到办案系统查询是否已生成该案，确认没有后再重新立案");
    }

    const payload = buildBasicInfoPayload(input, userInfo);
    entry.filing = "unknown";
    record.save();
    let created;
    try {
      created = await apiClient.saveOrUpdateBasicInfo(token, payload);
    } catch (error) {
      if (error.code === "NOT_SENT" || typeof error.code === "number") {
        entry.filing = "";
        record.save();
        throw error;
      }
      throw runnerError("FILING_UNKNOWN", `立案请求结果未知（${error.message}）。请先到办案系统核对是否已生成该案`);
    }

    const caseId = created?.id || input.caseId;
    if (!caseId) {
      throw runnerError("FILING_UNKNOWN", "立案请求已发出但未返回案件编号，请先到办案系统查询，避免重复立案");
    }
    entry.caseId = caseId;
    entry.filing = "done";
    record.save();

    const freshCase = await apiClient.getCaseById(token, caseId);
    const caseNumber = freshCase?.caseNumber || freshCase?.tempNo;
    if (!caseNumber) {
      throw new Error(`立案后未能读取到案号 (caseId=${caseId})`);
    }
    entry.caseNumber = caseNumber;
    record.save();
    return caseNumber;
  }

  async function approveAndSignReport({
    record,
    links,
    docs,
    reportDoc,
    approveDateCn,
    input,
    brigade,
    mainToken,
    leaderToken,
    leaderUserInfo,
    signContext,
    onLog
  }) {
    const caseId = record.entry.caseId;
    const rec = unitRecord(record, docs.REPORT);
    if (rec.result?.storageId) return rec.result;
    const { approval } = record.entry;

    let reportDocDataId = rec.docDataId || "";
    if (!approval.submitted) {
      if (!reportDocDataId) {
        const ex = await apiClient.findDocDataByCaseAndDoc(mainToken, caseId, docs.REPORT).catch(onlyBusinessError);
        if (Array.isArray(ex) && ex[0]?.id) reportDocDataId = ex[0].id;
      }
      const reportSaved = await apiClient.saveDocData(mainToken, {
        id: reportDocDataId,
        caseBasicinfoId: caseId,
        caseDoctypeId: docs.REPORT,
        docData: JSON.stringify(reportDoc),
        status: 1,
        linkTypeId: links.NOTICE,
        note: ""
      });
      reportDocDataId = reportSaved?.id || reportDocDataId;
      rec.docDataId = reportDocDataId;
      record.save();
    }

    const isSim = brigade.mode === "simulation";
    const approverToken = (!isSim && leaderToken) ? leaderToken : mainToken;
    const approverUserId = (!isSim && leaderUserInfo?.id) ? leaderUserInfo.id : brigade.leader.userId;
    const approverName = (!isSim && leaderUserInfo?.nickName) ? leaderUserInfo.nickName : brigade.leader.name;
    const approvalOpinion = input.leaderOpinion || "案件事实清楚，证据确凿。同意调查结论。";

    const rolesResp = await apiClient.findApproveRoles(mainToken, caseId, docs.REPORT).catch(onlyBusinessError);
    let roleDefs = Array.isArray(rolesResp)
      ? rolesResp.filter((r) => r.returnName !== "申请" && Array.isArray(r.returnValue) && r.returnValue.length > 0)
      : [];
    if (!roleDefs.length) {
      roleDefs = [{ returnName: "赔补偿领导审批", returnValue: ["部门负责人"] }];
    }

    if (!approval.submitted) {
      const reportPdf0 = await waitForDocPdf(mainToken, caseId, docs.REPORT, { docDataId: reportDocDataId });
      const handlePersonObj = {};
      const approveRoleArr = [];
      roleDefs.forEach((rd, idx) => {
        handlePersonObj[`userIds${idx + 1}`] = approverUserId;
        approveRoleArr.push({
          approveNames: approverName,
          approveRole: Array.isArray(rd.returnValue) && rd.returnValue[0] ? rd.returnValue[0] : "赔补偿领导审批"
        });
      });
      await apiClient.submitDocForApproval(mainToken, {
        caseId,
        caseLinktypeId: links.NOTICE,
        docId: reportDocDataId,
        storageId: reportPdf0.storageId,
        handlePerson: JSON.stringify(handlePersonObj),
        approvePersonAndRoleJson: JSON.stringify(approveRoleArr)
      });
      approval.submitted = true;
      record.save();
    }

    const now = new Date();
    const stampedDateCn = approveDateCn || `${now.getFullYear()}年${String(now.getMonth() + 1).padStart(2, "0")}月${String(now.getDate()).padStart(2, "0")}日`;
    for (let lvl = (approval.levels || 0) + 1; lvl <= roleDefs.length; lvl += 1) {
      const latestRecs = await apiClient.findDocDataByCaseAndDoc(mainToken, caseId, docs.REPORT).catch(onlyBusinessError);
      const curRec = Array.isArray(latestRecs) ? latestRecs.find((r) => r.id === reportDocDataId) : null;
      if (curRec?.docProcessStatus === "已完成") break;

      await apiClient.stampApprovalOpinionToPdf(approverToken, {
        caseId,
        docDataId: reportDocDataId,
        executeHandle: 1,
        docId: docs.REPORT,
        docOpinion: approvalOpinion,
        date: stampedDateCn,
        number: String(lvl),
        noHqTaskInHq: false
      });

      const jsonApprove = lvl === 1
        ? { approveOpinions: approvalOpinion, approvePeo: approverName, approveTime: stampedDateCn, approveExecuteHandle: 1 }
        : { secondApproveOpinions: approvalOpinion, secondApprovePeo: approverName, secondApproveTime: stampedDateCn, secondApproveExecuteHandle: 1 };
      await apiClient.approveDoc(approverToken, {
        docId: reportDocDataId,
        executeHandle: "同意",
        approveOpinions: approvalOpinion,
        jsonApproveData: JSON.stringify(jsonApprove),
        approveLevel: String(lvl)
      });
      approval.levels = lvl;
      record.save();
    }
    onLog(`《案件调查报告》已由 ${approverName} 审批通过（意见：${approvalOpinion}），开始签史正健名章及大队行政公章...`);

    const reportPdfAfterApprove = await waitForDocPdf(mainToken, caseId, docs.REPORT, { docDataId: reportDocDataId });
    const reportSignForm = await apiClient.requestH5SignForm(mainToken, reportPdfAfterApprove.storageId);
    const reportSignRes = await signingClient.signDocumentViaOcr({
      signForm: reportSignForm,
      docKey: "案件调查报告",
      signContext,
      onLog
    });
    const reportPdfFinal = await waitForDocPdf(mainToken, caseId, docs.REPORT, {
      docDataId: reportDocDataId,
      previousStorageId: reportPdfAfterApprove.storageId,
      retries: 15
    });

    rec.result = {
      title: "案件调查报告",
      docKey: "案件调查报告",
      docId: docs.REPORT,
      docDataId: reportDocDataId,
      storageId: reportPdfFinal.storageId,
      createTime: reportPdfFinal.createTime,
      placements: reportSignRes.placements || []
    };
    record.save();
    return rec.result;
  }

  async function prepareCaseForParty({
    input,
    mainToken,
    mainUserInfo,
    leaderToken,
    leaderUserInfo,
    onProgress = () => {}
  }) {
    const brigade = assertOrgan(input.mode, mainUserInfo, "主办");
    if (brigade.mode !== "simulation" && leaderUserInfo) {
      assertOrgan(input.mode, leaderUserInfo, "审批");
    }
    const signContext = buildSignContext(input, brigade);
    const record = journal.open(sha256([
      brigade.organId,
      String(input.partyIdNo || "").trim().toUpperCase(),
      String(input.vehicleShipId || "").trim().toUpperCase(),
      String(input.afsj || "").trim()
    ].join("|")));

    const logs = [];
    const TOTAL_STEPS = 14;
    let currentStep = 1;
    const emit = (title, detail = "", extra = {}) => {
      const entry = { ts: new Date().toISOString(), step: currentStep, totalSteps: TOTAL_STEPS, title, detail, ...extra };
      logs.push(entry);
      onProgress(entry);
    };

    try {
      // Step 1: Case filing
      emit("自动立案并提交基本信息与路损明细", record.entry.caseId ? "检测到上次未完结进度，继续办理同一案件..." : "正在提交基本信息及路产损坏清单...");
      const caseNumber = await fileCase({ record, input, token: mainToken, userInfo: mainUserInfo });
      const caseId = record.entry.caseId;
      emit("自动立案并提交基本信息与路损明细", `立案成功：${caseNumber} (caseId=${caseId})`);

      // Step 2: Upload evidence concurrently (preserving exact order)
      currentStep = 2;
      emit("批量上传驾驶证/行驶证、现场照片与勘验示意图", "正在并发上传证件照片（合并归入《行驶证》附件）、现场照片与勘验示意图...");
      const ev = input.evidence || {};
      const inFlightUploads = new Map();
      const uploadTasks = [
        ...(ev.driverLicensePhotos || []).map((item, i) => ({ group: "license", item, name: `驾驶证-${i + 1}.jpg` })),
        ...(ev.vehicleLicensePhotos || []).map((item, i) => ({ group: "license", item, name: `行驶证-${i + 1}.jpg` })),
        ...(ev.scenePhotos || []).map((item, i) => ({ group: "scene", item, name: `现场照片-${i + 1}.jpg` })),
        ...(ev.sketchPhoto ? [{ group: "sketch", item: ev.sketchPhoto, name: "现场勘验示意图.jpg" }] : [])
      ];
      const uploadedItems = await mapConcurrent(uploadTasks, docConcurrency, async (t) => ({
        group: t.group,
        note: t.item?.note || "",
        sid: await resolveUploadItem(mainToken, record, t.item, t.name, inFlightUploads)
      }));
      const combinedLicenseSids = uploadedItems.filter((x) => x.group === "license" && x.sid).map((x) => x.sid);
      const uploadedScenePhotos = uploadedItems.filter((x) => x.group === "scene" && x.sid).map((x) => ({ storageId: x.sid, note: x.note }));
      const sketchStorageId = uploadedItems.find((x) => x.group === "sketch" && x.sid)?.sid || "";
      emit("批量上传驾驶证/行驶证、现场照片与勘验示意图", `证据上传完毕：《行驶证》合并照片 ${combinedLicenseSids.length} 张，现场照片 ${uploadedScenePhotos.length} 张，示意图 ${sketchStorageId ? 1 : 0} 张`);

      const templates = buildAllCompensationPayloads({ input, caseNumber, brigade });
      const { links, docs } = COMPENSATION_FLOW;
      const completedDocs = new Array(12);
      // Per-docId lock guarantees multi-instance documents sharing a docId (such as the two 送达回证)
      // never race on findByCaseIdAndDocId / sibling storageId exclusion, while distinct docIds run in full parallel.
      const withDocLock = createKeyedMutex();
      let finishedDocCount = 0;

      const makeStandardDocTask = (index, partyMeta, docOptions) => () =>
        withDocLock(docOptions.docId, async () => {
          const label = docOptions.note || docOptions.docKey;
          emit(`制作并电签《${label}》`, "", { docIndex: index, docState: "active" });
          try {
            const res = await createSignAndFinalizeDoc({
              token: mainToken,
              record,
              signContext,
              onLog: (msg) => emit(`《${label}》电签`, msg, { docIndex: index, docState: "active" }),
              ...docOptions
            });
            completedDocs[index] = { ...res, ...partyMeta };
            finishedDocCount += 1;
            currentStep = Math.min(TOTAL_STEPS, 2 + finishedDocCount);
            emit(`《${label}》已完成`, "", { docIndex: index, docState: "done" });
          } catch (err) {
            emit(`《${label}》中断`, err.message, { docIndex: index, docState: "failed" });
            throw err;
          }
        });

      // Stage 1: 调查类文书（5 份不同 docId 文书并发制卷与电签）
      await apiClient.unlockStage(mainToken, caseId, links.INVESTIGATION);
      await saveStageForm(mainToken, caseId, links.INVESTIGATION, templates.stageForms.INVESTIGATION);

      await runConcurrentPool([
        makeStandardDocTask(0, { partyHandSignRequired: true, partySignRole: "被询问人签名（每页底部手签+手印）" }, {
          linkTypeId: links.INVESTIGATION, docId: docs.INQUIRY, docKey: "询问笔录", note: "询问笔录（当事人)(第1次)", docDataObj: templates.docs.inquiryDoc
        }),
        makeStandardDocTask(1, { partyHandSignRequired: true, partySignRole: "当事人栏手签+手印" }, {
          linkTypeId: links.INVESTIGATION, docId: docs.INQUEST, docKey: "公路赔（补）偿案件勘验检查笔录", docDataObj: templates.docs.inquestDoc
        }),
        makeStandardDocTask(2, { partyHandSignRequired: true, partySignRole: "当事人或代理人签名+手印" }, {
          linkTypeId: links.INVESTIGATION, docId: docs.ATTACHMENT, docKey: "行驶证", note: "行驶证", docDataObj: templates.docs.makeAttachmentDoc("行驶证", combinedLicenseSids)
        }),
        makeStandardDocTask(3, { partyHandSignRequired: true, partySignRole: "当事人或代理人签字+手印" }, {
          linkTypeId: links.INVESTIGATION, docId: docs.SCENE_PHOTO, docKey: "现场照片", docDataObj: templates.docs.makeScenePhotoDoc(uploadedScenePhotos)
        }),
        makeStandardDocTask(4, { partyHandSignRequired: true, partySignRole: "当事人或其代理人签名+手印" }, {
          linkTypeId: links.INVESTIGATION, docId: docs.SKETCH, docKey: "现场勘验示意图", docDataObj: templates.docs.makeSketchDoc(sketchStorageId, ev.sketchDesc || "")
        })
      ], docConcurrency);
      await jumpStage(mainToken, record, links.INVESTIGATION);

      // Stage 2: 赔补偿通知 + 案件调查报告审批（6 份文书并发制卷电签；两份同 docId《送达回证》自动按锁保序防串号）
      await apiClient.unlockStage(mainToken, caseId, links.NOTICE);
      await saveStageForm(mainToken, caseId, links.NOTICE, templates.stageForms.NOTICE);

      const makeReportTask = () => () =>
        withDocLock(docs.REPORT, async () => {
          emit("制作《案件调查报告》并执行大队长审批与行政章电签", "", { docIndex: 5, docState: "active" });
          try {
            const reportRes = await approveAndSignReport({
              record, links, docs, reportDoc: templates.docs.investigationReportDoc,
              approveDateCn: templates.timeline.handleDateCn,
              input, brigade,
              mainToken, leaderToken, leaderUserInfo, signContext,
              onLog: (msg) => emit("《案件调查报告》审批与电签", msg, { docIndex: 5, docState: "active" })
            });
            completedDocs[5] = { ...reportRes, partyHandSignRequired: false };
            finishedDocCount += 1;
            currentStep = Math.min(TOTAL_STEPS, 2 + finishedDocCount);
            emit("《案件调查报告》已完成", "", { docIndex: 5, docState: "done" });
          } catch (err) {
            emit("《案件调查报告》中断", err.message, { docIndex: 5, docState: "failed" });
            throw err;
          }
        });

      const makeDeliveryPairTask = () => async () => {
        // Chain the two 送达回证 inside a single pool worker slot so they never tie up two worker slots waiting on the same docId lock
        await makeStandardDocTask(9, { partyHandSignRequired: true, partySignRole: "收件人签章栏手签+手印" }, {
          linkTypeId: links.NOTICE, docId: docs.DELIVERY, docKey: "送达回证", note: "送达回证（公路赔（补）偿通知书）", allowMulti: true, docDataObj: templates.docs.makeDeliveryDoc("公路赔（补）偿通知书")
        })();
        await makeStandardDocTask(10, { partyHandSignRequired: true, partySignRole: "收件人签章栏手签+手印" }, {
          linkTypeId: links.NOTICE, docId: docs.DELIVERY, docKey: "送达回证", note: "送达回证（公路路产损坏赔（补）偿清单）", allowMulti: true, docDataObj: templates.docs.makeDeliveryDoc("公路路产损坏赔（补）偿清单")
        })();
      };

      await runConcurrentPool([
        makeReportTask(),
        makeStandardDocTask(6, { partyHandSignRequired: false }, {
          linkTypeId: links.NOTICE, docId: docs.NOTICE, docKey: "公路赔（补）偿通知书", docDataObj: templates.docs.noticeDoc
        }),
        makeStandardDocTask(7, { partyHandSignRequired: false }, {
          linkTypeId: links.NOTICE, docId: docs.NOTICE_STUB, docKey: "公路赔（补）偿通知书（存根）", docDataObj: templates.docs.noticeStubDoc
        }),
        makeStandardDocTask(8, { partyHandSignRequired: true, partySignRole: "当事人（当事人代理人）手签+手印" }, {
          linkTypeId: links.NOTICE, docId: docs.DAMAGE_LIST, docKey: "公路路产损坏赔（补）偿清单（新DT）", docDataObj: templates.docs.damageListDoc
        }),
        makeDeliveryPairTask()
      ], docConcurrency);
      await jumpStage(mainToken, record, links.NOTICE);

      // Stage 3: 陈述申辩【赔补偿】（留给当事人手签，不盖执法章）
      await apiClient.unlockStage(mainToken, caseId, links.PARTY_RIGHTS);
      await saveStageForm(mainToken, caseId, links.PARTY_RIGHTS, templates.stageForms.PARTY_RIGHTS);
      await makeStandardDocTask(11, { partyHandSignRequired: true, partySignRole: "承诺人处手签+手印" }, {
        linkTypeId: links.PARTY_RIGHTS, docId: docs.WAIVER, docKey: "放弃陈述、申辩、听证权利承诺书-公路赔补偿",
        docDataObj: templates.docs.waiverDoc, status: 2, signContext: null
      })();

      currentStep = TOTAL_STEPS;
      const partyChecklist = completedDocs.filter((d) => d && d.partyHandSignRequired);
      emit("前置办案与电签完成（等待当事人签字）", `已完成 ${completedDocs.length} 份文书，其中 ${partyChecklist.length} 份留有当事人签字区`);

      return {
        ok: true,
        status: "AWAITING_PARTY_SIGN",
        stage: "AWAITING_PARTY_SIGN",
        caseId,
        caseNumber,
        payTotal: templates.loss.payTotal,
        amountword: templates.loss.amountword,
        signContext,
        completedDocs,
        partyChecklist,
        logs
      };
    } catch (error) {
      error.caseRef = record.entry.caseNumber || record.entry.caseId || "";
      throw error;
    }
  }

  async function finalizeCaseArchive({
    caseId,
    input,
    paymentInput = {},
    mainToken,
    mainUserInfo,
    onProgress = () => {}
  }) {
    const TOTAL = 5;
    const emit = (step, title, detail = "") => onProgress({ ts: new Date().toISOString(), step, totalSteps: TOTAL, title, detail });
    const brigade = assertOrgan(input.mode, mainUserInfo, "主办");
    const record = journal.openByCaseId(caseId);
    const freshCase = await apiClient.getCaseById(mainToken, caseId);
    if (freshCase?.organId && freshCase.organId !== brigade.organId) {
      throw runnerError("ORG_MISMATCH", "案件所属组织与当前模式不一致，未做任何写入");
    }
    const caseNumber = freshCase?.caseNumber || freshCase?.tempNo || "";
    const signContext = buildSignContext(input, brigade);
    const templates = buildAllCompensationPayloads({ input, paymentInput, caseNumber, brigade });

    // 1. Advance Stage 3 -> Stage 4 (收缴赔补偿款) & create 收费凭据表
    emit(1, "推进至【收缴赔补偿款】并生成《收费凭据表》");
    await jumpStage(mainToken, record, COMPENSATION_FLOW.links.PARTY_RIGHTS);
    await apiClient.unlockStage(mainToken, caseId, COMPENSATION_FLOW.links.PAYMENT);
    await saveStageForm(mainToken, caseId, COMPENSATION_FLOW.links.PAYMENT, templates.stageForms.PAYMENT);

    const voucherSid = paymentInput.voucherPhoto
      ? await resolveUploadItem(mainToken, record, paymentInput.voucherPhoto, "非税缴款书.jpg")
      : "";
    const voucherRes = await createSignAndFinalizeDoc({
      token: mainToken,
      record,
      linkTypeId: COMPENSATION_FLOW.links.PAYMENT,
      docId: COMPENSATION_FLOW.docs.VOUCHER,
      docKey: "收费凭据表",
      docDataObj: templates.docs.makeVoucherDoc({
        payTime: paymentInput.payTime,
        payNumber: paymentInput.payNumber,
        voucherStorageId: voucherSid
      }),
      status: 2,
      markComplete: true,
      signContext: null
    });

    // 2. Advance Stage 4 -> Stage 5 (结案登记【赔补偿】)
    emit(2, "推进至【结案登记】并制作电签《公路赔（补）偿案件结案报告》");
    await jumpStage(mainToken, record, COMPENSATION_FLOW.links.PAYMENT);
    await apiClient.unlockStage(mainToken, caseId, COMPENSATION_FLOW.links.CLOSING);
    await saveStageForm(mainToken, caseId, COMPENSATION_FLOW.links.CLOSING, templates.stageForms.CLOSING);

    const closingRec = unitRecord(record, COMPENSATION_FLOW.docs.CLOSING_REPORT);
    let closingPlacements = closingRec.result?.placements || [];
    if (!closingRec.result?.storageId) {
      const closingPdf = await waitForDocPdf(mainToken, caseId, COMPENSATION_FLOW.docs.CLOSING_REPORT);
      const closingSignForm = await apiClient.requestH5SignForm(mainToken, closingPdf.storageId);
      const closingSignRes = await signingClient.signDocumentViaOcr({
        signForm: closingSignForm,
        docKey: "公路赔（补）偿案件结案报告",
        signContext,
        onLog: (m) => emit(2, "结案报告电签", m)
      });
      const closingFinal = await waitForDocPdf(mainToken, caseId, COMPENSATION_FLOW.docs.CLOSING_REPORT, {
        previousStorageId: closingPdf.storageId,
        retries: 15
      });
      closingPlacements = closingSignRes.placements || [];
      closingRec.result = { storageId: closingFinal.storageId, placements: closingPlacements };
      record.save();
    }
    await jumpStage(mainToken, record, COMPENSATION_FLOW.links.CLOSING);

    // 3. Stage 6: 归档【赔补偿】 -> 赔补偿备考表
    emit(3, "制作并电签《赔补偿备考表》");
    const catalogBefore = await apiClient.previewDocCatalog(mainToken, caseId);
    const maxPage = (Array.isArray(catalogBefore) ? catalogBefore : []).reduce((mx, item) => {
      const nums = String(item.page || "").match(/\d+/g);
      if (!nums) return mx;
      return Math.max(mx, ...nums.map(Number));
    }, 15);
    const archivePayloads = templates.docs.makeArchivePayloads({
      totalPages: maxPage,
      photoPages: Math.max(1, (input.evidence?.scenePhotos || []).length || 1),
      sketchPages: 1,
      closeDateStr: templates.timeline.closeTime
    });

    const backupRes = await createSignAndFinalizeDoc({
      token: mainToken,
      record,
      linkTypeId: COMPENSATION_FLOW.links.ARCHIVE,
      docId: COMPENSATION_FLOW.docs.ARCHIVE_BACKUP,
      docKey: "赔补偿备考表",
      docDataObj: archivePayloads.backupDoc,
      status: 2,
      markComplete: true,
      signContext,
      onLog: (m) => emit(3, "备考表电签", m)
    });

    // 4. Save 卷宗封面 & sync electronic catalog
    emit(4, "保存《卷宗封面》并生成电子归档案卷");
    await saveStageForm(mainToken, caseId, COMPENSATION_FLOW.links.ARCHIVE, archivePayloads.coverForm);
    try {
      const autoCat = await apiClient.findAutoCatalog(mainToken, caseId);
      if (Array.isArray(autoCat) && autoCat.length) {
        await apiClient.saveDocCatalogList(mainToken, templates.docs.calibrateCatalogDates(autoCat));
      }
    } catch {}

    const archivedCase = await apiClient.getCaseById(mainToken, caseId);
    const finalCatalog = await apiClient.previewDocCatalog(mainToken, caseId);
    emit(5, "电子归档完成", `${caseNumber} 当前状态：${archivedCase?.caseStatus || "已归档"}（共 ${(finalCatalog || []).length} 项卷宗材料）`);

    return {
      ok: true,
      caseId,
      caseNumber,
      caseStatus: archivedCase?.caseStatus || "已归档",
      closeDate: archivedCase?.closeDate || "",
      voucherDoc: voucherRes,
      closingPlacements,
      backupDoc: backupRes,
      catalog: finalCatalog
    };
  }

  return {
    prepareCaseForParty,
    finalizeCaseArchive
  };
}

module.exports = { createCompensationRunner, runConcurrentPool, DEFAULT_SIGN_CONCURRENCY };
