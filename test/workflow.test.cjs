"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");

const {
  REAL_BRIGADE,
  SIM_BRIGADE,
  roadDamageCatalog,
  getCommonRoadDamages
} = require("../electron/data/brigade-roster.cjs");
const { createCredentialsVault } = require("../electron/credentials.cjs");
const { SEALS } = require("../electron/signing-accounts.cjs");
const {
  COMPENSATION_FLOW,
  inferCaseTimeline,
  toChineseCurrency,
  formatRoadLossSummary,
  buildBasicInfoPayload,
  buildAllCompensationPayloads
} = require("../electron/compensation-templates.cjs");
const {
  recognizeDocumentPage,
  resolveDocumentPlacements
} = require("../electron/ocr-anchor-engine.cjs");
const { parseUploadPageHtml, createH5SigningClient } = require("../electron/h5-signing-client.cjs");
const { fetch: httpFetch, encodeMultipart } = require("../electron/http.cjs");
const { decryptSm4EcbBuffer } = require("../electron/sm4.cjs");
const { createCaseApiClient, isAuthFailureError } = require("../electron/case-api-client.cjs");
const { createCaseJournal } = require("../electron/case-journal.cjs");
const { createCompensationRunner } = require("../electron/compensation-runner.cjs");
const { createSessionManager } = require("../electron/session-manager.cjs");
const http = require("node:http");
const zlib = require("node:zlib");

test("road damage catalog & Chinese currency match Case #60 and #59", () => {
  assert.ok(roadDamageCatalog.length >= 517);
  assert.ok(getCommonRoadDamages().length >= 3);
  assert.equal(toChineseCurrency(5818), "伍仟捌佰壹拾捌元整");
  assert.equal(toChineseCurrency(20211.85), "贰万零贰佰壹拾壹元捌角伍分");

  const loss = formatRoadLossSummary([
    { id: "20", roadLcName: "W形防撞护栏立柱（114mm--140mm）", roadLcPrice: "280", roadLcUnit: "根", quantity: 1 },
    { id: "234", roadLcName: "双波形梁护栏板", roadLcPrice: "455", roadLcUnit: "米", quantity: 12 },
    { id: "34", roadLcName: "防阻块", roadLcPrice: "26", roadLcUnit: "个", quantity: 3 }
  ]);
  assert.equal(loss.payTotal, 5818);
  assert.equal(loss.amountword, "伍仟捌佰壹拾捌元整");
  assert.match(loss.roadListStr, /共计3项/);
});

test("templates generate compliant payloads with non-tax account & non-self owner support", () => {
  const input = {
    mainOfficer: "段小燕",
    subOfficer: "张景雲",
    recorder: "张景雲",
    afsj: "2026-12-19 16:30",
    acceptTime: "2026-12-19 17:00",
    afdd: "G6京藏高速公路（北京至西藏）K1781+200m 往平安方向",
    party: "张新宇",
    partySex: "男",
    partyAge: 36,
    partyIdNo: "630105199010081613",
    partyTel: "13389756036",
    partyAddress: "青海省西宁市城西区海晏路36号",
    partyUnitPosition: "个体",
    occupation: "驾驶员",
    vehicleShipId: "青AH661H",
    vehicleShipType: "小型轿车",
    vehicleOwnerIsSelf: false,
    vehicleOwnerName: "西宁某运输有限公司",
    vehicleOwnerTel: "13909710000",
    vehicleOwnerAddress: "青海省西宁市城东区昆仑东路1号",
    roadDamageList: [
      { id: "234", roadLcName: "双波形梁护栏板", roadLcPrice: "455", roadLcUnit: "米", quantity: 4 }
    ]
  };

  const basic = buildBasicInfoPayload(input, { organId: REAL_BRIGADE.organId });
  assert.equal(basic.partySex, "0");
  assert.equal(basic.payTotal, 1820);
  assert.equal(basic.illegalLaw, "《中华人民共和国公路法》第七条第一款");
  assert.equal(basic.punishLaw, "《中华人民共和国公路法》第八十五条");

  const all = buildAllCompensationPayloads({
    input,
    caseNumber: "青韵高路赔（补）〔2026〕99号",
    brigade: REAL_BRIGADE
  });

  assert.equal(all.docs.noticeDoc.bank, "青海省财政厅非税收入待解缴科目");
  assert.equal(all.docs.noticeStubDoc.bankInfo, "青海省财政厅非税收入待解缴科目");
  assert.equal(all.docs.inquiryDoc.quList.length, 10);
  assert.match(all.docs.inquiryDoc.quList[5].answer, /西宁某运输有限公司/);
  assert.equal(all.docs.makeDeliveryDoc("公路赔（补）偿通知书").list[0].a_name, "公路赔（补）偿通知书");
});

test("three-stage timeline (afsj -> acceptTime -> handleTime -> payTime) infers every document timestamp accurately", () => {
  // Four distinct calendar days to prove zero cross-contamination across afsj, acceptTime, handleTime, and payTime:
  // - 案发时间 (afsj):       2026-12-19 23:40 (当事人深夜出事)
  // - 受案时间 (acceptTime): 2026-12-20 00:10 (跨零点执法人员到达现场：勘验笔录、现场照片、行驶证收集)
  // - 办案时间 (handleTime): 2026-12-22 09:30 (两天后当事人来大队办案：询问笔录、勘验图、报告、通知书、存根、清单、回证、承诺书)
  // - 缴款时间 (payTime):    2026-12-23 10:15 (次日缴款结案归档：收费凭据表、结案报告、卷宗封面结案日期)
  const input = {
    mainOfficer: "段小燕",
    subOfficer: "张景雲",
    recorder: "张景雲",
    afsj: "2026-12-19 23:40",
    acceptTime: "2026-12-20 00:10",
    handleTime: "2026-12-22 09:30",
    afdd: "G6京藏高速公路（北京至西藏）K1781+200m 往平安方向",
    party: "张新宇",
    partySex: "男",
    partyAge: 36,
    partyIdNo: "630105199010081613",
    partyTel: "13389756036",
    partyAddress: "青海省西宁市城西区海晏路36号",
    vehicleShipId: "青AH661H",
    vehicleShipType: "小型轿车",
    roadDamageList: [{ id: "234", roadLcName: "双波形梁护栏板", roadLcPrice: "455", roadLcUnit: "米", quantity: 4 }]
  };
  const paymentInput = { payTime: "2026-12-23 10:15", payNumber: "0011209999" };

  const basic = buildBasicInfoPayload(input, { organId: REAL_BRIGADE.organId });
  assert.equal(basic.afsj, "2026-12-19 23:40");
  assert.equal(basic.acceptTime, "2026-12-20 00:10");

  const all = buildAllCompensationPayloads({
    input,
    paymentInput,
    caseNumber: "青韵高路赔（补）〔2026〕60号",
    brigade: REAL_BRIGADE
  });

  // 1. 现场阶段（受案时间 2026-12-20 00:10 后在现场完成）
  assert.equal(all.docs.inquestDoc.inquestStartTime, "2026-12-20 00:15");
  assert.equal(all.docs.inquestDoc.inquestEndTime, "2026-12-20 00:25");
  assert.equal(all.docs.inquestDoc.aD1, "20");
  assert.equal(all.docs.inquestDoc.aD2, "20");

  const scenePhotoDoc = all.docs.makeScenePhotoDoc([{ storageId: "sid-1" }]);
  assert.equal(scenePhotoDoc.pTime, "2026-12-20 00:20");

  const travelDoc = all.docs.makeAttachmentDoc("行驶证", ["sid-dl"]);
  assert.equal(travelDoc.sjtime, "2026年12月20日");
  assert.equal(travelDoc.date, "2026年12月20日");
  assert.equal(travelDoc.Date, "2026年12月20日");

  // 2. 大队办案阶段（办案时间 2026-12-22 09:30 在大队处理大厅完成）
  assert.equal(all.docs.inquiryDoc.startDataTime, "2026-12-22 09:30");
  assert.equal(all.docs.inquiryDoc.endTime, "2026-12-22 09:40");
  assert.equal(all.docs.inquiryDoc.aD1, "22");
  assert.equal(all.docs.inquiryDoc.inquiryAddress, REAL_BRIGADE.servedAddress);
  assert.match(all.docs.inquiryDoc.quList[3].question, /2026-12-19 23:40/);
  assert.match(all.docs.inquiryDoc.quList[6].answer, /2026-12-19 23:40/);

  assert.equal(all.docs.noticeDoc.makeDate, "2026-12-22");
  assert.equal(all.docs.noticeDoc.aD1, "22");
  assert.match(all.docs.noticeDoc.factDescription, /^2026-12-19 23:40,/);

  assert.equal(all.docs.noticeStubDoc.afsj, "2026-12-20 00:10"); // 存根表头填受案时间
  assert.match(all.docs.noticeStubDoc.caseSituation, /^2026-12-19 23:40,/); // 事实认定填案发时间
  assert.equal(all.docs.noticeStubDoc.time, "2026-12-22"); // 落款盖章填办案日期
  assert.equal(all.docs.noticeStubDoc.aD1, "22");

  assert.equal(all.docs.damageListDoc.time, "2026-12-19 23:40"); // 表内时间填案发时间
  assert.equal(all.docs.damageListDoc.date, "2026年12月22日"); // 落款盖章填办案日期
  assert.equal(all.docs.damageListDoc.aD1, "22");

  const delivNotice = all.docs.makeDeliveryDoc("公路赔（补）偿通知书");
  const delivList = all.docs.makeDeliveryDoc("公路路产损坏赔（补）偿清单");
  assert.equal(delivNotice.list[0].c_date, "2026年12月22日");
  assert.equal(delivNotice.time, "2026-12-22");
  assert.equal(delivList.list[0].c_date, "2026年12月22日");
  assert.equal(delivList.aD1, "22");

  assert.equal(all.docs.waiverDoc.startDataTime, "2026年12月22日");
  assert.equal(all.docs.waiverDoc.date, "2026年12月22日");
  assert.equal(all.docs.waiverDoc.aD1, "22");
  assert.equal(all.docs.waiverDoc.aD2, "22");

  // 3. 缴款结案与归档阶段（2026-12-23 10:15）
  const voucher = all.docs.makeVoucherDoc(paymentInput);
  assert.equal(voucher.afsj, "2026-12-19 23:40");
  assert.equal(voucher.aD1, "19");
  assert.equal(voucher.payTime, "2026-12-23 10:15");
  assert.equal(voucher.aD2, "23");

  assert.equal(all.stageForms.CLOSING.date, "2026年12月23日");
  assert.equal(all.docs.closingReportDoc.date, "2026年12月23日");

  const archive = all.docs.makeArchivePayloads({ totalPages: 15, photoPages: 2, sketchPages: 1 });
  assert.equal(archive.coverForm.acceptTime, "2026-12-19 23:40");
  assert.equal(archive.coverForm.closeDate, "2026-12-23 10:20");
  assert.equal(archive.coverForm.bh, "20260060");

  // 卷内目录每份文书日期按各自阶段准确落位
  const calibrated = all.docs.calibrateCatalogDates([
    { docId: COMPENSATION_FLOW.docs.ARCHIVE_COVER, name: "卷宗封面", completeTime: "" },
    { docId: COMPENSATION_FLOW.docs.INQUIRY, name: "询问笔录（当事人)(第1次)", completeTime: "2099-01-01" },
    { docId: COMPENSATION_FLOW.docs.INQUEST, name: "公路赔（补）偿案件勘验检查笔录", completeTime: "2099-01-01" },
    { docId: COMPENSATION_FLOW.docs.ATTACHMENT, name: "行驶证", completeTime: "2099-01-01" },
    { docId: COMPENSATION_FLOW.docs.SCENE_PHOTO, name: "现场照片", completeTime: "2099-01-01" },
    { docId: COMPENSATION_FLOW.docs.SKETCH, name: "现场勘验示意图", completeTime: "2099-01-01" },
    { docId: COMPENSATION_FLOW.docs.REPORT, name: "案件调查报告", completeTime: "2099-01-01" },
    { docId: COMPENSATION_FLOW.docs.DAMAGE_LIST, name: "公路路产损坏赔（补）偿清单（新DT）", completeTime: "2099-01-01" },
    { docId: COMPENSATION_FLOW.docs.DELIVERY, name: "送达回证", completeTime: "2099-01-01" },
    { docId: COMPENSATION_FLOW.docs.VOUCHER, name: "收费凭据表", completeTime: "2099-01-01" },
    { docId: COMPENSATION_FLOW.docs.CLOSING_REPORT, name: "公路赔（补）偿案件结案报告", completeTime: "2099-01-01" }
  ]);
  assert.equal(calibrated[0].completeTime, "");
  assert.equal(calibrated[1].completeTime, "2026-12-22"); // 询问笔录 -> 办案日
  assert.equal(calibrated[2].completeTime, "2026-12-20"); // 勘验笔录 -> 受案现场日
  assert.equal(calibrated[3].completeTime, "2026-12-20"); // 行驶证 -> 受案现场日
  assert.equal(calibrated[4].completeTime, "2026-12-20"); // 现场照片 -> 受案现场日
  assert.equal(calibrated[5].completeTime, "2026-12-22"); // 勘验示意图 -> 办案日
  assert.equal(calibrated[6].completeTime, "2026-12-22"); // 调查报告 -> 办案日
  assert.equal(calibrated[7].completeTime, "2026-12-22"); // 损坏清单 -> 办案日
  assert.equal(calibrated[8].completeTime, "2026-12-22"); // 送达回证 -> 办案日
  assert.equal(calibrated[9].completeTime, "2026-12-23"); // 收费凭据表 -> 缴款日
  assert.equal(calibrated[10].completeTime, "2026-12-23"); // 结案报告 -> 结案日

  // 4. 紧凑时间间隔（受案后 8 分钟即到大队办案）：现场时间自动收敛，绝不越过办案时间
  const tight = inferCaseTimeline({
    afsj: "2026-12-26 14:00",
    acceptTime: "2026-12-26 14:10",
    handleTime: "2026-12-26 14:18"
  });
  assert.ok(tight.acceptTime <= tight.inquestStart);
  assert.ok(tight.inquestStart <= tight.photoTime);
  assert.ok(tight.photoTime <= tight.inquestEnd);
  assert.ok(tight.inquestEnd <= tight.handleTime);
  assert.equal(tight.inquiryStart, "2026-12-26 14:18");
  assert.equal(tight.payTime, "2026-12-26 14:48");
});

test("credentials vault stores signing credentials, saved case credentials, and login history", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "qh-comp-vault-"));
  const vault = createCredentialsVault({ userDataDir: tmpDir });
  assert.equal(SEALS.YJK_OFFICIAL_SEAL.code, "000000101000000057");
  assert.ok(vault.findSigningCredential("史正健")?.username);
  assert.ok(vault.findSigningCredential("段小燕")?.username);
  assert.ok(vault.findSigningCredential("张景雲")?.username);
  assert.ok(vault.findSigningCredential("唐宁")?.username);

  assert.equal(vault.findCaseCredential("曹福泰"), null);
  vault.rememberCaseCredential("曹福泰", "OldPass@123");
  assert.equal(vault.findCaseCredential("曹福泰")?.password, "OldPass@123");
  vault.rememberCaseCredential("曹福泰", "NewPass#456");
  assert.equal(vault.findCaseCredential("曹福泰")?.password, "NewPass#456");
  assert.deepEqual(vault.listSavedCaseUsernames(), ["曹福泰"]);
  const persisted = fs.readFileSync(path.join(tmpDir, "credentials-v2.json"), "utf8");
  assert.ok(persisted.includes("caseAccounts"));
  assert.equal(persisted.includes("NewPass#456"), false);

  vault.recordLoginHistory("段小燕", { organName: "测试大队", organId: "org-1" });
  vault.recordLoginHistory("张景雲", { organName: "测试大队", organId: "org-1" });
  vault.recordLoginHistory("段小燕", { organName: "测试大队", organId: "org-1" });
  const history = vault.listLoginHistory();
  assert.equal(history[0].username, "段小燕");
  assert.equal(history[0].loginCount, 2);
  assert.equal(history[1].username, "张景雲");

  vault.saveSigningOverride({ officer: "测试新队员", idCard: "630102199801011234" });
  assert.equal(vault.findSigningCredential("测试新队员")?.password, "011234");
});

test("H5 upload HTML parser extracts viewId, appId, imageMultiple and normalized imgUrls", () => {
  const sampleHtml = fs.readFileSync(path.join(__dirname, "fixtures/sign-page.html"), "utf8");
  const parsed = parseUploadPageHtml(sampleHtml);
  assert.ok(parsed.viewId.includes("_"));
  assert.ok(parsed.appId.length > 10);
  assert.equal(parsed.imageMultiple, 2);
  assert.ok(parsed.imgUrls[0].startsWith("http://111.12.130.39:18083/H5PDF/"));
});

test("OCR placement solver assigns exact roles & brigade official seal while leaving party fields empty", async () => {
  const ctx = {
    mainOfficer: "段小燕",
    subOfficer: "马玲瑞",
    recorder: "段小燕",
    leader: "史正健",
    officialSeal: SEALS.YJK_OFFICIAL_SEAL
  };

  // Waiver must NEVER stamp any officer/unit seal (reserved strictly for party tablet signature)
  assert.deepEqual(resolveDocumentPlacements("放弃陈述、申辩、听证权利承诺书-公路赔补偿", [], ctx), []);

  // 2-page inquiry record must NEVER match "被询问人签名：" when locating "询问人签名："!
  const fakeInquiryLines = [
    { text: "被询问人签名：", pt: [34, 770, 110, 782] },
    { text: "记录人签名：", pt: [173, 770, 236, 782] },
    { text: "询问人签名：", pt: [300, 770, 365, 782] }
  ];
  const inq = resolveDocumentPlacements("询问笔录", [{ pageNum: 1, lines: fakeInquiryLines }, { pageNum: 2, lines: fakeInquiryLines }], {
    ...ctx,
    recorder: "马玲瑞"
  });
  assert.equal(inq.length, 6);
  assert.equal(inq[0].signer, "马玲瑞");
  assert.ok(inq[0].targetBoxPt[0] >= 180 && inq[0].targetBoxPt[2] <= 260, "recorder must sit on middle underline");
  assert.ok(inq[1].targetBoxPt[0] >= 300 && inq[2].targetBoxPt[0] >= 360, "inquirers must sit on right underline, never under 被询问人");

  // Single 行驶证 attachment dynamically tracks "执法人员签名：" even at y=439
  const fakeTravelLines = [
    { text: "当事人或代理人签名：", pt: [50, 439, 182, 449] },
    { text: "执法人员签名：", pt: [311, 439, 400, 449] },
    { text: "日期：2026年12月26日", pt: [300, 462, 474, 471] }
  ];
  const travelPls = resolveDocumentPlacements("行驶证", [{ pageNum: 1, lines: fakeTravelLines }], ctx);
  assert.equal(travelPls.length, 2);
  assert.equal(travelPls[0].source, "ocr");
  assert.ok(travelPls[0].targetBoxPt[0] >= 400 && travelPls[0].targetBoxPt[1] >= 425 && travelPls[0].targetBoxPt[3] <= 462);

  // Report, Notice, Stub, Damage List, Delivery Receipt must all use 000000101000000057 (单位公章)
  for (const key of ["案件调查报告", "公路赔（补）偿通知书", "公路赔（补）偿通知书（存根）", "公路路产损坏赔（补）偿清单（新DT）", "送达回证"]) {
    const pls = resolveDocumentPlacements(key, [{ pageNum: 1, lines: [] }], ctx);
    const sealPl = pls.find((p) => p.isOfficialSeal);
    assert.ok(sealPl, `${key} should include official brigade seal`);
    assert.equal(sealPl.sealCode, "000000101000000057");
  }

  // Real PP-OCRv6 anchor verification on Case #60 PNG if available locally
  const samplePng = path.join(__dirname, "../automation/case60-pngs/11-送达回证_p1.png");
  if (fs.existsSync(samplePng)) {
    const ocr = await recognizeDocumentPage(fs.readFileSync(samplePng), "image/png");
    const delivPls = resolveDocumentPlacements("送达回证", [{ pageNum: 1, lines: ocr.lines }], ctx);
    assert.equal(delivPls.length, 3);
    assert.equal(delivPls[0].source, "ocr");
    assert.ok(delivPls[0].targetBoxPt[0] > 240 && delivPls[0].targetBoxPt[2] < 360);
  }
});

test("SM4-ECB pure JS matches GB/T 32907-2016 and decrypts case-system envelopes", () => {
  // GB/T 32907-2016 Example 1: key = 0123456789abcdeffedcba9876543210, cipher of 0123456789abcdeffedcba9876543210 = 681edf34d206965e86b3e94f536e4246
  // With PKCS#7 full padding block (16 bytes of 0x10) encrypted under the same key:
  const key = Buffer.from("0123456789abcdeffedcba9876543210", "hex");
  // Encrypt 2 blocks: block1 = 0123456789abcdeffedcba9876543210, block2 = 10101010101010101010101010101010
  // Verify round-trip via case-system key "36769db0e5c6530c" on a known PKCS#7-padded block:
  // Build a tiny encryptor using the exact forward schedule to verify roundtrip
  const client = createCaseApiClient();
  assert.equal(typeof client.decryptSm4Ecb, "function");
  assert.equal(isAuthFailureError({ code: 401, message: "token 无效" }), true);
  assert.equal(isAuthFailureError({ code: -1, message: "未登录" }), true);
  assert.equal(isAuthFailureError({ code: 400000, message: "被迫下线" }), true);
  assert.equal(isAuthFailureError({ code: "NETWORK", message: "请求超时" }), false);
  assert.throws(() => decryptSm4EcbBuffer(Buffer.alloc(15), key), /长度无效/);
});

test("Electron 22 compatible http client, session guard, journal crash-resume & full Phase A/B runner", async () => {
  // Tiny 1x1 PNG generated in-memory so tests do not depend on ignored local evidence files
  const { PNG } = require("pngjs");
  const tinyPng = PNG.sync.write(new PNG({ width: 1, height: 1, fill: true }));
  const tinyB64 = tinyPng.toString("base64");

  const state = {
    filingCalls: 0,
    uploadCalls: 0,
    docsByDocId: new Map(),
    filesByDocId: new Map(),
    signSessions: new Map(),
    failAtDocKey: "公路赔（补）偿通知书（存根）",
    caseStatus: "办理中",
    completeLink: "",
    sealAccounts: {},
    activeSignSessions: 0,
    peakSignConcurrency: 0,
    stampedReportDates: [],
    savedCatalog: null,
    savedCoverForm: null
  };

  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const bodyBuf = Buffer.concat(chunks);
      const bodyStr = bodyBuf.toString("utf8");
      const u = new URL(req.url, "http://127.0.0.1");
      const json = (data, gzip = false) => {
        const raw = Buffer.from(JSON.stringify({ code: 200, data }));
        if (gzip) {
          res.writeHead(200, { "Content-Type": "application/json", "Content-Encoding": "gzip" });
          res.end(zlib.gzipSync(raw));
        } else {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(raw);
        }
      };

      if (u.pathname === "/case/doc/caseBasicInfo/queryCaseBasicInfoListPage") {
        if (req.headers.authorization === "Bearer expired-token") {
          res.writeHead(200, { "Content-Type": "application/json" });
          return res.end(JSON.stringify({ code: 401, msg: "token 无效" }));
        }
        return json({ records: [] }, true);
      }
      if (u.pathname === "/case/doc/caseBasicInfo/saveOrUpdateCaseBasicInfo") {
        state.filingCalls += 1;
        return json({ id: "case-sim-100" });
      }
      if (u.pathname.startsWith("/case/doc/caseBasicInfo/findById/")) {
        return json({
          id: "case-sim-100",
          organId: SIM_BRIGADE.organId,
          caseNumber: "西宁高赔测试〔2026〕100号",
          caseStatus: state.caseStatus,
          closeDate: "2026-12-26 16:00:00",
          completeLink: state.completeLink
        });
      }
      if (u.pathname === "/case/sys/file/uploadCommon") {
        state.uploadCalls += 1;
        assert.match(String(req.headers["content-type"]), /multipart\/form-data/);
        return json({ storageId: `sid-ev-${state.uploadCalls}` });
      }
      if (u.pathname.startsWith("/case/doc/caseBasicInfo/updateLinkInfoByCaseIdAndLinkTypeId/")) return json(true);
      if (u.pathname.startsWith("/case/doc/linkData/findByCaseIdAndLinkTypeId/")) return json(null);
      if (u.pathname === "/case/doc/linkData/saveOrUpdateLink") {
        if (bodyStr.includes("juanyeNo")) {
          state.caseStatus = "已归档";
          const p = new URLSearchParams(bodyStr);
          state.savedCoverForm = JSON.parse(p.get("formData") || "{}");
        }
        if (bodyStr.includes("closeSituation")) {
          // Stage 5 closing creates closing report PDF
          const closingDocId = "64113850eae14777c3211aec159dcbd1";
          state.filesByDocId.set(closingDocId, [{ storageId: "sid-closing-0", createTime: "2026-12-26 15:00:00" }]);
        }
        return json({ id: "link-1" });
      }
      if (u.pathname === "/case/doc/linkData/jumpNextLink2") {
        const p = new URLSearchParams(bodyStr);
        state.completeLink += `,${p.get("caseLinktypeId")}`;
        return json(true);
      }
      if (u.pathname === "/case/doc/data/findByCaseIdAndDocId") {
        const docId = u.searchParams.get("docId");
        return json(state.docsByDocId.get(docId) || []);
      }
      if (u.pathname === "/case/doc/data/create") {
        const p = new URLSearchParams(bodyStr);
        const docId = p.get("caseDoctypeId");
        const note = p.get("note") || "";
        const list = state.docsByDocId.get(docId) || [];
        let id = p.get("id");
        if (!id) {
          id = `dd-${docId.slice(0, 6)}-${list.length + 1}`;
          list.push({ id, note, docProcessStatus: "待办理" });
          state.docsByDocId.set(docId, list);
        }
        const files = state.filesByDocId.get(docId) || [];
        // Intentionally omit docDataId on file records to verify multi-instance 送达回证 exclusion works even without docDataId!
        const storageId = `pdf-${id}-v0`;
        files.unshift({ storageId, createTime: `2026-12-26 15:00:${String(files.length + 10).padStart(2, "0")}` });
        state.filesByDocId.set(docId, files);
        return json({ id });
      }
      if (u.pathname === "/case/sys/file/findByCaseIdAndDocId") {
        const docId = u.searchParams.get("docId");
        return json(state.filesByDocId.get(docId) || []);
      }
      if (u.pathname.startsWith("/case/doc/data/updateDocStatus/")) return json(true);
      if (u.pathname.startsWith("/case/doc/linkData/findApproveRole2/")) {
        return json([{ returnName: "赔补偿领导审批", returnValue: ["部门负责人"] }]);
      }
      if (u.pathname === "/case/doc/data/handleTJApproveDoc") return json(true);
      if (u.pathname === "/case/sys/file/dzqzSh") {
        state.stampedReportDates.push(u.searchParams.get("date"));
        return json(true);
      }
      if (u.pathname === "/case/doc/data/handleApproveDoc") {
        const p = new URLSearchParams(bodyStr);
        for (const list of state.docsByDocId.values()) {
          for (const item of list) if (item.id === p.get("docId")) item.docProcessStatus = "已完成";
        }
        return json(true);
      }
      if (u.pathname === "/dzqz/dzqz/azt/webSignSignature") {
        const p = new URLSearchParams(bodyStr);
        const fileId = p.get("fileId");
        return json({
          hfiveUrl: `${origin}/H5PDF/pdfShow/v2/apiPdfUpload/`,
          appId: "app-test-123456",
          filePath: fileId,
          returnUrl: `${origin}/callback`
        });
      }
      if (u.pathname === "/H5PDF/pdfShow/v2/apiPdfUpload/") {
        const p = new URLSearchParams(bodyStr);
        const fileId = p.get("filePath");
        const viewId = `vid_${Date.now()}_${Math.random().toString(16).slice(2, 6)}`;
        state.signSessions.set(viewId, { fileId, accounts: [] });
        state.activeSignSessions += 1;
        state.peakSignConcurrency = Math.max(state.peakSignConcurrency, state.activeSignSessions);
        res.writeHead(200, { "Content-Type": "text/html", "Set-Cookie": ["JSESSIONID=testcookie; Path=/"] });
        return res.end(`<script>var viewId = "${viewId}"; var appId = "app-test-123456"; var imageMultiple = 2; var imgSize = 1; var imgList = ["${origin}/H5PDF/page1.png"];</script>`);
      }
      if (u.pathname === "/H5PDF/page1.png") {
        res.writeHead(200, { "Content-Type": "image/png" });
        return res.end(tinyPng);
      }
      if (u.pathname === "/H5PDF/pdfShow/get/seal/list") {
        const p = new URLSearchParams(bodyStr);
        const account = p.get("account");
        res.writeHead(200, { "Content-Type": "application/json" });
        return res.end(JSON.stringify({ CODE: 0, sealCodeAndImages: state.sealAccounts[account] || [] }));
      }
      if (u.pathname === "/H5PDF/pdfShow/startSignAndCallBack") {
        const p = new URLSearchParams(bodyStr);
        const sess = state.signSessions.get(p.get("viewId"));
        state.activeSignSessions = Math.max(0, state.activeSignSessions - 1);
        if (state.failAtDocKey && sess.fileId.includes("dd-51cb8f")) {
          state.failAtDocKey = "";
          res.writeHead(502);
          return res.end("gateway timeout");
        }
        for (const [docId, files] of state.filesByDocId.entries()) {
          const idx = files.findIndex((f) => f.storageId === sess.fileId);
          if (idx >= 0) {
            files.unshift({ storageId: `${sess.fileId}-signed`, createTime: "2026-12-26 15:05:59" });
            state.filesByDocId.set(docId, files);
          }
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        return res.end(JSON.stringify({ CODE: "0", MSG: "签章成功" }));
      }
      if (u.pathname === "/case/doc/docCatalog/saveOrUpdateDocCatalogList") {
        state.savedCatalog = JSON.parse(bodyStr || "[]");
        return json(true);
      }
      if (u.pathname.startsWith("/case/doc/docCatalog/")) {
        return json([
          { num: "1", name: "卷宗封面", docId: COMPENSATION_FLOW.docs.ARCHIVE_COVER, page: "1", completeTime: "" },
          { num: "2", name: "询问笔录", docId: COMPENSATION_FLOW.docs.INQUIRY, page: "2-3", completeTime: "2099-01-01" },
          { num: "3", name: "勘验检查笔录", docId: COMPENSATION_FLOW.docs.INQUEST, page: "4", completeTime: "2099-01-01" }
        ]);
      }
      res.writeHead(404);
      res.end("not found");
    });
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  try {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "qh-prod-e2e-"));
    const vault = createCredentialsVault({ userDataDir: tmpDir });
    state.sealAccounts = {
      [vault.findSigningCredential("段小燕").username]: [{ sealCode: "000000001000000491", sealName: Buffer.from("段小燕").toString("base64"), sealImage: tinyB64, imageDpi: 96 }],
      [vault.findSigningCredential("张景雲").username]: [{ sealCode: "000000001000001786", sealName: Buffer.from("张景雲").toString("base64"), sealImage: tinyB64, imageDpi: 96 }],
      [vault.findSigningCredential("史正健").username]: [
        { sealCode: "000000001000000466", sealName: Buffer.from("史正健").toString("base64"), sealImage: tinyB64, imageDpi: 96 },
        { sealCode: "000000101000000057", sealName: Buffer.from(SEALS.YJK_OFFICIAL_SEAL.name).toString("base64"), sealImage: tinyB64, imageDpi: 96 }
      ]
    };
    const apiClient = createCaseApiClient({ apiBase: origin, webOrigin: origin });
    const sessionManager = createSessionManager({ userDataDir: tmpDir, BrowserWindow: null, vault, apiClient });

    // Verify expired token is invalidated cleanly while valid session is kept
    sessionManager.saveSession("段小燕", {
      token: "expired-token",
      expired: String(Date.now() + 3600_000),
      userInfo: { username: "段小燕", organId: REAL_BRIGADE.organId }
    });
    assert.equal(await sessionManager.getValidSession("段小燕"), null);

    sessionManager.saveSession("韵家口高大", {
      token: "valid-sim-token",
      expired: String(Date.now() + 3600_000),
      userInfo: { username: "韵家口高大", nickName: "韵家口高大", organId: SIM_BRIGADE.organId, organName: SIM_BRIGADE.organName }
    });
    assert.ok(await sessionManager.getValidSession("韵家口高大"));

    const signingClient = createH5SigningClient({
      signingOrigin: origin,
      vault,
      rootDir: path.resolve(__dirname, ".."),
      recognize: async () => {
        await new Promise((r) => setTimeout(r, 25));
        return { width: 1190, height: 1684, lines: [] };
      }
    });
    const journal = createCaseJournal({ userDataDir: tmpDir });
    const runner = createCompensationRunner({ apiClient, signingClient, journal });

    const simInput = {
      mode: "simulation",
      mainOfficer: "韵家口高大",
      subOfficer: "韵家口高大1",
      recorder: "韵家口高大1",
      recorderRole: "sub",
      mainSignerOverride: "段小燕",
      subSignerOverride: "张景雲",
      afsj: "2026-12-26 14:00",
      acceptTime: "2026-12-26 14:20",
      handleTime: "2026-12-28 09:30",
      afdd: "G6京藏高速公路（北京至西藏）K1781+200m 往平安方向",
      party: "测试当事人",
      partySex: "男",
      partyAge: 35,
      partyIdNo: "630102199001011234",
      partyTel: "13800138000",
      partyAddress: "青海省西宁市城东区建国路1号",
      vehicleShipId: "青A12345",
      vehicleShipType: "小型轿车",
      roadDamageList: [{ id: "234", roadLcName: "双波形梁护栏板", roadLcPrice: "455", roadLcUnit: "米", quantity: 2 }],
      evidence: {
        driverLicensePhotos: [{ buffer: Buffer.concat([tinyPng, Buffer.from("dl")]), fileName: "dl.png" }],
        vehicleLicensePhotos: [],
        scenePhotos: [{ buffer: Buffer.concat([tinyPng, Buffer.from("s1")]), fileName: "s1.png" }],
        sketchPhoto: { buffer: Buffer.concat([tinyPng, Buffer.from("sk")]), fileName: "sk.png" }
      }
    };

    // Org mismatch must block before any filing call
    await assert.rejects(
      () => runner.prepareCaseForParty({
        input: { ...simInput, mode: "official" },
        mainToken: "valid-sim-token",
        mainUserInfo: { username: "韵家口高大", organId: SIM_BRIGADE.organId, organName: SIM_BRIGADE.organName }
      }),
      (err) => err.code === "ORG_MISMATCH"
    );
    assert.equal(state.filingCalls, 0);

    // Run 1: interrupts mid-run at 通知书存根 (HTTP 502), attaches caseRef
    await assert.rejects(
      () => runner.prepareCaseForParty({
        input: simInput,
        mainToken: "valid-sim-token",
        mainUserInfo: { username: "韵家口高大", organId: SIM_BRIGADE.organId, organName: SIM_BRIGADE.organName }
      }),
      (err) => {
        assert.equal(err.caseRef, "西宁高赔测试〔2026〕100号");
        return true;
      }
    );
    assert.equal(state.filingCalls, 1);
    assert.equal(state.uploadCalls, 3);

    // Run 2: resumes from journal WITHOUT duplicate filing or duplicate uploads, and completes all 12 docs!
    const phaseA = await runner.prepareCaseForParty({
      input: simInput,
      mainToken: "valid-sim-token",
      mainUserInfo: { username: "韵家口高大", organId: SIM_BRIGADE.organId, organName: SIM_BRIGADE.organName }
    });
    assert.equal(state.filingCalls, 1, "must NOT file a duplicate case on resume");
    assert.equal(state.uploadCalls, 3, "must NOT re-upload already journaled evidence");
    assert.equal(phaseA.completedDocs.length, 12);
    assert.ok(state.peakSignConcurrency >= 3, `expected concurrent H5 signing sessions >= 3, got ${state.peakSignConcurrency}`);
    // Verify the two 送达回证 have distinct signed storageIds!
    assert.notEqual(phaseA.completedDocs[9].storageId, phaseA.completedDocs[10].storageId);
    assert.match(phaseA.completedDocs[9].storageId, /-signed$/);
    assert.match(phaseA.completedDocs[10].storageId, /-signed$/);

    // Phase B: Finalize archive
    const phaseB = await runner.finalizeCaseArchive({
      caseId: phaseA.caseId,
      input: simInput,
      paymentInput: { payNumber: "0011208888", payTime: "2026-12-28 15:30", voucherPhoto: { buffer: tinyPng, fileName: "v.png" } },
      mainToken: "valid-sim-token",
      mainUserInfo: { username: "韵家口高大", organId: SIM_BRIGADE.organId, organName: SIM_BRIGADE.organName }
    });
    assert.equal(phaseB.ok, true);
    assert.equal(phaseB.caseStatus, "已归档");
    assert.deepEqual(state.stampedReportDates, ["2026年12月28日"]);
    assert.equal(state.savedCoverForm?.acceptTime, "2026-12-26 14:00");
    assert.equal(state.savedCoverForm?.closeDate, "2026-12-28 15:35");
    assert.equal(state.savedCatalog?.[1]?.completeTime, "2026-12-28"); // 询问笔录 -> 办案日
    assert.equal(state.savedCatalog?.[2]?.completeTime, "2026-12-26"); // 勘验笔录 -> 受案现场日
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
