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
  toChineseCurrency,
  formatRoadLossSummary,
  buildBasicInfoPayload,
  buildAllCompensationPayloads
} = require("../electron/compensation-templates.cjs");
const {
  recognizeDocumentPage,
  resolveDocumentPlacements
} = require("../electron/ocr-anchor-engine.cjs");
const { parseUploadPageHtml } = require("../electron/h5-signing-client.cjs");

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

test("credentials vault keeps signing credentials + login history only (no case-system passwords)", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "qh-comp-vault-"));
  // Simulate a legacy store that used to persist case-system passwords.
  fs.writeFileSync(path.join(tmpDir, "credentials-v2.json"), JSON.stringify({
    caseAccounts: { "段小燕": { encrypted: "bGVnYWN5", protected: false } },
    signingOverrides: {}
  }), "utf8");
  const vault = createCredentialsVault({ userDataDir: tmpDir });
  assert.equal(vault.findCaseCredential, undefined);
  assert.equal(vault.saveCaseCredential, undefined);
  assert.equal(vault.listLoginHistory().length, 0);
  assert.equal(fs.readFileSync(path.join(tmpDir, "credentials-v2.json"), "utf8").includes("caseAccounts"), false);

  assert.equal(SEALS.YJK_OFFICIAL_SEAL.code, "000000101000000057");
  assert.ok(vault.findSigningCredential("史正健")?.username);
  assert.ok(vault.findSigningCredential("段小燕")?.username);
  assert.ok(vault.findSigningCredential("张景雲")?.username);
  assert.ok(vault.findSigningCredential("唐宁")?.username);

  vault.recordLoginHistory("段小燕", { organName: "测试大队", organId: "org-1" });
  vault.recordLoginHistory("张景雲", { organName: "测试大队", organId: "org-1" });
  vault.recordLoginHistory("段小燕", { organName: "测试大队", organId: "org-1" });
  const history = vault.listLoginHistory();
  assert.equal(history[0].username, "段小燕");
  assert.equal(history[0].loginCount, 2);
  assert.equal(history[0].organName, "测试大队");
  assert.equal(history[1].username, "张景雲");
  assert.equal(Object.hasOwn(history[0], "password"), false);
  const persisted = fs.readFileSync(path.join(tmpDir, "credentials-v2.json"), "utf8");
  assert.equal(persisted.includes("password"), false);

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
