"use strict";

const { REAL_BRIGADE, getBrigadeByOrganId } = require("./data/brigade-roster.cjs");

const COMPENSATION_FLOW = Object.freeze({
  caseTypeId: "c82372d6b571a5b5691451a477bd58bh",
  caseType: "赔补偿案件",
  programType: "普通程序",
  processId: "b364668a98b91de26bd5845e45e80827",
  zfmlId: "1002000100000000",
  zfml: "公路路政",
  caseCauseId: "155f30e5ec452da3167a5c70354fc663",
  caseCauseName: "损坏公路路产",
  illegalLaw: "《中华人民共和国公路法》第七条第一款",
  punishLaw: "《中华人民共和国公路法》第八十五条",
  links: Object.freeze({
    INVESTIGATION: "1eb723efd23dfc7c28ebba2c6fc755c1", // 调查类文书【赔补偿】
    NOTICE: "508555ca2092e1bd252c5f74468adf0a",        // 赔补偿通知
    PARTY_RIGHTS: "2128e21c31b9debba6890bf66635e3f5",  // 当事人权利
    PAYMENT: "7781e1f951303732c3388a325fb685dd",       // 收缴赔补偿款
    CLOSING: "4e9745017cbb69b663a30a47f0656fc4",       // 结案登记【赔补偿】
    ARCHIVE: "1aed409260b6d13870878b2bef173734"        // 归档【赔补偿】
  }),
  docs: Object.freeze({
    INQUIRY: "641f8c4156d88b5a532fa58e63ea027f",       // 询问笔录
    INQUEST: "b5d5e4bb678491c31cb9d21bab6d2c51",       // 公路赔（补）偿案件勘验检查笔录
    SCENE_PHOTO: "f473c3df09bd9954fe1a7829aa3bf5b1",   // 现场照片
    ATTACHMENT: "5bbc9a583fcaf5a5348e5536541d2282",    // 证据材料附件
    SKETCH: "65ff8f9c22f56d5ba8985254758de3f2",        // 现场勘验示意图
    REPORT: "966e61ef709bd7412be77679b0355508",        // 案件调查报告
    NOTICE: "cba1a066c3021c595dd8c38738178580",        // 公路赔（补）偿通知书
    DAMAGE_LIST: "c464fcd5d1918514f593ce13bd2a3be2",   // 公路路产损坏赔（补）偿清单（新DT）
    NOTICE_STUB: "51cb8f09402669d850ebdd4532e6a438",   // 公路赔（补）偿通知书（存根）
    DELIVERY: "8ef5254c0ce81475107110df3dba230c",      // 送达回证
    WAIVER: "eef149870a77adf3dc632967cce7505c",        // 放弃陈述、申辩、听证权利承诺书-公路赔补偿
    VOUCHER: "675391045a3d315d3ff2df3a578caa5c",       // 收费凭据表
    CLOSING_REPORT: "64113850eae14777c3211aec159dcbd1",// 公路赔（补）偿案件结案报告
    ARCHIVE_COVER: "b01a5765224508900c930facb3a28598", // 卷宗封面
    ARCHIVE_TOC: "66d08a8fc29823b7a0e2441ced38b918",   // 卷内目录
    ARCHIVE_BACKUP: "60dcf4f4040c8dde48909634244a942a" // 赔补偿备考表
  })
});

function toChineseCurrency(amount) {
  const num = Math.round(Number(amount || 0) * 100);
  if (num === 0) return "零元整";
  const digits = ["零", "壹", "贰", "叁", "肆", "伍", "陆", "柒", "捌", "玖"];
  const units = ["", "拾", "佰", "仟"];
  const bigUnits = ["", "万", "亿"];
  const intPart = Math.floor(num / 100);
  const jiao = Math.floor((num % 100) / 10);
  const fen = num % 10;

  let intStr = "";
  if (intPart > 0) {
    const groups = [];
    let rem = intPart;
    while (rem > 0) {
      groups.push(rem % 10000);
      rem = Math.floor(rem / 10000);
    }
    let needZero = false;
    for (let g = groups.length - 1; g >= 0; g -= 1) {
      const val = groups[g];
      if (val === 0) {
        needZero = intStr.length > 0;
        continue;
      }
      if (needZero || (g < groups.length - 1 && val < 1000)) {
        intStr += "零";
      }
      let gStr = "";
      let prevZero = false;
      const dArr = [Math.floor(val / 1000), Math.floor((val % 1000) / 100), Math.floor((val % 100) / 10), val % 10];
      let started = false;
      for (let i = 0; i < 4; i += 1) {
        const d = dArr[i];
        if (d === 0) {
          if (started) prevZero = true;
        } else {
          if (prevZero) gStr += "零";
          gStr += digits[d] + units[3 - i];
          started = true;
          prevZero = false;
        }
      }
      intStr += gStr + bigUnits[g];
      needZero = false;
    }
    intStr += "元";
  }

  if (jiao === 0 && fen === 0) return `${intStr}整`;
  let decStr = "";
  if (jiao > 0) decStr += `${digits[jiao]}角`;
  else if (intPart > 0 && fen > 0) decStr += "零";
  if (fen > 0) decStr += `${digits[fen]}分`;
  return `${intStr}${decStr}`;
}

function toChineseCount(n) {
  const num = Math.max(0, Math.floor(Number(n) || 0));
  const digits = ["零", "壹", "贰", "叁", "肆", "伍", "陆", "柒", "捌", "玖"];
  if (num < 10) return digits[num];
  if (num === 10) return "壹拾";
  if (num < 20) return `壹拾${digits[num % 10]}`;
  if (num < 100) {
    const tens = Math.floor(num / 10);
    const ones = num % 10;
    return `${digits[tens]}拾${ones ? digits[ones] : ""}`;
  }
  const hundreds = Math.floor(num / 100);
  const rest = num % 100;
  if (rest === 0) return `${digits[hundreds]}佰`;
  if (rest < 10) return `${digits[hundreds]}佰零${digits[rest]}`;
  return `${digits[hundreds]}佰${toChineseCount(rest)}`;
}

function parseDateTime(dtStr) {
  const m = String(dtStr || "").trim().match(
    /^(\d{4})\s*[-年/.]\s*(\d{1,2})\s*[-月/.]\s*(\d{1,2})(?:日)?(?:[\sT]+(\d{1,2})\s*[:时点]\s*(\d{1,2})(?:分)?)?/
  );
  if (!m) return null;
  const Y = Number(m[1]);
  const M = Number(m[2]);
  const D = Number(m[3]);
  const H = m[4] !== undefined ? Number(m[4]) : 9;
  const I = m[5] !== undefined ? Number(m[5]) : 0;
  if (M < 1 || M > 12 || D < 1 || D > 31 || H < 0 || H > 23 || I < 0 || I > 59) return null;
  const dt = new Date(Y, M - 1, D, H, I, 0, 0);
  if (dt.getFullYear() !== Y || dt.getMonth() !== M - 1 || dt.getDate() !== D) return null;
  return dt;
}

function formatDateTime(dt) {
  const Y = String(dt.getFullYear());
  const M = String(dt.getMonth() + 1).padStart(2, "0");
  const D = String(dt.getDate()).padStart(2, "0");
  const H = String(dt.getHours()).padStart(2, "0");
  const I = String(dt.getMinutes()).padStart(2, "0");
  return `${Y}-${M}-${D} ${H}:${I}`;
}

function normalizeDateTime(dtStr, fallbackDate = null) {
  const parsed = parseDateTime(dtStr);
  if (parsed) return formatDateTime(parsed);
  if (fallbackDate instanceof Date) return formatDateTime(fallbackDate);
  return formatDateTime(new Date());
}

function splitDateTimeParts(dtStr) {
  const parsed = parseDateTime(dtStr) || new Date();
  return {
    Y: String(parsed.getFullYear()),
    M: String(parsed.getMonth() + 1).padStart(2, "0"),
    D: String(parsed.getDate()).padStart(2, "0"),
    H: String(parsed.getHours()).padStart(2, "0"),
    I: String(parsed.getMinutes()).padStart(2, "0")
  };
}

function addMinutes(dtStr, deltaMinutes) {
  const base = parseDateTime(dtStr) || new Date();
  return formatDateTime(new Date(base.getTime() + Math.round(Number(deltaMinutes || 0) * 60_000)));
}

function minutesBetween(startStr, endStr) {
  const a = parseDateTime(startStr);
  const b = parseDateTime(endStr);
  if (!a || !b) return 0;
  return Math.round((b.getTime() - a.getTime()) / 60_000);
}

function toCnDate(dtStr) {
  const p = splitDateTimeParts(dtStr);
  return `${p.Y}年${p.M}月${p.D}日`;
}

function toIsoDate(dtStr) {
  const p = splitDateTimeParts(dtStr);
  return `${p.Y}-${p.M}-${p.D}`;
}

/**
 * 统一推算全案三阶段（案发 -> 受案到现场 -> 来大队办案 -> 缴款结案）所有文书时间节点：
 * 1. 案发时间 (afsj)：针对当事人，发生单方事故损坏路产的时刻
 * 2. 受案时间 (acceptTime)：执法人员到达事故现场的时刻 -> 现场勘验笔录、现场照片、行驶证收集均在此阶段完成，且绝不晚于办案时间
 * 3. 办案时间 (handleTime)：当事人来到大队办案的时刻 -> 询问笔录、勘验示意图入卷、调查报告审批、通知书、存根落款、损坏清单落款、送达回证、放弃承诺书均以此为准
 * 4. 缴款/结案时间 (payTime / closeTime)：收费凭据表、结案报告、卷宗封面结案日期均以此为准，且绝不早于办案时间
 */
function inferCaseTimeline(input = {}, paymentInput = {}) {
  const fallbackNow = new Date();
  const afsj = normalizeDateTime(input.afsj, new Date(fallbackNow.getTime() - 90 * 60_000));

  let acceptTime = input.acceptTime
    ? normalizeDateTime(input.acceptTime, parseDateTime(addMinutes(afsj, 30)))
    : addMinutes(afsj, 30);
  if (minutesBetween(afsj, acceptTime) < 0) acceptTime = afsj;

  let handleTime = input.handleTime
    ? normalizeDateTime(input.handleTime, parseDateTime(addMinutes(acceptTime, 60)))
    : addMinutes(acceptTime, 60);
  if (minutesBetween(acceptTime, handleTime) < 0) handleTime = acceptTime;

  const sceneGap = Math.max(0, minutesBetween(acceptTime, handleTime));
  let defaultInquestStart;
  let defaultInquestEnd;
  let defaultPhotoTime;
  if (sceneGap >= 15) {
    defaultInquestStart = addMinutes(acceptTime, 5);
    defaultPhotoTime = addMinutes(acceptTime, 10);
    defaultInquestEnd = addMinutes(acceptTime, 15);
  } else if (sceneGap > 0) {
    const sStart = Math.floor(sceneGap * 0.2);
    const sEnd = sceneGap;
    const sPhoto = Math.floor((sStart + sEnd) / 2);
    defaultInquestStart = addMinutes(acceptTime, sStart);
    defaultPhotoTime = addMinutes(acceptTime, sPhoto);
    defaultInquestEnd = addMinutes(acceptTime, sEnd);
  } else {
    defaultInquestStart = acceptTime;
    defaultPhotoTime = acceptTime;
    defaultInquestEnd = acceptTime;
  }

  const inquestStart = input.inquestStartTime ? normalizeDateTime(input.inquestStartTime) : defaultInquestStart;
  const inquestEnd = input.inquestEndTime ? normalizeDateTime(input.inquestEndTime) : defaultInquestEnd;
  const photoTime = input.photoTime ? normalizeDateTime(input.photoTime) : defaultPhotoTime;

  const inquiryStart = input.inquiryStartTime ? normalizeDateTime(input.inquiryStartTime) : handleTime;
  const inquiryEnd = input.inquiryEndTime ? normalizeDateTime(input.inquiryEndTime) : addMinutes(inquiryStart, 10);

  const rawPayTime = paymentInput?.payTime || input.payTime || input.payment?.payTime || "";
  const defaultPayTime = addMinutes(inquiryEnd, 20);
  let payTime = rawPayTime ? normalizeDateTime(rawPayTime, parseDateTime(defaultPayTime)) : defaultPayTime;
  if (minutesBetween(handleTime, payTime) < 0) payTime = defaultPayTime;

  const closeTime = input.closeTime ? normalizeDateTime(input.closeTime) : addMinutes(payTime, 5);

  return {
    afsj,
    afDateIso: toIsoDate(afsj),
    afDateCn: toCnDate(afsj),
    acceptTime,
    acceptDateIso: toIsoDate(acceptTime),
    acceptDateCn: toCnDate(acceptTime),
    inquestStart,
    inquestEnd,
    inquestDateIso: toIsoDate(inquestStart),
    inquestDateCn: toCnDate(inquestStart),
    photoTime,
    photoDateIso: toIsoDate(photoTime),
    photoDateCn: toCnDate(photoTime),
    handleTime,
    handleDateIso: toIsoDate(handleTime),
    handleDateCn: toCnDate(handleTime),
    inquiryStart,
    inquiryEnd,
    inquiryDateIso: toIsoDate(inquiryStart),
    inquiryDateCn: toCnDate(inquiryStart),
    payTime,
    payDateIso: toIsoDate(payTime),
    payDateCn: toCnDate(payTime),
    closeTime,
    closeDateIso: toIsoDate(closeTime),
    closeDateCn: toCnDate(closeTime)
  };
}

function inferCarLocation(plateNo = "", partyAddress = "") {
  const p = String(plateNo || "").trim().toUpperCase();
  if (p.startsWith("青A") || p.startsWith("青O")) return "青海省西宁市";
  if (p.startsWith("青B")) return "青海省海东市";
  if (p.startsWith("青C")) return "青海省海北州";
  if (p.startsWith("青D")) return "青海省黄南州";
  if (p.startsWith("青E")) return "青海省海南州";
  if (p.startsWith("青F")) return "青海省果洛州";
  if (p.startsWith("青G")) return "青海省玉树州";
  if (p.startsWith("青H")) return "青海省海西州";
  const provMap = {
    "甘": "甘肃省", "宁": "宁夏回族自治区", "新": "新疆维吾尔自治区", "藏": "西藏自治区",
    "川": "四川省", "陕": "陕西省", "豫": "河南省", "鲁": "山东省", "冀": "河北省",
    "晋": "山西省", "蒙": "内蒙古自治区", "京": "北京市", "津": "天津市", "渝": "重庆市"
  };
  if (p && provMap[p[0]]) return provMap[p[0]];
  const m = String(partyAddress || "").match(/^(.+?(?:省|自治区|市)(?:.+?(?:市|州))?)/);
  return m ? m[1] : "青海省西宁市";
}

function formatRoadLossSummary(items = []) {
  const normalized = items
    .map((item) => ({
      id: String(item.id),
      createTime: String(item.createTime || "2020-07-28 18:43:00"),
      roadLcName: String(item.roadLcName || "").trim(),
      roadLcType: String(item.roadLcType || "损坏交通安全设施类").trim(),
      roadLcPrice: String(item.roadLcPrice || "0").trim(),
      roadLcUnit: String(item.roadLcUnit || "项").trim(),
      roadLcGg: String(item.roadLcGg || ""),
      roadLcBz: String(item.roadLcBz || "青海省高等级公路路产"),
      roadLcNote: String(item.roadLcNote || ""),
      quantity: Number(item.quantity || 1)
    }))
    .filter((item) => item.roadLcName && item.quantity > 0);

  const rawSum = normalized.reduce((acc, it) => acc + Number(it.roadLcPrice) * it.quantity, 0);
  const payTotal = Math.round(rawSum * 100) / 100;
  const payFixed = payTotal.toFixed(2);
  const amountword = toChineseCurrency(payTotal);
  const roadListStr = normalized.length
    ? `${normalized.map((it, i) => `${i + 1}.${it.roadLcName}${it.quantity}${it.roadLcUnit}`).join(";")}(共计${normalized.length}项)`
    : "";
  const proseList = normalized.map((it) => `损坏${it.roadLcName}${it.quantity}${it.roadLcUnit}；`).join("");

  return { normalized, payTotal, payFixed, amountword, roadListStr, proseList };
}

function buildBasicInfoPayload(input, userInfo = {}) {
  const brigade = getBrigadeByOrganId(userInfo.organId || input.organId || REAL_BRIGADE.organId);
  const off1 = brigade.officers.find((o) => o.name === input.mainOfficer) || brigade.officers[0];
  const off2 = brigade.officers.find((o) => o.name === input.subOfficer) || brigade.officers[1] || off1;

  const loss = formatRoadLossSummary(input.roadDamageList || []);
  const sexCode = input.partySex === "女" || input.partySex === "1" ? "1" : "0";
  const timeline = inferCaseTimeline(input);
  const afsj = timeline.afsj;
  const acceptTime = timeline.acceptTime;
  const afdd = String(input.afdd || "").trim();
  const workUnit = String(input.partyUnitPosition || "个体").trim();
  const occupation = String(input.occupation || "驾驶员").trim();

  const staff = `${off1.name},${off2.name}`;
  const staffId = `${off1.id},${off2.id}`;
  const certificateId = `${off1.cardNo},${off2.cardNo}`;
  const staffCertificateId = `${off1.name}(${off1.cardNo}),${off2.name}(${off2.cardNo})`;

  const agentArr = [{
    relationWithParty: "同一人",
    relationWithCase: "当事人",
    name: input.party,
    zhengjianType: "0",
    zhengjianNumber: input.partyIdNo,
    sex: sexCode,
    age: Number(input.partyAge || 35),
    tel: input.partyTel,
    adress: input.partyAddress,
    adressCode: input.partyZipCode || "",
    company: workUnit,
    position2: occupation,
    zigeNumber: input.partyEcertId || "",
    provincesAddress2: ""
  }];

  const otherInfo = {
    isBigTransfer: "否",
    MitigatePunishment: "否",
    lengthLimit: 18.1,
    widthLimit: 2.55,
    heightLimit: 4,
    radio3: "",
    provinceCode: "630000",
    roadDamageListDis: "",
    tempPunishContent: "",
    tempPunishContentConfigure: {},
    lawAgencies: brigade.organName,
    positionData: "",
    staffcateId: staffCertificateId,
    staffCertificateId,
    roadListStr: loss.roadListStr,
    amountword: loss.amountword,
    lsList: JSON.stringify(loss.normalized)
  };

  return {
    id: input.caseId || "",
    state: 1,
    caseSource: input.caseSource || "行政检查",
    caseSourceText: "",
    afsj,
    acceptTime,
    afdd,
    locationDescr: afdd,
    programType: COMPENSATION_FLOW.programType,
    caseType: COMPENSATION_FLOW.caseType,
    caseTypeId: COMPENSATION_FLOW.caseTypeId,
    processId: COMPENSATION_FLOW.processId,
    zfml: COMPENSATION_FLOW.zfml,
    zfmlId: COMPENSATION_FLOW.zfmlId,
    caseCauseId: COMPENSATION_FLOW.caseCauseId,
    caseCauseName: COMPENSATION_FLOW.caseCauseName,
    caseCauseNameCopy: COMPENSATION_FLOW.caseCauseName,
    illegalLaw: COMPENSATION_FLOW.illegalLaw,
    punishLaw: COMPENSATION_FLOW.punishLaw,
    organId: brigade.organId,
    organName: brigade.organName,
    staff,
    staffId,
    certificateId,
    lawPersonListId: [off1.id, off2.id],
    partyType: "1",
    party: input.party,
    partyIdType: "0",
    partyIdNo: input.partyIdNo,
    partySex: sexCode,
    partyAge: Number(input.partyAge || 35),
    partyTel: input.partyTel,
    partyAddress: input.partyAddress,
    partyZipCode: input.partyZipCode || "",
    partyUnitPosition: workUnit,
    occupation,
    partyEcertId: input.partyEcertId || "",
    agentPartyEcertId: JSON.stringify(agentArr),
    vehicleShipId: input.vehicleShipId,
    vehicleIdColor: input.vehicleIdColor || "蓝色",
    vehicleShipType: input.vehicleShipType || "小型轿车",
    brand: input.brand || "",
    ccertId: input.ccertId || "",
    payTotal: loss.payTotal,
    punishAmount: 0,
    roadDamageList: JSON.stringify(loss.normalized),
    otherInfo: JSON.stringify(otherInfo)
  };
}

function buildAllCompensationPayloads({ input, paymentInput = {}, caseNumber, brigade }) {
  const off1 = brigade.officers.find((o) => o.name === input.mainOfficer) || brigade.officers[0];
  const off2 = brigade.officers.find((o) => o.name === input.subOfficer) || brigade.officers[1] || off1;
  const recorderName = input.recorder || off1.name;
  const recOfficer = brigade.officers.find((o) => o.name === recorderName) || off1;
  const leader = brigade.leader;

  const timeline = inferCaseTimeline(input, paymentInput);
  const loss = formatRoadLossSummary(input.roadDamageList || []);
  const party = String(input.party || "").trim();
  const sexText = input.partySex === "女" || input.partySex === "1" ? "女" : "男";
  const ageStr = String(input.partyAge || "35");
  const idNo = String(input.partyIdNo || "").trim();
  const tel = String(input.partyTel || "").trim();
  const addr = String(input.partyAddress || "").trim();
  const workUnit = String(input.partyUnitPosition || "个体").trim();
  const occupation = String(input.occupation || "驾驶员").trim();
  const plate = String(input.vehicleShipId || "").trim();
  const vType = String(input.vehicleShipType || "小型轿车").trim();
  const carLocation = input.carLocation || inferCarLocation(plate, addr);
  const {
    afsj,
    acceptTime,
    acceptDateCn,
    inquestStart,
    inquestEnd,
    photoTime,
    inquiryStart,
    inquiryEnd,
    handleDateIso,
    handleDateCn,
    closeDateCn,
    closeTime
  } = timeline;
  const afdd = String(input.afdd || "").trim();
  const weather = String(input.weather || "晴").trim();

  const ownerIsSelf = input.vehicleOwnerIsSelf !== false && (!input.vehicleOwnerName || input.vehicleOwnerName === party);
  const ownerName = ownerIsSelf ? party : String(input.vehicleOwnerName).trim();
  const ownerAddr = ownerIsSelf ? addr : String(input.vehicleOwnerAddress || addr).trim();
  const ownerTel = ownerIsSelf ? tel : String(input.vehicleOwnerTel || tel).trim();

  const staffs = `${off1.name},${off2.name}`;
  const certificateIds = `${off1.cardNo},${off2.cardNo}`;
  const caseNameShort = `${party}损坏公路路产`;
  const caseNameFull = `${party}损坏公路路产案`;

  const processText = `${afsj},${party}驾驶${plate}${vType}行驶至${afdd}时发生单方交通事故，造成公路路产损坏。经现场勘验，${plate}${vType}损坏公路路产如下：${loss.proseList}损坏公路路产事实清楚、证据确凿，应予以认定。依据《中华人民共和国公路法》第八十五条、《路政管理规定》第三十一条、《青海省公路路产损坏补偿和占用费收费标准》之规定，应收取路产赔（补）偿费人民币:${loss.payFixed}`;
  const stageIllegalFact = `当事人${party}于${afsj}驾驶${plate}${vType}行驶至${afdd}时发生单方交通事故，造成公路附属设施等路产损坏。经现场勘验损坏公路路产如下：${loss.proseList}由询问笔录、勘验（检查）笔录、现场照片、现场图予以佐证。`;
  const evidenceSummary = "询问笔录壹份；勘验检查笔录壹页；现场勘验示意图壹份；";

  // Split date helpers
  const iq1 = splitDateTimeParts(inquiryStart);
  const iq2 = splitDateTimeParts(inquiryEnd);
  const k1 = splitDateTimeParts(inquestStart);
  const k2 = splitDateTimeParts(inquestEnd);
  const hd = splitDateTimeParts(handleDateIso);

  // 1. Stage LinkData payloads
  const stageForms = {
    INVESTIGATION: {
      caseNumber,
      caseCauseName: caseNameFull,
      scenName: party,
      sex: sexText,
      identi: idNo,
      relation: "当事人",
      orgName: workUnit,
      partyTel: tel,
      occupation,
      addr,
      carNo: plate,
      carType: vType,
      list: "",
      "evi-btn": "",
      zj_list: [],
      partyType: "1"
    },
    NOTICE: {
      caseNumber,
      caseName: `${party}涉嫌损坏公路路产`,
      party,
      address: addr,
      partyName: "",
      vehicleShipId: plate,
      vehicleShipType: vType,
      afsj,
      afdd,
      afddparty: brigade.organName,
      illegalFact: stageIllegalFact,
      illegalLaw: COMPENSATION_FLOW.illegalLaw,
      punishDecision: `应收取赔（补）偿费人民币：${loss.payFixed}`,
      doclist: ""
    },
    PARTY_RIGHTS: {
      caseNumber,
      caseCauseName: caseNameFull,
      illegalFact: stageIllegalFact,
      illegalLaw: COMPENSATION_FLOW.illegalLaw,
      punishLaw: COMPENSATION_FLOW.punishLaw,
      tempPunishAmount: loss.payFixed,
      fenge1: "",
      doclist: "",
      cl_table: [],
      "evi-btn": ""
    },
    PAYMENT: {
      caseNumber,
      caseName: caseNameFull,
      YScompensateSum: loss.payFixed,
      SScompensateSum: loss.payFixed,
      paymentTime: "",
      note: "",
      upload: "",
      list: [],
      punishLaw: "",
      doclist: "",
      tempPunishContentConfigure: ""
    },
    CLOSING: {
      caseNumber,
      caseName: caseNameFull,
      staff1: off1.name,
      certificateId1: off1.cardNo,
      party,
      partyIdNo: "",
      partyAddress: "",
      partyTel: "",
      staff2: off2.name,
      certificateId2: off2.cardNo,
      partyName: "",
      partyUnitAddress: "",
      partyUnitTel: "",
      partyManager: "",
      socialCreditCode: "",
      decision: processText,
      closeSituation: `当事人${party}自觉缴纳赔（补）偿费人民币：${loss.payFixed}。`,
      approveOpinions: "",
      approveTime: "",
      secondApproveOpinions: "",
      date: closeDateCn,
      secondApproveTime: "",
      note: "\\",
      partyType: "",
      staffs,
      certificateIds
    }
  };

  // 2. Document docData payloads
  const inquiryDoc = {
    caseNumber,
    startDataTime: inquiryStart,
    endTime: inquiryEnd,
    index: "1",
    inquiryAddress: input.inquiryAddress || brigade.servedAddress || afdd,
    inquiryStaff: [off1.name, off2.name],
    recordStaff: [recOfficer.name],
    inquiried: party,
    withcase: "当事人",
    inquiriedSex: sexText,
    inquiriedAge: ageStr,
    "inquiriedIdNo ": idNo,
    inquiriedIdNo: idNo,
    "inquiriedTel ": tel,
    inquiriedTel: tel,
    inquirieDUnitPosition: workUnit === "个体" ? `${workUnit}` : `${workUnit}${occupation}`,
    inquiriEDAddress: addr,
    organName: brigade.organName,
    staff1: off1.name,
    certificateId1: off1.cardNo,
    staff2: off2.name,
    certificateId2: off2.cardNo,
    quList: [
      { id: "q1", question: "你是否申请回避？", answer: "不需要回避。" },
      {
        id: "q2",
        question: `你好，我们是${brigade.organName}的执法人员：${staffs}。这是我们的执法证，执法证号分别为：${certificateIds}。现就你在${afdd}发生单方交通事故一案进行询问，请你如实回答，否则要承担法律责任。执法人员与你有直接利害关系的你可以申请回避。`,
        answer: "好的，不用申请回避。"
      },
      {
        id: "q3",
        question: "请问你的姓名、性别、年龄、住址、职业和身份证号是什么?",
        answer: `我叫${party}，${sexText}，${ageStr}岁，家住${addr}，职业是${occupation}，身份证号：${idNo}。`
      },
      {
        id: "q4",
        question: `请问${afsj}在${afdd}发生交通事故时，你是否在现场？`,
        answer: "我在现场。"
      },
      {
        id: "q5",
        question: `当时${plate}${vType}驾驶员是谁？`,
        answer: "是我。"
      },
      {
        id: "q6",
        question: `${plate}${vType}的车辆所有人是谁？其联系地址及电话是什么？`,
        answer: `车辆所有人是${ownerName}，联系地址：${ownerAddr}，联系电话是：${ownerTel}。`
      },
      {
        id: "q7",
        question: "请你将事故经过陈述一遍？",
        answer: `${afsj}，我驾驶${plate}${vType}行驶到${afdd}时发生交通事故，造成了如下公路路产损失：${loss.proseList}`
      },
      {
        id: "q8",
        question: `经路政执法人员与当事人现场勘验，你方交通事故造成路产损坏包括：${loss.proseList}请问你对造成的路产损坏有无异议？`,
        answer: "没有。"
      },
      { id: "q9", question: "你还有什么补充的？", answer: "没有了。" },
      {
        id: "q10",
        question: "请你仔细核对以上询问笔录是否与你所述一致，如果无异议，请签字确认。",
        answer: "以上笔录我已看过，和我所说一致。"
      }
    ],
    staffs,
    certificateIds,
    aY1: iq1.Y, aM1: iq1.M, aD1: iq1.D, aH1: iq1.H, aI1: iq1.I,
    aY2: iq2.Y, aM2: iq2.M, aD2: iq2.D, aH2: iq2.H, aI2: iq2.I
  };

  const inquestDoc = {
    caseNumber,
    caseName: caseNameFull,
    inquestStartTime: inquestStart,
    zhi: "",
    inquestEndTime: inquestEnd,
    weather,
    inquestAddress: afdd,
    staff1: off1.name,
    staffUnitAndPosition1: `${brigade.organName}${off1.rank || "执法员"}`,
    staff2: off2.name,
    staffUnitAndPosition2: `${brigade.organName}${off2.rank || "执法员"}`,
    partyPeople: party,
    partyPeopleUnitAndPosition: workUnit,
    pNamePeople: "",
    pNamePeopleUnitAndPosition: "",
    Invited: "",
    invitedUnitAndPosition: "",
    recorder: recOfficer.name,
    recorderUnitAndPosition: `${brigade.organName}${recOfficer.rank || "执法员"}`,
    inquestResult: `现场勘验中心位于${afdd}，当事人${party}驾驶${plate}${vType}行驶到${afdd}发生单方交通事故，经${brigade.organName}执法人员${staffs}连同当事人对事故现场进行勘验，共造成如下路产损失：${loss.proseList} 以上勘验结果均为在当事人的见证下完成，另有现场照片及现场图佐证。`,
    staffs,
    certificateIds,
    aY1: k1.Y, aM1: k1.M, aD1: k1.D, aH1: k1.H, aI1: k1.I,
    aY2: k2.Y, aM2: k2.M, aD2: k2.D, aH2: k2.H, aI2: k2.I
  };

  const makeAttachmentDoc = (titleDocName, storageIds = []) => {
    const slots = Array.from({ length: 10 }, (_, idx) => storageIds[idx] || "");
    return {
      caseNumber,
      "pictures-1": JSON.stringify(slots),
      zjly: "当事人提供",
      sjdd: afdd,
      sjtime: acceptDateCn,
      partyj: "",
      date: acceptDateCn,
      Date: acceptDateCn,
      titleDocName
    };
  };

  const makeScenePhotoDoc = (photoItems = []) => {
    const defaultNotes = [
      `肇事车辆：${plate} ${vType}行驶到 ${afdd}`,
      `事故造成如下路产损失：${loss.proseList.replace(/；$/, "")}`
    ];
    const obj = {
      tis: "",
      pTime: photoTime,
      pPla: afdd,
      pPeo: staffs
    };
    for (let i = 1; i <= 10; i += 1) {
      const item = photoItems[i - 1];
      obj[`pictures-${i}`] = item?.storageId || "";
      obj[`note${i}`] = item?.storageId ? (item.note || defaultNotes[i - 1] || `事故现场勘验照片（${i}）`) : "";
    }
    return obj;
  };

  const makeSketchDoc = (storageId = "", customDesc = "") => ({
    "pictures-1": storageId,
    sh: customDesc || `当事人${party}驾驶${plate} ${vType}行驶到 ${afdd}发生单方交通事故共造成如下路产损失：${loss.proseList}`,
    note: "/"
  });

  const investigationReportDoc = {
    carLocation: "",
    note: "/",
    evidence: evidenceSummary,
    secondApproveTime: "",
    secondApproveOpinions: "",
    certificateId1: off1.cardNo,
    caseNumber,
    partyName: "",
    caseName: caseNameShort,
    staff1: off1.name,
    approveTime: "",
    approveOpinions: "",
    staffs,
    staff2: off2.name,
    partyManager: "",
    process: processText,
    "vehicleType number": `${vType}、${plate}`,
    certificateId2: off2.cardNo,
    certificateIds,
    partyAddress: addr,
    party
  };

  const noticeDoc = {
    caseNumber,
    party,
    partyAddress: addr,
    caseName: caseNameFull,
    organName: brigade.organName,
    partyCopy: party,
    time: "",
    factDescription: processText,
    evidenceMaterial: evidenceSummary,
    note: COMPENSATION_FLOW.illegalLaw,
    flft: COMPENSATION_FLOW.punishLaw,
    payTotal: loss.payFixed,
    bank: brigade.bankAccountInfo,
    reconsiderationOrgan: brigade.organName,
    OrganName: brigade.organName,
    makeDate: handleDateIso,
    aY1: hd.Y, aM1: hd.M, aD1: hd.D
  };

  const damageListDoc = {
    caseName: caseNameShort,
    party,
    partyAddress: addr,
    partyName: workUnit,
    partyManager: "",
    carLocation,
    "vehicleType number": `${vType} ${plate}`,
    time: afsj,
    adress: afdd,
    roadDamageList: loss.normalized,
    payTotal: loss.payTotal,
    staff1: staffs,
    certificateId1: certificateIds,
    staff2: "",
    certificateId2: "",
    organName: brigade.organName,
    date: handleDateCn,
    amountdata: loss.payTotal,
    amountword: loss.amountword,
    aY1: hd.Y, aM1: hd.M, aD1: hd.D
  };

  const noticeStubDoc = {
    caseNumber,
    party,
    partyAddress: addr,
    partyName: workUnit,
    partyManager: "",
    carLocation,
    "vehicleType number": `${vType}、${plate}`,
    afsj: acceptTime,
    afdd,
    caseSituation: `${afsj},${party}驾驶${plate}${vType}行驶至${afdd}时发生单方交通事故，造成公路路产损坏。经现场勘验，${plate}${vType}损坏公路路产如下：${loss.proseList}`,
    illegalBasis: COMPENSATION_FLOW.illegalLaw,
    illegalLaw: "",
    payDecison: loss.payFixed,
    bankInfo: brigade.bankAccountInfo,
    dz: "",
    organName: brigade.organName,
    time: handleDateIso,
    note: "/",
    aY1: hd.Y, aM1: hd.M, aD1: hd.D
  };

  const makeDeliveryDoc = (docTitle) => {
    const rows = [{ a_name: docTitle, b_peo: "", c_date: handleDateCn, d_qz: "" }];
    return {
      caseNumber,
      server: party,
      caseName: caseNameFull,
      servedOrg: brigade.organName,
      servedAddress: input.servedAddress || brigade.servedAddress,
      list: rows,
      tableData: rows,
      note: "/",
      OrganName: brigade.organName,
      time: handleDateIso,
      aY1: hd.Y, aM1: hd.M, aD1: hd.D
    };
  };

  const waiverDoc = {
    caseNumber,
    organName: brigade.organName,
    partyName: party,
    startDataTime: handleDateCn,
    "chk-3": true,
    "chk-4": true,
    wsh: caseNumber,
    Telphone: tel,
    date: handleDateCn,
    aY1: hd.Y, aM1: hd.M, aD1: hd.D,
    aY2: hd.Y, aM2: hd.M, aD2: hd.D
  };

  const makeVoucherDoc = ({ payTime: explicitPayTime, payNumber, voucherStorageId = "" } = {}) => {
    const af = splitDateTimeParts(afsj);
    const resolvedPay = explicitPayTime
      ? inferCaseTimeline(input, { payTime: explicitPayTime }).payTime
      : timeline.payTime;
    const pt = splitDateTimeParts(resolvedPay);
    return {
      caseName: caseNameFull,
      afsj,
      afdd,
      payParty: party,
      payTime: `${pt.Y}-${pt.M}-${pt.D} ${pt.H}:${pt.I}`,
      payNumber: String(payNumber || "0011202566"),
      "pictures-1": voucherStorageId,
      "pictures-2": "",
      note: "/",
      aY1: af.Y, aM1: af.M, aD1: af.D, aH1: af.H, aI1: af.I,
      aY2: pt.Y, aM2: pt.M, aD2: pt.D, aH2: pt.H, aI2: pt.I
    };
  };

  const closingReportDoc = { ...stageForms.CLOSING };

  const makeArchivePayloads = ({ totalPages = 15, photoPages = 2, sketchPages = 1, closeDateStr = "" } = {}) => {
    const textPages = Math.max(1, totalPages - photoPages - sketchPages);
    const noMatch = String(caseNumber || "").match(/〕(\d+)号/);
    const seq = noMatch ? noMatch[1].padStart(4, "0") : "0001";
    const yearMatch = String(caseNumber || "").match(/〔(\d{4})〕/);
    const resolvedClose = closeDateStr ? closeDateStr.slice(0, 16) : closeTime;
    const closeParts = splitDateTimeParts(resolvedClose);
    const year = yearMatch ? yearMatch[1] : closeParts.Y;
    return {
      backupDoc: {
        beikaoDes: `本卷共有文件材料${toChineseCount(totalPages)}页，其中文字材料${toChineseCount(textPages)}页， 照片${toChineseCount(photoPages)}张，附图${toChineseCount(sketchPages)}张。`,
        note: "/"
      },
      coverForm: {
        caseNumber,
        organName: brigade.organName,
        caseName: caseNameFull,
        party,
        acceptTime: afsj,
        closeDate: resolvedClose,
        oName: brigade.organName,
        staff: staffs,
        closeResult: `当事人${party}自觉缴纳赔（补）偿费人民币：${loss.payFixed}。`,
        programType: "普通程序赔补偿案件",
        period: "30年",
        juanyeNo: `本卷壹件${toChineseCount(totalPages)}页`,
        qzh: "A01",
        mlh: "03",
        bh: `${year}${seq}`,
        staffs
      }
    };
  };

  const catalogDateByDocId = {
    [COMPENSATION_FLOW.docs.INQUEST]: timeline.inquestDateIso,
    [COMPENSATION_FLOW.docs.ATTACHMENT]: timeline.acceptDateIso,
    [COMPENSATION_FLOW.docs.SCENE_PHOTO]: timeline.photoDateIso,
    [COMPENSATION_FLOW.docs.INQUIRY]: timeline.inquiryDateIso,
    [COMPENSATION_FLOW.docs.SKETCH]: timeline.handleDateIso,
    [COMPENSATION_FLOW.docs.REPORT]: timeline.handleDateIso,
    [COMPENSATION_FLOW.docs.NOTICE]: timeline.handleDateIso,
    [COMPENSATION_FLOW.docs.NOTICE_STUB]: timeline.handleDateIso,
    [COMPENSATION_FLOW.docs.DAMAGE_LIST]: timeline.handleDateIso,
    [COMPENSATION_FLOW.docs.DELIVERY]: timeline.handleDateIso,
    [COMPENSATION_FLOW.docs.WAIVER]: timeline.handleDateIso,
    [COMPENSATION_FLOW.docs.VOUCHER]: timeline.payDateIso,
    [COMPENSATION_FLOW.docs.CLOSING_REPORT]: timeline.closeDateIso
  };

  const calibrateCatalogDates = (catalogList = []) =>
    (Array.isArray(catalogList) ? catalogList : []).map((item) => {
      if (!item || typeof item !== "object") return item;
      const docId = String(item.docId || "");
      let dateIso = catalogDateByDocId[docId] || "";
      if (!dateIso) {
        const title = String(item.name || item.docTypeName || "");
        if (/勘验检查笔录/.test(title)) dateIso = timeline.inquestDateIso;
        else if (/行驶证|驾驶证|身份证|证据材料附件/.test(title)) dateIso = timeline.acceptDateIso;
        else if (/现场照片/.test(title)) dateIso = timeline.photoDateIso;
        else if (/询问笔录/.test(title)) dateIso = timeline.inquiryDateIso;
        else if (/示意图|调查报告|通知书|损坏.*清单|送达回证|放弃.*承诺书/.test(title)) dateIso = timeline.handleDateIso;
        else if (/收费凭据/.test(title)) dateIso = timeline.payDateIso;
        else if (/结案报告/.test(title)) dateIso = timeline.closeDateIso;
      }
      return dateIso ? { ...item, completeTime: dateIso } : item;
    });

  return {
    timeline,
    loss,
    stageForms,
    docs: {
      inquiryDoc,
      inquestDoc,
      makeAttachmentDoc,
      makeScenePhotoDoc,
      makeSketchDoc,
      investigationReportDoc,
      noticeDoc,
      damageListDoc,
      noticeStubDoc,
      makeDeliveryDoc,
      waiverDoc,
      makeVoucherDoc,
      closingReportDoc,
      makeArchivePayloads,
      calibrateCatalogDates
    }
  };
}

module.exports = {
  COMPENSATION_FLOW,
  parseDateTime,
  normalizeDateTime,
  addMinutes,
  minutesBetween,
  toCnDate,
  toIsoDate,
  inferCaseTimeline,
  toChineseCurrency,
  toChineseCount,
  inferCarLocation,
  formatRoadLossSummary,
  buildBasicInfoPayload,
  buildAllCompensationPayloads
};
