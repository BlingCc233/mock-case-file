import "@fontsource/noto-sans-sc/700.css";
import "@fontsource/noto-sans-sc/900.css";
import "@fontsource/noto-serif-sc/900.css";
import "@fontsource/barlow/500.css";
import "@fontsource/barlow/600.css";
import "@fontsource/barlow-condensed/600.css";
import "@fontsource/barlow-condensed/700.css";
import "@fontsource/barlow-condensed/800.css";
import "./styles.css";
import morphdom from "morphdom";
import { appView, derive, loadingView, STEPS } from "./views.js";
import { addMinutesFormatted, formatDateObj, nowFormatted, parseDateTime, previewTimeline, readFileAsDataUrl } from "./format.js";
import { previewApi } from "./preview-api.js";

const api = () => window.compensationDesk || previewApi;
const root = document.querySelector("#app");

/** Unwrap IPC envelopes so structured errors (code/username) survive contextBridge. */
async function callApi(method, payload) {
  const res = await api()[method](payload);
  if (res && res.__deskError) {
    const err = new Error(res.__deskError.message || "操作失败");
    err.code = res.__deskError.code || "ERROR";
    if (res.__deskError.username) err.username = res.__deskError.username;
    if (res.__deskError.caseRef) err.caseRef = res.__deskError.caseRef;
    throw err;
  }
  return res;
}

const emptyEvidence = () => ({ driverLicensePhotos: [], vehicleLicensePhotos: [], scenePhotos: [], sketchPhoto: null, sketchDesc: "" });

function defaultArchivePayTime(handleTimeStr) {
  const hd = parseDateTime(handleTimeStr, { requireTime: true });
  if (!hd) return nowFormatted(0);
  const now = new Date();
  const sameDay = hd.getFullYear() === now.getFullYear()
    && hd.getMonth() === now.getMonth()
    && hd.getDate() === now.getDate();
  if (sameDay && now.getTime() >= hd.getTime()) return formatDateObj(now);
  return addMinutesFormatted(handleTimeStr, 30);
}

/** Everything that belongs to one case; a fresh copy starts the next one so nothing leaks across. */
const emptyCase = () => ({
  afsj: nowFormatted(-90),
  acceptTime: nowFormatted(-60),
  handleTime: nowFormatted(0),
  weather: "晴",
  party: "",
  partySex: "男",
  partyAge: "",
  partyIdNo: "",
  partyTel: "",
  partyAddress: "",
  partyUnitPosition: "个体",
  occupation: "驾驶员",
  partyEcertId: "",
  vehicleShipId: "",
  vehicleIdColor: "蓝色",
  vehicleShipType: "小型轿车",
  vehicleOwnerIsSelf: true,
  vehicleOwnerName: "",
  vehicleOwnerTel: "",
  vehicleOwnerAddress: "",
  roadDamageList: [],
  evidence: emptyEvidence(),
  payment: { payNumber: "", payTime: nowFormatted(30), payTimeCustom: false, voucherPhoto: null }
});

const state = {
  boot: null,
  mode: "official",
  tab: "notice",
  step: 0,
  direction: "fwd",
  searchQuery: "",
  opinionEditOpen: false,
  signingModal: false,
  loginModal: null,
  archiveOpen: false,
  pdfModal: null,
  ocrScanning: false,
  loggingIn: "",
  swapTurns: 0,
  intro: true,
  toasts: [],
  invalid: new Set(),
  running: false,
  runKind: "",
  runError: "",
  runErrorCode: "",
  runCaseRef: "",
  docStates: {},
  archiveError: "",
  progressStep: 0,
  progressTotal: 14,
  logs: [],
  result: null,
  archiveResult: null,
  form: {
    mainOfficer: "段小燕",
    subOfficer: "张景雲",
    recorderRole: "sub",
    mainSignerOverride: "段小燕",
    subSignerOverride: "张景雲",
    afdd: "G6京藏高速公路（北京至西藏）K1781+200m 往平安方向",
    leaderOpinion: "案件事实清楚，证据确凿。同意调查结论。",
    ...emptyCase()
  }
};

/* ------------------------------------------------------------------ render */

let frame = 0;
let composing = false;

function render() {
  if (!state.boot) {
    root.innerHTML = loadingView();
    return;
  }
  cancelAnimationFrame(frame);
  frame = 0;
  morphdom(root, appView(state), {
    getNodeKey: (node) => node.getAttribute?.("data-key") || node.id || undefined,
    onBeforeElUpdated(from, to) {
      if (from.tagName === "DETAILS") to.open = from.open;
      if (from.type === "file") return false;
      return !from.isEqualNode(to);
    }
  });
}

/** Coalesce bursts of input into one paint. */
function schedule() {
  if (!frame && !composing) frame = requestAnimationFrame(render);
}

let toastId = 0;
function toast(text, kind = "warn") {
  const id = ++toastId;
  state.toasts = [...state.toasts.slice(-2), { id, text, kind }];
  render();
  setTimeout(() => dismissToast(id), kind === "ok" ? 9000 : 7000);
}
function dismissToast(id) {
  if (!state.toasts.some((t) => t.id === id)) return;
  state.toasts = state.toasts.filter((t) => t.id !== id);
  render();
}

function goStep(next) {
  const step = Math.max(0, Math.min(STEPS.length - 1, next));
  if (step === state.step || state.running) return;
  state.direction = step > state.step ? "fwd" : "back";
  state.step = step;
  state.tab = STEPS[step].tab;
  state.searchQuery = "";
  render();
}

const jumpTo = (id) => goStep(STEPS.findIndex((s) => s.id === id));

/* ------------------------------------------------------------------ actions */

function switchMode(mode) {
  if (state.running || state.mode === mode) return;
  state.mode = mode;
  const brigade = mode === "simulation" ? state.boot.simBrigade : state.boot.realBrigade;
  if (mode === "simulation") {
    state.form.mainOfficer = brigade.officers[0]?.name || "韵家口高大";
    state.form.subOfficer = brigade.officers[1]?.name || "韵家口高大1";
  } else {
    state.form.mainOfficer = "段小燕";
    state.form.subOfficer = "张景雲";
  }
  render();
}

function setDamage(index, quantity) {
  state.form.roadDamageList[index].quantity = Number(quantity.toFixed(2));
  render();
}

function addRoadDamage(id) {
  const item = state.boot.roadDamageCatalog.find((r) => r.id === id);
  if (!item) return;
  const existing = state.form.roadDamageList.find((r) => r.id === id);
  if (existing) existing.quantity = Number((Number(existing.quantity) + 1).toFixed(2));
  else state.form.roadDamageList.push({ ...item, quantity: 1 });
  state.invalid.delete("roadDamageList");
  render();
}

async function addEvidence(key, files) {
  const images = [...files].filter((f) => f.type.startsWith("image/"));
  if (!images.length) return toast("请选择图片文件（JPG、PNG 等）。");
  const loaded = await Promise.all(images.map(readFileAsDataUrl));
  if (key === "sketchPhoto") state.form.evidence.sketchPhoto = loaded[0];
  else state.form.evidence[key].push(...loaded);
  render();
}

async function scanIdCard(file) {
  if (!file || state.ocrScanning) return;
  state.ocrScanning = true;
  render();
  try {
    const res = await callApi("ocrIdCard", await readFileAsDataUrl(file));
    const map = { name: "party", sex: "partySex", age: "partyAge", idNumber: "partyIdNo", address: "partyAddress" };
    let filled = 0;
    for (const [from, to] of Object.entries(map)) {
      if (!res[from]) continue;
      state.form[to] = res[from];
      state.invalid.delete(to);
      filled += 1;
    }
    toast(filled ? `身份证识别完成，已填入 ${filled} 项，请核对。` : "没有识别出有效内容，请换一张清晰的照片。", filled ? "ok" : "warn");
  } catch (err) {
    toast(`身份证识别失败：${err.message}`);
  } finally {
    state.ocrScanning = false;
    render();
  }
}

function openLoginModal({ username = "", role = "执法系统登录", target = "main", onSuccess = null, error = "" } = {}) {
  if (state.running || state.loggingIn) return;
  state.loginModal = { username: String(username || ""), role, target, error, busy: false, onSuccess };
  render();
  requestAnimationFrame(() => {
    const pwd = document.querySelector("#loginPassword");
    if (pwd) pwd.focus();
    else document.querySelector("#loginUsername")?.focus();
  });
}

function closeLoginModal() {
  if (state.loginModal?.busy) return;
  state.loginModal = null;
  render();
}

function promptLoginFor(error, onSuccess) {
  const account = String(error?.username || "");
  const target = account === "史正健" ? "leader" : "main";
  openLoginModal({
    username: account,
    role: target === "leader" ? "审批会话登录" : "主办会话登录",
    target,
    error: error?.message || "",
    onSuccess
  });
}

/** 谁登录谁就是本案主办人，并根据账号所属机构自动对齐正式/模拟模式，避免模式错位。 */
function applyLoggedInOfficer(username, organId = "") {
  const name = String(username || "").trim();
  if (!name) return;
  const simBrigade = state.boot?.simBrigade;
  const realBrigade = state.boot?.realBrigade;
  const isSimAccount = (organId && organId === simBrigade?.organId)
    || (!organId && (simBrigade?.officers || []).some((o) => o.name === name));
  if (isSimAccount) {
    state.mode = "simulation";
    const simOfficers = (simBrigade?.officers || []).map((o) => o.name);
    state.form.mainOfficer = simOfficers.includes(name) ? name : (simOfficers[0] || "韵家口高大");
    const others = simOfficers.filter((n) => n !== state.form.mainOfficer);
    if (!simOfficers.includes(state.form.subOfficer) || state.form.subOfficer === state.form.mainOfficer) {
      state.form.subOfficer = others[0] || "韵家口高大1";
    }
    return;
  }
  if (state.mode === "simulation") {
    state.mode = "official";
  }
  const previous = state.form.mainOfficer;
  const realOfficers = (realBrigade?.officers || []).map((o) => o.name);
  state.form.mainOfficer = name;
  const others = realOfficers.filter((n) => n !== name);
  if (!realOfficers.includes(state.form.subOfficer) || state.form.subOfficer === name) {
    state.form.subOfficer = (previous && previous !== name && realOfficers.includes(previous))
      ? previous
      : (others[0] || state.form.subOfficer);
  }
}

async function login({ username: rawUsername, password: rawPassword } = {}) {
  if (state.loggingIn) return;
  const username = String(rawUsername || "").trim();
  const password = String(rawPassword || "");
  if (!username) {
    if (state.loginModal) { state.loginModal.error = "请输入执法系统登录账号"; render(); }
    else toast("请输入执法系统登录账号");
    return;
  }
  const target = state.loginModal?.target || "main";
  const onSuccess = state.loginModal?.onSuccess || null;
  if (state.loginModal) { state.loginModal.busy = true; state.loginModal.error = ""; }
  state.loggingIn = username;
  render();
  let result = null;
  let success = false;
  try {
    result = await callApi("loginAccount", { username, password });
    state.boot = await callApi("getBootstrap");
    if (target === "main") applyLoggedInOfficer(result?.username || username, result?.organId || "");
    success = true;
  } catch (err) {
    if (state.loginModal) {
      state.loginModal.busy = false;
      state.loginModal.error = err.message;
    } else {
      toast(err.message);
    }
  } finally {
    state.loggingIn = "";
    if (success) state.loginModal = null;
    render();
  }
  if (success) {
    const name = result?.username || username;
    const savedNote = result?.credentialSaved ? "，帐密已保存" : "";
    toast(result?.reused ? `已复用「${name}」的有效会话` : `「${name}」登录成功${savedNote}`, "ok");
    if (onSuccess) {
      try { await onSuccess(); } catch (err) { toast(err.message); }
    }
  }
}

async function submitLoginForm() {
  const username = document.querySelector("#loginUsername")?.value?.trim() ?? state.loginModal?.username ?? "";
  const password = document.querySelector("#loginPassword")?.value ?? "";
  await login({ username, password });
}

async function reuseSession(username, target = "main") {
  if (state.loggingIn) return;
  state.loggingIn = username;
  render();
  let needLogin = false;
  try {
    const result = await callApi("loginAccount", { username, password: "" });
    state.boot = await callApi("getBootstrap");
    if (target === "main") applyLoggedInOfficer(result?.username || username, result?.organId || "");
    toast(result?.reused ? `已复用「${username}」的有效会话` : `「${username}」登录成功`, "ok");
  } catch (err) {
    if (err.code === "INVALID_CREDENTIAL" || /密码/.test(err.message)) needLogin = true;
    else toast(err.message);
  } finally {
    state.loggingIn = "";
    render();
  }
  if (needLogin) {
    const role = target === "leader" ? "审批会话登录" : "主办会话登录";
    openLoginModal({ username, role, target });
  }
}

const runContext = () => {
  const v = derive(state);
  return { v, loginAccount: v.loginAccount, recorder: v.recorder };
};

function validate() {
  const f = state.form;
  const { v } = runContext();
  const fail = (message, section, fields = []) => {
    state.invalid = new Set(fields);
    toast(message);
    jumpTo(section);
    document.querySelector(`[aria-invalid="true"]`)?.focus();
    return false;
  };
  const missingScene = ["afdd", "afsj", "acceptTime", "handleTime"].filter((k) => !String(f[k] || "").trim());
  if (missingScene.length) return fail("请完整填写案发地点、案发时间、受案时间与办案时间。", "scene", missingScene);
  const tl = previewTimeline(f);
  if (tl.error) return fail(tl.error, "scene", tl.badFields);
  if (v.missingParty.length) return fail("请完整填写当事人姓名、身份证号、联系电话、住址与肇事车牌号。", "party", v.missingParty);
  if (!f.roadDamageList.length) return fail("请至少选择一项损坏公路路产。", "loss", ["roadDamageList"]);
  if (!v.sim && f.mainOfficer === f.subOfficer) return fail("行政执法须至少两名执法人员，主办与协办不能为同一人。", "crew");
  if (!v.mainCa || !v.subCa) {
    return fail(`${!v.mainCa ? v.mainSigner : v.subSigner} 尚未绑定省 CA 签章，请在“签章库”补充或改选其他执法人员。`, "crew");
  }
  return true;
}

async function runPrepare() {
  if (state.running || !validate()) return;
  const { loginAccount, recorder } = runContext();
  Object.assign(state, {
    running: true, runKind: "prepare", runError: "", runErrorCode: "", runCaseRef: "", docStates: {}, logs: [], progressStep: 0, progressTotal: 14,
    result: null, archiveResult: null, archiveError: "", invalid: new Set()
  });
  render();
  let loginPrompt = null;
  try {
    state.result = await callApi("runPrepareCase", { ...state.form, recorder, mode: state.mode, loginAccount });
    state.result.loginAccount = loginAccount;
    state.boot = await callApi("getBootstrap");
  } catch (err) {
    if (err.code === "LOGIN_REQUIRED") loginPrompt = err;
    else Object.assign(state, { runError: err.message, runErrorCode: err.code, runCaseRef: err.caseRef || "" });
  } finally {
    state.running = false;
    render();
  }
  if (loginPrompt) promptLoginFor(loginPrompt, runPrepare);
}

async function runArchive() {
  if (!state.result?.caseId || state.running) return;
  const payDt = parseDateTime(state.form.payment.payTime, { requireTime: true });
  const handleDt = parseDateTime(state.form.handleTime, { requireTime: true });
  if (!payDt) {
    state.archiveError = "请按 YYYY-MM-DD HH:mm 格式填写缴款时间。";
    render();
    return;
  }
  if (handleDt && payDt.getTime() < handleDt.getTime()) {
    state.archiveError = "缴款时间不能早于来大队办案时间。";
    render();
    return;
  }
  const { loginAccount, recorder } = runContext();
  Object.assign(state, { running: true, runKind: "archive", archiveError: "", progressStep: 0, progressTotal: 5 });
  render();
  let loginPrompt = null;
  try {
    state.archiveResult = await callApi("runFinalizeArchive", {
      caseId: state.result.caseId,
      input: { ...state.form, recorder, mode: state.mode, loginAccount },
      paymentInput: state.form.payment
    });
  } catch (err) {
    if (err.code === "LOGIN_REQUIRED") loginPrompt = err;
    else state.archiveError = err.message;
  } finally {
    state.running = false;
    render();
  }
  if (loginPrompt) promptLoginFor(loginPrompt, runArchive);
}

async function previewDoc(index) {
  const doc = state.result?.completedDocs?.[index];
  if (!doc?.storageId) return;
  try {
    const res = await callApi("fetchDocPdf", { username: state.result.loginAccount, storageId: doc.storageId, createTime: doc.createTime });
    const bytes = Uint8Array.from(atob(res.base64), (c) => c.charCodeAt(0));
    closePdf();
    state.pdfModal = { title: doc.title, url: URL.createObjectURL(new Blob([bytes], { type: "application/pdf" })) + "#navpanes=0&view=FitH" };
    render();
  } catch (err) {
    if (err.code === "LOGIN_REQUIRED") return promptLoginFor(err, () => previewDoc(index));
    toast(`加载 PDF 失败：${err.message}`);
  }
}

function closePdf() {
  if (state.pdfModal?.url) URL.revokeObjectURL(state.pdfModal.url.split("#")[0]);
  state.pdfModal = null;
}

async function exportPdfs() {
  if (!state.result) return;
  try {
    const out = await callApi("exportSignedPdfs", {
      username: state.result.loginAccount,
      caseNumber: state.result.caseNumber,
      docs: state.result.completedDocs
    });
    if (out?.ok) toast(`已导出 ${out.count} 份签章 PDF 至 ${out.targetDir}`, "ok");
  } catch (err) {
    if (err.code === "LOGIN_REQUIRED") return promptLoginFor(err, exportPdfs);
    toast(`导出失败：${err.message}`);
  }
}

async function saveSigningAccount() {
  const value = (id) => document.querySelector(id)?.value?.trim();
  const officer = value("#newSignOfficer");
  try {
    await callApi("saveSigningOverride", { officer, idCard: value("#newSignIdCard"), password: value("#newSignPwd") });
    state.boot = await callApi("getBootstrap");
    for (const id of ["#newSignOfficer", "#newSignIdCard", "#newSignPwd"]) document.querySelector(id).value = "";
    toast(`已启用 ${officer} 的签章绑定。`, "ok");
  } catch (err) {
    toast(err.message);
  }
}

function pickLoginUser(v) {
  if (!v || !state.loginModal || state.loginModal.busy) return;
  state.loginModal.username = v;
  state.loginModal.error = "";
  render();
  const usernameInput = document.querySelector("#loginUsername");
  if (usernameInput) usernameInput.value = v;
  const savedSet = new Set(state.boot?.credentialsStatus?.savedUsers || []);
  if (savedSet.has(v)) {
    login({ username: v, password: "" });
    return;
  }
  document.querySelector("#loginPassword")?.focus();
}

const actions = {
  "mode-official": () => switchMode("official"),
  "mode-sim": () => switchMode("simulation"),
  "login-main": () => {
    const { loginAccount } = runContext();
    openLoginModal({ username: loginAccount, role: "主办会话登录", target: "main" });
  },
  "login-leader": () => {
    openLoginModal({ username: "史正健", role: "审批会话登录", target: "leader" });
  },
  "close-login-modal": closeLoginModal,
  "open-signing-modal": () => { state.signingModal = true; render(); },
  "close-signing-modal": () => { state.signingModal = false; render(); },
  "open-archive": () => {
    if (!state.form.payment.payTimeCustom || !String(state.form.payment.payTime || "").trim()) {
      state.form.payment.payTime = defaultArchivePayTime(state.form.handleTime);
    }
    state.archiveOpen = true;
    render();
  },
  "close-archive": () => { state.archiveOpen = false; render(); },
  "close-pdf-modal": () => { closePdf(); render(); },
  "toggle-opinion": () => {
    state.opinionEditOpen = !state.opinionEditOpen;
    render();
    document.querySelector('[data-bind="leaderOpinion"]')?.focus();
  },
  "clear-search": () => { state.searchQuery = ""; render(); document.querySelector("#lcSearchBox")?.focus(); },
  "swap-officers": () => {
    const f = state.form;
    [f.mainOfficer, f.subOfficer] = [f.subOfficer, f.mainOfficer];
    if (state.mode === "simulation") [f.mainSignerOverride, f.subSignerOverride] = [f.subSignerOverride, f.mainSignerOverride];
    state.swapTurns += 1;
    render();
  },
  "next": () => goStep(state.step + 1),
  "prev": () => goStep(state.step - 1),
  "run-prepare": runPrepare,
  "run-archive": runArchive,
  "dismiss-error": () => {
    Object.assign(state, { runError: "", runErrorCode: "", runCaseRef: "", docStates: {}, progressStep: 0 });
    render();
  },
  "export-pdfs": exportPdfs,
  "reset-case": () => {
    Object.assign(state.form, emptyCase());
    Object.assign(state, {
      result: null, archiveResult: null, archiveError: "", runError: "", runErrorCode: "", runCaseRef: "", docStates: {}, logs: [], progressStep: 0,
      searchQuery: "", tab: "notice", invalid: new Set(), step: 0, direction: "back"
    });
    render();
  },
  "save-signing-account": saveSigningAccount
};

/* ------------------------------------------------------------------ events */

/** [data attribute, handler] pairs, matched against the clicked element or its ancestors. */
const clicks = [
  ["data-pick-user", pickLoginUser],
  ["data-action", (v) => actions[v]?.()],
  ["data-goto", (v) => goStep(Number(v))],
  ["data-tab", (v) => { state.tab = v; render(); }],
  ["data-recorder", (v) => { state.form.recorderRole = v; render(); }],
  ["data-weather", (v) => { state.form.weather = v; render(); }],
  ["data-sex", (v) => { state.form.partySex = v; render(); }],
  ["data-owner", (v) => { state.form.vehicleOwnerIsSelf = v === "self"; render(); }],
  ["data-plate", (v) => { state.form.vehicleIdColor = v; render(); }],
  ["data-route", (v) => { state.form.afdd = v; render(); }],
  ["data-add-lc", addRoadDamage],
  ["data-step-lc", (v) => {
    const [i, delta] = v.split(":").map(Number);
    setDamage(i, Math.max(0.5, Number(state.form.roadDamageList[i].quantity) + delta));
  }],
  ["data-lc-del", (v) => { state.form.roadDamageList.splice(Number(v), 1); render(); }],
  ["data-del-upload", (v) => {
    const [key, i] = v.split(":");
    if (key === "sketchPhoto") state.form.evidence.sketchPhoto = null;
    else state.form.evidence[key].splice(Number(i), 1);
    render();
  }],
  ["data-preview-idx", (v) => previewDoc(Number(v))],
  ["data-dismiss", (v) => dismissToast(Number(v))]
];

root.addEventListener("click", (event) => {
  const scrim = event.target.dataset?.scrim;
  if (scrim) return actions[scrim]?.();
  for (const [attr, handler] of clicks) {
    const el = event.target.closest(`[${attr}]`);
    if (el && !el.disabled) return handler(el.getAttribute(attr));
  }
});

root.addEventListener("input", (event) => {
  const el = event.target;
  if (el.id === "lcSearchBox") {
    state.searchQuery = el.value;
    return schedule();
  }
  if (el.dataset.payBind) {
    state.form.payment[el.dataset.payBind] = el.value;
    if (el.dataset.payBind === "payTime") {
      state.form.payment.payTimeCustom = Boolean(el.value.trim());
    }
  }
  if (el.dataset.loginBind === "username" && state.loginModal) {
    state.loginModal.username = el.value;
    return;
  }
  const key = el.dataset.bind;
  if (!key) return;
  state.form[key] = el.value;
  state.invalid.delete(key);
  if (key === "afsj" || key === "acceptTime" || key === "handleTime") {
    if (key === "handleTime" && !state.form.payment.payTimeCustom && parseDateTime(el.value, { requireTime: true })) {
      state.form.payment.payTime = defaultArchivePayTime(el.value);
    }
    if (!previewTimeline(state.form).error) {
      state.invalid.delete("afsj");
      state.invalid.delete("acceptTime");
      state.invalid.delete("handleTime");
    }
  }
  schedule();
});

root.addEventListener("change", async (event) => {
  const el = event.target;
  if (el.type === "file") {
    const files = [...el.files];
    el.value = "";
    if (!files.length) return;
    if (el.dataset.uploadKey) return addEvidence(el.dataset.uploadKey, files);
    if (el.dataset.action === "ocr-id-input") return scanIdCard(files[0]);
    if (el.dataset.action === "voucher-file") {
      state.form.payment.voucherPhoto = await readFileAsDataUrl(files[0]);
      return render();
    }
  }
  if (el.dataset.lcQty !== undefined) return setDamage(Number(el.dataset.lcQty), Math.max(0.1, Number(el.value) || 1));
  if (el.dataset.bind === "vehicleShipId") {
    state.form.vehicleShipId = el.value.trim().toUpperCase();
    return schedule();
  }
});

root.addEventListener("submit", (event) => {
  if (event.target.id !== "login-form") return;
  event.preventDefault();
  submitLoginForm();
});

root.addEventListener("compositionstart", () => { composing = true; });
root.addEventListener("compositionend", () => { composing = false; schedule(); });

const dropTarget = (event) => event.target.closest?.("[data-drop-key], [data-drop-idcard]");

window.addEventListener("dragover", (event) => {
  event.preventDefault();
  const zone = state.running ? null : dropTarget(event);
  for (const el of document.querySelectorAll(".is-over")) if (el !== zone) el.classList.remove("is-over");
  zone?.classList.add("is-over");
});
window.addEventListener("dragleave", (event) => {
  if (!event.relatedTarget) for (const el of document.querySelectorAll(".is-over")) el.classList.remove("is-over");
});
window.addEventListener("drop", (event) => {
  // Always swallow the drop: a stray file must never navigate the window away from a half-filled case.
  event.preventDefault();
  for (const el of document.querySelectorAll(".is-over")) el.classList.remove("is-over");
  const zone = state.running ? null : dropTarget(event);
  const files = event.dataTransfer?.files;
  if (!zone || !files?.length) return;
  if (zone.dataset.dropKey) return addEvidence(zone.dataset.dropKey, files);
  scanIdCard([...files].find((f) => f.type.startsWith("image/")));
});

window.addEventListener("keydown", (event) => {
  if (event.key !== "Escape") return;
  if (state.loginModal) closeLoginModal();
  else if (state.pdfModal) actions["close-pdf-modal"]();
  else if (state.archiveOpen) actions["close-archive"]();
  else if (state.signingModal) actions["close-signing-modal"]();
  else if (state.searchQuery) actions["clear-search"]();
});

window.addEventListener("keydown", (event) => {
  if (event.isComposing || state.running || state.result || state.loginModal || state.signingModal || state.archiveOpen || state.pdfModal) return;
  if (event.key === "PageDown") { event.preventDefault(); return goStep(state.step + 1); }
  if (event.key === "PageUp") { event.preventDefault(); return goStep(state.step - 1); }
  if (event.key !== "Enter" || event.target.tagName !== "INPUT" || event.target.type === "file") return;
  event.preventDefault();
  if (event.target.id === "lcSearchBox") return document.querySelector(".result")?.click();
  const inputs = [...document.querySelectorAll(".stage-body input:not([type=file])")];
  const next = inputs[inputs.indexOf(event.target) + 1];
  if (next) next.focus();
  else goStep(state.step + 1);
});

/* ------------------------------------------------------------------ boot */

/** The whole table jolts when a step brings the stamps down. */
function thud() {
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  document.querySelector(".sheets")?.animate(
    [{ transform: "translateY(0)" }, { transform: "translateY(7px)" }, { transform: "translateY(-3px)" }, { transform: "translateY(0)" }],
    { duration: 260, delay: 240, easing: "ease-out" }
  );
}

async function bootstrap() {
  render();
  api().onProgress((entry) => {
    if (entry.docState) state.docStates[entry.docIndex] = entry.docState;
    state.progressStep = entry.step ?? state.progressStep;
    state.progressTotal = entry.totalSteps ?? state.progressTotal;
    state.logs.push(entry);
    render();
    const log = document.querySelector("#telemetryConsole");
    if (log) log.scrollTop = log.scrollHeight;
    if (entry.docState === "done") thud();
  });
  try {
    state.boot = await callApi("getBootstrap");
  } catch (err) {
    root.innerHTML = `<div class="boot"><p>办案台启动失败：${String(err.message).replace(/[<>&]/g, "")}</p></div>`;
    return;
  }
  render();
  setTimeout(() => { state.intro = false; render(); }, 1400);
}

bootstrap();
