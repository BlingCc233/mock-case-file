// Stand-in data so `npm run dev` renders in a plain browser. The desktop app always uses the preload bridge.
const officers = [
  { name: "段小燕", cardNo: "29000017034", rank: "一级主办", hasCaSeal: true },
  { name: "张景雲", cardNo: "29000017721", rank: "一级主办", hasCaSeal: true },
  { name: "马玲瑞", cardNo: "29000017490", rank: "一级行政执法员", hasCaSeal: true }
];
const damages = [
  { id: "234", roadLcName: "双波形梁护栏板", roadLcPrice: "455", roadLcUnit: "米", roadLcType: "公路沿线设施类" },
  { id: "20", roadLcName: "W形防撞护栏立柱（114mm--140mm）", roadLcPrice: "280", roadLcUnit: "根", roadLcType: "损坏交通安全设施类" },
  { id: "34", roadLcName: "防阻块", roadLcPrice: "26", roadLcUnit: "个", roadLcType: "损坏交通安全设施类" }
];
const unavailable = async () => { throw new Error("浏览器预览模式下不可用，请在桌面应用中操作"); };

export const previewApi = {
  getBootstrap: async () => ({
    realBrigade: { officers },
    simBrigade: { officers: [{ name: "韵家口高大", cardNo: "0102", rank: "一级主办" }, { name: "韵家口高大1", cardNo: "0102", rank: "一级行政执法员" }] },
    routePresets: [{ label: "G6 平西段 · 往平安", template: "G6京藏高速公路（北京至西藏）K1781+200m 往平安方向" }],
    commonRoadDamages: damages,
    roadDamageCatalog: damages,
    credentialsStatus: { loginHistory: [], savedUsers: [], signing: { verified: officers.map((o) => ({ officer: o.name, account: "预览数据" })) } },
    loginHistory: [],
    sessionStatuses: {}
  }),
  loginAccount: unavailable,
  ocrIdCard: unavailable,
  saveSigningOverride: unavailable,
  runPrepareCase: unavailable,
  runFinalizeArchive: unavailable,
  fetchDocPdf: unavailable,
  exportSignedPdfs: unavailable,
  onProgress: () => () => {}
};
