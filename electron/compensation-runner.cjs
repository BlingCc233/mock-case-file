"use strict";

const { readFile } = require("node:fs/promises");
const path = require("node:path");
const { getBrigadeByOrganId } = require("./data/brigade-roster.cjs");
const { SEALS } = require("./signing-accounts.cjs");
const {
  COMPENSATION_FLOW,
  buildBasicInfoPayload,
  buildAllCompensationPayloads
} = require("./compensation-templates.cjs");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function createCompensationRunner({ apiClient, signingClient }) {
  async function resolveUploadItem(token, caseId, item, defaultName) {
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
    const fileName = item.fileName || (item.filePath ? path.basename(item.filePath) : defaultName);
    const ext = path.extname(fileName).toLowerCase();
    const mimeType = item.mimeType || (ext === ".png" ? "image/png" : "image/jpeg");
    const uploaded = await apiClient.uploadCaseFile(token, { buffer, fileName, mimeType, caseId });
    return uploaded.storageId;
  }

  async function saveStageForm(token, caseId, linkTypeId, formObj) {
    let existingId = "";
    try {
      const cur = await apiClient.getStageLinkData(token, caseId, linkTypeId);
      if (cur && cur.id) existingId = cur.id;
    } catch {}
    return apiClient.saveStageLinkData(token, {
      id: existingId,
      caseBasicinfoId: caseId,
      caseLinktypeId: linkTypeId,
      formData: JSON.stringify(formObj),
      status: 1,
      tag: ""
    });
  }

  async function waitForDocStorageId(token, caseId, docId, docDataId = "", retries = 10) {
    for (let attempt = 0; attempt < retries; attempt += 1) {
      const files = await apiClient.findDocPdfFiles(token, caseId, docId);
      if (Array.isArray(files) && files.length) {
        const exact = docDataId ? files.find((f) => f.docDataId === docDataId && f.storageId) : null;
        const picked = exact || files[0];
        if (picked?.storageId) return { storageId: picked.storageId, createTime: picked.createTime || "" };
      }
      await sleep(500);
    }
    throw new Error(`文书 PDF 尚未生成 (docId=${docId})`);
  }

  async function createSignAndFinalizeDoc({
    token,
    caseId,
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
    let existingId = "";
    if (!allowMulti) {
      try {
        const existing = await apiClient.findDocDataByCaseAndDoc(token, caseId, docId);
        if (Array.isArray(existing) && existing[0]?.id) existingId = existing[0].id;
      } catch {}
    }

    const saved = await apiClient.saveDocData(token, {
      id: existingId,
      caseBasicinfoId: caseId,
      caseDoctypeId: docId,
      docData: JSON.stringify(docDataObj),
      status,
      linkTypeId,
      note
    });
    const docDataId = saved?.id || existingId;
    const pdfMeta = await waitForDocStorageId(token, caseId, docId, docDataId);

    let signResult = { skipped: true, placements: [] };
    if (signContext) {
      const signForm = await apiClient.requestH5SignForm(token, pdfMeta.storageId);
      signResult = await signingClient.signDocumentViaOcr({
        signForm,
        docKey,
        signContext,
        onLog
      });
    }

    if (markComplete && docDataId) {
      await apiClient.markDocComplete(token, docDataId);
    }

    // Re-read storageId after signing callback
    const latestPdf = await waitForDocStorageId(token, caseId, docId, docDataId);
    return {
      title: note || docKey,
      docKey,
      docId,
      docDataId,
      storageId: latestPdf.storageId,
      createTime: latestPdf.createTime,
      placements: signResult.placements || []
    };
  }

  function buildSignContext(input, brigade) {
    // Dynamically map selected mainOfficer, subOfficer, and recorder to their personal H5 seals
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

  /**
   * Phase A: One-click full automation from Case Registration -> Stage 1 -> Stage 2 (incl. Leader Approval & Unit Official Seal) -> Stage 3,
   * stopping cleanly with all documents filled & electronically signed, ready for the party to hand-sign on the tablet.
   */
  async function prepareCaseForParty({
    input,
    mainToken,
    mainUserInfo,
    leaderToken,
    leaderUserInfo,
    onProgress = () => {}
  }) {
    const brigade = getBrigadeByOrganId(mainUserInfo?.organId || input.organId);
    const signContext = buildSignContext(input, brigade);
    const logs = [];
    const emit = (step, totalSteps, title, detail = "") => {
      const entry = { ts: new Date().toISOString(), step, totalSteps, title, detail };
      logs.push(entry);
      onProgress(entry);
    };
    const logLine = (msg) => emit(currentStep, TOTAL_STEPS, currentTitle, msg);
    const TOTAL_STEPS = 14;
    let currentStep = 1;
    let currentTitle = "准备立案";

    // Step 1: Create & submit Basic Info + Road Damages -> immediate formal caseNumber
    currentStep = 1;
    currentTitle = "自动立案并提交基本信息与路损明细";
    emit(1, TOTAL_STEPS, currentTitle, "正在提交基本信息及路产损坏清单...");
    const basicPayload = buildBasicInfoPayload(input, mainUserInfo);
    const created = await apiClient.saveOrUpdateBasicInfo(mainToken, basicPayload);
    const caseId = created?.id || input.caseId;
    if (!caseId) throw new Error("立案失败：未返回 caseId");
    const freshCase = await apiClient.getCaseById(mainToken, caseId);
    const caseNumber = freshCase.caseNumber || freshCase.tempNo;
    emit(1, TOTAL_STEPS, currentTitle, `立案成功：${caseNumber} (caseId=${caseId})`);

    // Step 2: Upload categorized evidence photos
    // Per brigade standard (Case #60): 证据材料附件 ONLY creates ONE "行驶证" entry containing BOTH 驾驶证 and 行驶证 photos!
    currentStep = 2;
    currentTitle = "批量上传驾驶证/行驶证、现场照片与勘验示意图";
    emit(2, TOTAL_STEPS, currentTitle, "正在上传证件照片（合并归入《行驶证》附件）、现场照片与勘验示意图...");
    const ev = input.evidence || {};
    const combinedLicenseSids = [];
    for (const [tag, list] of [
      ["驾驶证", ev.driverLicensePhotos || []],
      ["行驶证", ev.vehicleLicensePhotos || []]
    ]) {
      for (let i = 0; i < list.length; i += 1) {
        const sid = await resolveUploadItem(mainToken, caseId, list[i], `${tag}-${i + 1}.jpg`);
        if (sid) combinedLicenseSids.push(sid);
      }
    }
    const uploadedScenePhotos = [];
    for (let i = 0; i < (ev.scenePhotos || []).length; i += 1) {
      const item = ev.scenePhotos[i];
      const sid = await resolveUploadItem(mainToken, caseId, item, `现场照片-${i + 1}.jpg`);
      if (sid) uploadedScenePhotos.push({ storageId: sid, note: item.note || "" });
    }
    const sketchStorageId = ev.sketchPhoto
      ? await resolveUploadItem(mainToken, caseId, ev.sketchPhoto, "现场勘验示意图.jpg")
      : "";
    emit(2, TOTAL_STEPS, currentTitle, `证据上传完毕：《行驶证》合并照片 ${combinedLicenseSids.length} 张，现场照片 ${uploadedScenePhotos.length} 张，示意图 ${sketchStorageId ? 1 : 0} 张`);

    const templates = buildAllCompensationPayloads({ input, caseNumber, brigade });
    const completedDocs = [];

    // Step 3: Unlock & Save Stage 1 (调查类文书【赔补偿】)
    currentStep = 3;
    currentTitle = "保存【调查类文书】环节并生成询问笔录";
    emit(3, TOTAL_STEPS, currentTitle, "正在解锁并保存调查类文书环节...");
    await apiClient.unlockStage(mainToken, caseId, COMPENSATION_FLOW.links.INVESTIGATION);
    await saveStageForm(mainToken, caseId, COMPENSATION_FLOW.links.INVESTIGATION, templates.stageForms.INVESTIGATION);

    // 3b. 询问笔录 + OCR 2-page signing
    const inquiryRes = await createSignAndFinalizeDoc({
      token: mainToken,
      caseId,
      linkTypeId: COMPENSATION_FLOW.links.INVESTIGATION,
      docId: COMPENSATION_FLOW.docs.INQUIRY,
      docKey: "询问笔录",
      note: "询问笔录（当事人)(第1次)",
      docDataObj: templates.docs.inquiryDoc,
      signContext,
      onLog: logLine
    });
    completedDocs.push({ ...inquiryRes, partyHandSignRequired: true, partySignRole: "被询问人签名（每页底部手签+手印）" });

    // Step 4: 公路赔（补）偿案件勘验检查笔录 + OCR signing
    currentStep = 4;
    currentTitle = "制作并电签《公路赔（补）偿案件勘验检查笔录》";
    emit(4, TOTAL_STEPS, currentTitle);
    const inquestRes = await createSignAndFinalizeDoc({
      token: mainToken,
      caseId,
      linkTypeId: COMPENSATION_FLOW.links.INVESTIGATION,
      docId: COMPENSATION_FLOW.docs.INQUEST,
      docKey: "公路赔（补）偿案件勘验检查笔录",
      docDataObj: templates.docs.inquestDoc,
      signContext,
      onLog: logLine
    });
    completedDocs.push({ ...inquestRes, partyHandSignRequired: true, partySignRole: "当事人栏手签+手印" });

    // Step 5: 证据材料附件 — 仅生成唯一一个《行驶证》条目，内部同时放入驾驶证+行驶证照片 + OCR 电签
    currentStep = 5;
    currentTitle = "制作并电签《证据材料附件 — 行驶证》（含驾驶证+行驶证照片）";
    emit(5, TOTAL_STEPS, currentTitle);
    const attRes = await createSignAndFinalizeDoc({
      token: mainToken,
      caseId,
      linkTypeId: COMPENSATION_FLOW.links.INVESTIGATION,
      docId: COMPENSATION_FLOW.docs.ATTACHMENT,
      docKey: "行驶证",
      note: "行驶证",
      allowMulti: false,
      docDataObj: templates.docs.makeAttachmentDoc("行驶证", combinedLicenseSids),
      signContext,
      onLog: logLine
    });
    completedDocs.push({ ...attRes, partyHandSignRequired: true, partySignRole: "当事人或代理人签名+手印" });

    // Step 6: 现场照片 + OCR signing
    currentStep = 6;
    currentTitle = "制作并电签《现场照片》";
    emit(6, TOTAL_STEPS, currentTitle);
    const sceneRes = await createSignAndFinalizeDoc({
      token: mainToken,
      caseId,
      linkTypeId: COMPENSATION_FLOW.links.INVESTIGATION,
      docId: COMPENSATION_FLOW.docs.SCENE_PHOTO,
      docKey: "现场照片",
      docDataObj: templates.docs.makeScenePhotoDoc(uploadedScenePhotos),
      signContext,
      onLog: logLine
    });
    completedDocs.push({ ...sceneRes, partyHandSignRequired: true, partySignRole: "当事人或代理人签字+手印" });

    // Step 7: 现场勘验示意图 + OCR signing + Advance Stage 1 -> Stage 2
    currentStep = 7;
    currentTitle = "制作并电签《现场勘验示意图》并推进至【赔补偿通知】";
    emit(7, TOTAL_STEPS, currentTitle);
    const sketchRes = await createSignAndFinalizeDoc({
      token: mainToken,
      caseId,
      linkTypeId: COMPENSATION_FLOW.links.INVESTIGATION,
      docId: COMPENSATION_FLOW.docs.SKETCH,
      docKey: "现场勘验示意图",
      docDataObj: templates.docs.makeSketchDoc(sketchStorageId, ev.sketchDesc || ""),
      signContext,
      onLog: logLine
    });
    completedDocs.push({ ...sketchRes, partyHandSignRequired: true, partySignRole: "当事人或其代理人签名+手印" });

    await apiClient.jumpNextStage(mainToken, {
      caseId,
      caseLinktypeId: COMPENSATION_FLOW.links.INVESTIGATION,
      tag: ""
    });

    // Step 8: Unlock & Save Stage 2 (赔补偿通知) + Create & Approve & Sign《案件调查报告》
    currentStep = 8;
    currentTitle = "制作《案件调查报告》并执行大队长审批与行政章电签";
    emit(8, TOTAL_STEPS, currentTitle, "正在保存赔补偿通知环节并提交领导审批...");
    await apiClient.unlockStage(mainToken, caseId, COMPENSATION_FLOW.links.NOTICE);
    await saveStageForm(mainToken, caseId, COMPENSATION_FLOW.links.NOTICE, templates.stageForms.NOTICE);

    // Save 案件调查报告
    let existingReportId = "";
    try {
      const ex = await apiClient.findDocDataByCaseAndDoc(mainToken, caseId, COMPENSATION_FLOW.docs.REPORT);
      if (Array.isArray(ex) && ex[0]?.id) existingReportId = ex[0].id;
    } catch {}
    const reportSaved = await apiClient.saveDocData(mainToken, {
      id: existingReportId,
      caseBasicinfoId: caseId,
      caseDoctypeId: COMPENSATION_FLOW.docs.REPORT,
      docData: JSON.stringify(templates.docs.investigationReportDoc),
      status: 1,
      linkTypeId: COMPENSATION_FLOW.links.NOTICE,
      note: ""
    });
    const reportDocDataId = reportSaved?.id || existingReportId;
    const reportPdf0 = await waitForDocStorageId(mainToken, caseId, COMPENSATION_FLOW.docs.REPORT, reportDocDataId);

    // Determine approver (in official brigade: 史正健 via leaderToken; in simulation brigade: 韵家口高大)
    const isSim = brigade.mode === "simulation";
    const approverToken = (!isSim && leaderToken) ? leaderToken : mainToken;
    const approverUserId = (!isSim && leaderUserInfo?.id) ? leaderUserInfo.id : brigade.leader.userId;
    const approverName = (!isSim && leaderUserInfo?.nickName) ? leaderUserInfo.nickName : brigade.leader.name;
    const approvalOpinion = input.leaderOpinion || "案件事实清楚，证据确凿。同意调查结论。";

    // Query actual approval roles configured for this document (exclude the '申请' applicant node)
    let roleDefs = [];
    try {
      const rolesResp = await apiClient.findApproveRoles(mainToken, caseId, COMPENSATION_FLOW.docs.REPORT);
      if (Array.isArray(rolesResp) && rolesResp.length) {
        roleDefs = rolesResp.filter((r) => r.returnName !== "申请" && Array.isArray(r.returnValue) && r.returnValue.length > 0);
      }
    } catch {}
    if (!roleDefs.length) {
      roleDefs = [{ returnName: "赔补偿领导审批", returnValue: ["部门负责人"] }];
    }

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
      caseLinktypeId: COMPENSATION_FLOW.links.NOTICE,
      docId: reportDocDataId,
      storageId: reportPdf0.storageId,
      handlePerson: JSON.stringify(handlePersonObj),
      approvePersonAndRoleJson: JSON.stringify(approveRoleArr)
    });

    const nowCnDate = `${new Date().getFullYear()}年${String(new Date().getMonth() + 1).padStart(2, "0")}月${String(new Date().getDate()).padStart(2, "0")}日`;
    for (let lvl = 1; lvl <= roleDefs.length; lvl += 1) {
      const latestRecs = await apiClient.findDocDataByCaseAndDoc(mainToken, caseId, COMPENSATION_FLOW.docs.REPORT);
      const curRec = Array.isArray(latestRecs) ? latestRecs.find((r) => r.id === reportDocDataId) : null;
      if (curRec?.docProcessStatus === "已完成") break;

      // Crucial Qinghai step (dzqzSh): render leader's approval comment & date directly onto the PDF before workflow commit!
      await apiClient.stampApprovalOpinionToPdf(approverToken, {
        caseId,
        docDataId: reportDocDataId,
        executeHandle: 1,
        docId: COMPENSATION_FLOW.docs.REPORT,
        docOpinion: approvalOpinion,
        date: nowCnDate,
        number: String(lvl),
        noHqTaskInHq: false
      });

      const jsonApprove = lvl === 1
        ? { approveOpinions: approvalOpinion, approvePeo: approverName, approveTime: nowCnDate, approveExecuteHandle: 1 }
        : { secondApproveOpinions: approvalOpinion, secondApprovePeo: approverName, secondApproveTime: nowCnDate, secondApproveExecuteHandle: 1 };
      await apiClient.approveDoc(approverToken, {
        docId: reportDocDataId,
        executeHandle: "同意",
        approveOpinions: approvalOpinion,
        jsonApproveData: JSON.stringify(jsonApprove),
        approveLevel: String(lvl)
      });
    }
    emit(8, TOTAL_STEPS, currentTitle, `《案件调查报告》已由 ${approverName} 审批通过（意见：${approvalOpinion}），开始签史正健名章及大队行政公章...`);

    const reportPdfAfterApprove = await waitForDocStorageId(mainToken, caseId, COMPENSATION_FLOW.docs.REPORT, reportDocDataId);
    const reportSignForm = await apiClient.requestH5SignForm(mainToken, reportPdfAfterApprove.storageId);
    const reportSignRes = await signingClient.signDocumentViaOcr({
      signForm: reportSignForm,
      docKey: "案件调查报告",
      signContext,
      onLog: logLine
    });
    const reportPdfFinal = await waitForDocStorageId(mainToken, caseId, COMPENSATION_FLOW.docs.REPORT, reportDocDataId);
    completedDocs.push({
      title: "案件调查报告",
      docKey: "案件调查报告",
      docId: COMPENSATION_FLOW.docs.REPORT,
      docDataId: reportDocDataId,
      storageId: reportPdfFinal.storageId,
      placements: reportSignRes.placements || [],
      partyHandSignRequired: false
    });

    // Step 9: 公路赔（补）偿通知书 + 大队行政章
    currentStep = 9;
    currentTitle = "制作并加盖大队行政章《公路赔（补）偿通知书》";
    emit(9, TOTAL_STEPS, currentTitle);
    const noticeRes = await createSignAndFinalizeDoc({
      token: mainToken,
      caseId,
      linkTypeId: COMPENSATION_FLOW.links.NOTICE,
      docId: COMPENSATION_FLOW.docs.NOTICE,
      docKey: "公路赔（补）偿通知书",
      docDataObj: templates.docs.noticeDoc,
      signContext,
      onLog: logLine
    });
    completedDocs.push({ ...noticeRes, partyHandSignRequired: false });

    // Step 10: 公路赔（补）偿通知书（存根） + 2执行人名章 + 大队行政章
    currentStep = 10;
    currentTitle = "制作并电签《公路赔（补）偿通知书（存根）》";
    emit(10, TOTAL_STEPS, currentTitle);
    const stubRes = await createSignAndFinalizeDoc({
      token: mainToken,
      caseId,
      linkTypeId: COMPENSATION_FLOW.links.NOTICE,
      docId: COMPENSATION_FLOW.docs.NOTICE_STUB,
      docKey: "公路赔（补）偿通知书（存根）",
      docDataObj: templates.docs.noticeStubDoc,
      signContext,
      onLog: logLine
    });
    completedDocs.push({ ...stubRes, partyHandSignRequired: false });

    // Step 11: 公路路产损坏赔（补）偿清单（新DT） + 大队行政章
    currentStep = 11;
    currentTitle = "制作并加盖大队行政章《公路路产损坏赔（补）偿清单》";
    emit(11, TOTAL_STEPS, currentTitle);
    const damageRes = await createSignAndFinalizeDoc({
      token: mainToken,
      caseId,
      linkTypeId: COMPENSATION_FLOW.links.NOTICE,
      docId: COMPENSATION_FLOW.docs.DAMAGE_LIST,
      docKey: "公路路产损坏赔（补）偿清单（新DT）",
      docDataObj: templates.docs.damageListDoc,
      signContext,
      onLog: logLine
    });
    completedDocs.push({ ...damageRes, partyHandSignRequired: true, partySignRole: "当事人（当事人代理人）手签+手印" });

    // Step 12: 两份送达回证 (通知书 + 赔补偿清单) + 送达人双签 + 大队行政章
    currentStep = 12;
    currentTitle = "制作并电签两份《送达回证》";
    emit(12, TOTAL_STEPS, currentTitle);
    for (const servedDocTitle of ["公路赔（补）偿通知书", "公路路产损坏赔（补）偿清单"]) {
      const delivRes = await createSignAndFinalizeDoc({
        token: mainToken,
        caseId,
        linkTypeId: COMPENSATION_FLOW.links.NOTICE,
        docId: COMPENSATION_FLOW.docs.DELIVERY,
        docKey: "送达回证",
        note: `送达回证（${servedDocTitle}）`,
        allowMulti: true,
        docDataObj: templates.docs.makeDeliveryDoc(servedDocTitle),
        signContext,
        onLog: logLine
      });
      completedDocs.push({ ...delivRes, partyHandSignRequired: true, partySignRole: "收件人签章栏手签+手印" });
    }

    // Step 13: Advance Stage 2 -> Stage 3 (当事人权利) & Create《放弃陈述、申辩、听证权利承诺书》
    currentStep = 13;
    currentTitle = "推进至【当事人权利】并生成《放弃陈述、申辩、听证权利承诺书》";
    emit(13, TOTAL_STEPS, currentTitle);
    await apiClient.jumpNextStage(mainToken, {
      caseId,
      caseLinktypeId: COMPENSATION_FLOW.links.NOTICE,
      tag: ""
    });
    await apiClient.unlockStage(mainToken, caseId, COMPENSATION_FLOW.links.PARTY_RIGHTS);
    await saveStageForm(mainToken, caseId, COMPENSATION_FLOW.links.PARTY_RIGHTS, templates.stageForms.PARTY_RIGHTS);

    const waiverRes = await createSignAndFinalizeDoc({
      token: mainToken,
      caseId,
      linkTypeId: COMPENSATION_FLOW.links.PARTY_RIGHTS,
      docId: COMPENSATION_FLOW.docs.WAIVER,
      docKey: "放弃陈述、申辩、听证权利承诺书-公路赔补偿",
      docDataObj: templates.docs.waiverDoc,
      status: 2,
      markComplete: true,
      signContext: null,
      onLog: logLine
    });
    completedDocs.push({ ...waiverRes, partyHandSignRequired: true, partySignRole: "承诺人处手签+手印" });

    // Step 14: Summary & Halt for Party Tablet Signing
    currentStep = 14;
    currentTitle = "前置全自动办案与电签全部完成（等待当事人签字）";
    const partyChecklist = completedDocs.filter((d) => d.partyHandSignRequired);
    emit(14, TOTAL_STEPS, currentTitle, `已完成 ${completedDocs.length} 份文书自动填报与电签；其中 ${partyChecklist.length} 份已留空签字区可直接交当事人平板签字！`);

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
  }

  /**
   * Phase B: After party signs on tablet and pays non-tax compensation, complete Stage 4 (收费凭据表) -> Stage 5 (结案报告+双承办人电签) -> Stage 6 (备考表+三名章电签+卷宗封面归档).
   */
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
    const freshCase = await apiClient.getCaseById(mainToken, caseId);
    const caseNumber = freshCase.caseNumber;
    const brigade = getBrigadeByOrganId(mainUserInfo?.organId || freshCase.organId);
    const signContext = buildSignContext(input, brigade);
    const templates = buildAllCompensationPayloads({ input, caseNumber, brigade });

    // 1. Advance Stage 3 -> Stage 4 (收缴赔补偿款) & create 收费凭据表
    emit(1, "推进至【收缴赔补偿款】并生成《收费凭据表》");
    if (!(freshCase.completeLink || "").includes(COMPENSATION_FLOW.links.PARTY_RIGHTS)) {
      await apiClient.jumpNextStage(mainToken, { caseId, caseLinktypeId: COMPENSATION_FLOW.links.PARTY_RIGHTS, tag: "" });
    }
    await apiClient.unlockStage(mainToken, caseId, COMPENSATION_FLOW.links.PAYMENT);
    await saveStageForm(mainToken, caseId, COMPENSATION_FLOW.links.PAYMENT, templates.stageForms.PAYMENT);

    const voucherSid = paymentInput.voucherPhoto
      ? await resolveUploadItem(mainToken, caseId, paymentInput.voucherPhoto, "非税缴款书.jpg")
      : "";
    const voucherRes = await createSignAndFinalizeDoc({
      token: mainToken,
      caseId,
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
    await apiClient.jumpNextStage(mainToken, { caseId, caseLinktypeId: COMPENSATION_FLOW.links.PAYMENT, tag: "" });
    await apiClient.unlockStage(mainToken, caseId, COMPENSATION_FLOW.links.CLOSING);
    await saveStageForm(mainToken, caseId, COMPENSATION_FLOW.links.CLOSING, templates.stageForms.CLOSING);

    // Sign 结案报告 (2承办人上下签字) & complete Stage 5
    const closingPdf0 = await waitForDocStorageId(mainToken, caseId, COMPENSATION_FLOW.docs.CLOSING_REPORT);
    const closingSignForm = await apiClient.requestH5SignForm(mainToken, closingPdf0.storageId);
    const closingSignRes = await signingClient.signDocumentViaOcr({
      signForm: closingSignForm,
      docKey: "公路赔（补）偿案件结案报告",
      signContext,
      onLog: (m) => emit(2, "结案报告电签", m)
    });
    await apiClient.jumpNextStage(mainToken, { caseId, caseLinktypeId: COMPENSATION_FLOW.links.CLOSING, tag: "" });

    // 3. Stage 6: 归档【赔补偿】 -> 赔补偿备考表 (立卷人+整理人+史正健检查人)
    emit(3, "制作并电签《赔补偿备考表》");
    const catalogBefore = await apiClient.previewDocCatalog(mainToken, caseId);
    const maxPage = (Array.isArray(catalogBefore) ? catalogBefore : []).reduce((mx, item) => {
      const nums = String(item.page || "").match(/\d+/g);
      if (!nums) return mx;
      return Math.max(mx, ...nums.map(Number));
    }, 15);
    const caseBeforeArchive = await apiClient.getCaseById(mainToken, caseId);
    const archivePayloads = templates.docs.makeArchivePayloads({
      totalPages: maxPage,
      photoPages: Math.max(1, (input.evidence?.scenePhotos || []).length || 1),
      sketchPages: 1,
      closeDateStr: caseBeforeArchive.closeDate || ""
    });

    const backupRes = await createSignAndFinalizeDoc({
      token: mainToken,
      caseId,
      linkTypeId: COMPENSATION_FLOW.links.ARCHIVE,
      docId: COMPENSATION_FLOW.docs.ARCHIVE_BACKUP,
      docKey: "赔补偿备考表",
      docDataObj: archivePayloads.backupDoc,
      status: 2,
      markComplete: true,
      signContext,
      onLog: (m) => emit(3, "备考表电签", m)
    });

    // 4. Save 卷宗封面 & sync electronic catalog -> triggers official electronic case file archiving!
    emit(4, "保存《卷宗封面》并生成电子归档案卷");
    await saveStageForm(mainToken, caseId, COMPENSATION_FLOW.links.ARCHIVE, archivePayloads.coverForm);
    try {
      const autoCat = await apiClient.findAutoCatalog(mainToken, caseId);
      if (Array.isArray(autoCat) && autoCat.length) {
        await apiClient.saveDocCatalogList(mainToken, autoCat);
      }
    } catch {}

    const archivedCase = await apiClient.getCaseById(mainToken, caseId);
    const finalCatalog = await apiClient.previewDocCatalog(mainToken, caseId);
    emit(5, "电子归档完成", `${caseNumber} 当前状态：${archivedCase.caseStatus}（共 ${(finalCatalog || []).length} 项卷宗材料）`);

    return {
      ok: true,
      caseId,
      caseNumber,
      caseStatus: archivedCase.caseStatus,
      closeDate: archivedCase.closeDate,
      voucherDoc: voucherRes,
      closingPlacements: closingSignRes.placements || [],
      backupDoc: backupRes,
      catalog: finalCatalog
    };
  }

  return {
    prepareCaseForParty,
    finalizeCaseArchive
  };
}

module.exports = { createCompensationRunner };
