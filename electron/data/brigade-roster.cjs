"use strict";

const roadDamageCatalog = require("./road-damage-catalog.json");
const { VERIFIED_OFFICER_ACCOUNTS, VERIFIED_SEAL_CODES, SEALS } = require("../signing-accounts.cjs");

function enrichOfficer(o) {
  return Object.freeze({
    ...o,
    hasCaSeal: Boolean(VERIFIED_OFFICER_ACCOUNTS[o.name]),
    sealCode: VERIFIED_SEAL_CODES[o.name] || ""
  });
}

// Official 韵家口大队 (organId: 009ee4f252643b7ea9a50e4ed47f0d23)
const REAL_BRIGADE = Object.freeze({
  mode: "official",
  organId: "009ee4f252643b7ea9a50e4ed47f0d23",
  organName: "青海省交通运输综合行政执法西宁高速支队韵家口大队",
  servedAddress: "青海省交通运输综合行政执法西宁高速支队韵家口大队案件处理大厅",
  bankAccountInfo: "青海省财政厅非税收入待解缴科目",
  officialSeal: SEALS.YJK_OFFICIAL_SEAL,
  leader: Object.freeze({
    name: "史正健",
    account: "史正健",
    userId: "1ad075a9c9f667558f7cfcb0e3c170fa",
    officerId: "de23c5c601f2e876d361ea2a7cb69b2b",
    cardNo: "29000090134",
    rank: "大队长",
    hasCaSeal: true,
    sealCode: VERIFIED_SEAL_CODES["史正健"],
    officialSealCode: SEALS.YJK_OFFICIAL_SEAL.code,
    approvalOpinion: "案件事实清楚，证据确凿。同意调查结论。"
  }),
  officers: Object.freeze([
    { name: "段小燕", id: "d295e5a1babf999689517be1c1bb0d36", userId: "4d37c8dbb7754d1kbgab9d73dxxa3151", cardNo: "29000017034", rank: "一级主办" },
    { name: "张景雲", id: "6bb7e3a3cea8712441e1903d0ef2a294", userId: "a637dae125a745b91f3003ab89ee670c", cardNo: "29000017721", rank: "一级主办" },
    { name: "马玲瑞", id: "eefd5da62ed06675c16284af847489a3", userId: "4d37c8dbb7754d1kbgab9d73dxxa2253", cardNo: "29000017490", rank: "一级行政执法员" },
    { name: "黄昇鹏", id: "0373acf174834d257cea787b86e0f885", userId: "4d37c8dbb7754d1ba342b9d73d03a588", cardNo: "29000017858", rank: "一级行政执法员" },
    { name: "李得祥", id: "383c776d790d98daceb7273942f973f5", userId: "4d37c8dbb7754d1kbgab9d73dxxa1859", cardNo: "29000017453", rank: "一级行政执法员" },
    { name: "李芬红", id: "bb11ac1e5e908adacab61d0b003e06a2", userId: "4d37c8dbb7754d1kbgab9d73dxxa3203", cardNo: "29000017866", rank: "一级主办" },
    { name: "李文香", id: "ed6a49e7e5a547ab21e387efbbe89001", userId: "297d70f890d5399007844c3a6f4ee296", cardNo: "29000017831", rank: "一级主办" },
    { name: "兰萍萍", id: "e79d6004b298a7c0326043d7c83b045f", userId: "4d37c8dbb7754d1ba342b9d73d03a1117", cardNo: "29000017334", rank: "一级行政执法员" },
    { name: "张彩琪", id: "276e0ca9849f86c91860ab74efd4a2ce", userId: "4d37c8dbb7754d1ba342b9d73d03a1408", cardNo: "29000090114", rank: "一级行政执法员" },
    { name: "李彩燕", id: "8837ecea709d5a123b67318184db83fc", userId: "2f3f4c6093f1b71c1ed1110b0b3db224", cardNo: "2900001098", rank: "一级行政执法员" },
    { name: "唐宁", id: "34796c165ac6dc3f4396b31c710fd000", userId: "4d3329417f701e0620a329783bd67713", cardNo: "29000090130", rank: "一级行政执法员" },
    { name: "史正健", id: "de23c5c601f2e876d361ea2a7cb69b2b", userId: "1ad075a9c9f667558f7cfcb0e3c170fa", cardNo: "29000090134", rank: "大队长" },
    { name: "曹福泰", id: "b39161e25a52239d0d84d5823d898755", userId: "8090d27b2ac6be5688097d91e90795e5", cardNo: "29000090151", rank: "一级行政执法员" },
    { name: "宁戎", id: "c664defd572cb43b585494ad07db732e", userId: "4d37c8dbb7754d1ba342b9d73d03a602", cardNo: "29000090141", rank: "一级行政执法员" }
  ].map(enrichOfficer))
});

// Simulation 西宁高支测试 (organId: 508166a70f30702e788bb24a27d00446)
const SIM_BRIGADE = Object.freeze({
  mode: "simulation",
  organId: "508166a70f30702e788bb24a27d00446",
  organName: "西宁高支测试",
  servedAddress: "西宁高支测试韵家口大队案件处理大厅",
  bankAccountInfo: "青海省财政厅非税收入待解缴科目",
  officialSeal: SEALS.YJK_OFFICIAL_SEAL,
  leader: Object.freeze({
    name: "韵家口高大",
    account: "韵家口高大",
    userId: "27af24cca308255ef376358c9e6e1c0e",
    officerId: "8b1c993dc08b6438a2fddae82a7d7482",
    cardNo: "0102",
    rank: "模拟负责人（签章调用史正健）",
    hasCaSeal: true,
    approvalOpinion: "案件事实清楚，证据确凿。同意调查结论。"
  }),
  officers: Object.freeze([
    { name: "韵家口高大", id: "8b1c993dc08b6438a2fddae82a7d7482", userId: "27af24cca308255ef376358c9e6e1c0e", cardNo: "0102", rank: "一级主办", defaultSignerAlias: "段小燕", hasCaSeal: true },
    { name: "韵家口高大1", id: "1f3ca0747a1ad8ee131f72f73f469855", userId: "8fa951328499b733cb359c9cfdedf7e1", cardNo: "0102", rank: "一级行政执法员", defaultSignerAlias: "张景雲", hasCaSeal: true }
  ])
});

const ROUTE_PRESETS = Object.freeze([
  { code: "G6-PX-E", label: "G6 平西段 · 往平安", template: "G6京藏高速公路（北京至西藏）K1781+200m 往平安方向" },
  { code: "G6-PX-W", label: "G6 平西段 · 往西宁", template: "G6京藏高速公路（北京至西藏）K1790+600m 往西宁方向" },
  { code: "G6-XGJ", label: "G6 西过境 · 往湟源", template: "G6京藏高速公路（西过境段）K1816+500m 往湟源方向" },
  { code: "S101-XH", label: "S101 西互高速 · 往互助", template: "S101西宁高速公路（韵家口至互助）K15+000m 往互助方向" }
]);

const COMMON_ROAD_DAMAGE_IDS = Object.freeze([
  "234", // 双波形梁护栏板 455 元/米
  "20",  // W形防撞护栏立柱（114mm--140mm） 280 元/根
  "34",  // 防阻块 26 元/个
  "235", // 三波波形梁护栏
  "35",  // 柱帽
  "26",  // 轮廓标
  "29"   // 防眩板
]);

function getCommonRoadDamages() {
  const matchers = [
    (r) => r.roadLcName === "双波形梁护栏板",
    (r) => r.roadLcName.includes("W形防撞护栏立柱（114mm"),
    (r) => r.roadLcName === "防阻块",
    (r) => r.roadLcName === "波形梁立柱帽" || r.roadLcName.includes("立柱帽"),
    (r) => r.roadLcName === "波形梁护栏板",
    (r) => r.roadLcName.includes("轮廓标"),
    (r) => r.roadLcName.includes("防眩"),
    (r) => r.roadLcName.includes("防撞桶"),
    (r) => r.roadLcName.includes("刺铁丝")
  ];
  const picked = [];
  const seen = new Set();
  for (const match of matchers) {
    const found = roadDamageCatalog.find((item) => !seen.has(item.id) && Number.isFinite(Number(item.roadLcPrice)) && match(item));
    if (found) {
      seen.add(found.id);
      picked.push(found);
      if (picked.length === 8) break;
    }
  }
  return picked;
}

function getBrigadeByOrganId(organId) {
  if (organId === SIM_BRIGADE.organId) return SIM_BRIGADE;
  return REAL_BRIGADE;
}

module.exports = {
  REAL_BRIGADE,
  SIM_BRIGADE,
  ROUTE_PRESETS,
  roadDamageCatalog,
  getCommonRoadDamages,
  getBrigadeByOrganId
};
