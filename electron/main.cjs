"use strict";

const { app, BrowserWindow, ipcMain, safeStorage, dialog } = require("electron");
const path = require("node:path");
const fs = require("node:fs");
const { createAppLifecycle } = require("./app-lifecycle.cjs");
const {
  REAL_BRIGADE,
  SIM_BRIGADE,
  ROUTE_PRESETS,
  roadDamageCatalog,
  getCommonRoadDamages
} = require("./data/brigade-roster.cjs");
const { createCredentialsVault } = require("./credentials.cjs");
const { createCaseApiClient, isAuthFailureError } = require("./case-api-client.cjs");
const { createH5SigningClient } = require("./h5-signing-client.cjs");
const { createSessionManager } = require("./session-manager.cjs");
const { createCompensationRunner } = require("./compensation-runner.cjs");
const { recognizeIdCardImage } = require("./ocr-anchor-engine.cjs");
const { createCaseJournal } = require("./case-journal.cjs");

let mainWindow = null;
let services = null;

function initServices() {
  if (services) return services;
  const userDataDir = app.getPath("userData");
  const rootDir = path.resolve(__dirname, "..");
  const vault = createCredentialsVault({ userDataDir, safeStorage });
  const apiClient = createCaseApiClient();
  const signingClient = createH5SigningClient({ vault, rootDir });
  const sessionManager = createSessionManager({ userDataDir, BrowserWindow, vault, apiClient });
  const runner = createCompensationRunner({ apiClient, signingClient, journal: createCaseJournal({ userDataDir }) });

  services = { vault, apiClient, signingClient, sessionManager, runner, rootDir };
  return services;
}

function sendProgress(entry) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send("desk:progress", entry);
  }
}

function handleIpc(channel, action) {
  ipcMain.removeHandler(channel);
  ipcMain.handle(channel, async (_event, payload) => {
    try {
      return { __desk: true, ok: true, value: await action(payload) };
    } catch (error) {
      return {
        __desk: true,
        ok: false,
        error: {
          code: String(error?.code || "ERROR"),
          message: String(error?.message || error || "操作失败"),
          username: String(error?.username || ""),
          caseRef: String(error?.caseRef || "")
        }
      };
    }
  });
}

async function confirmOrCancel({ message, detail, confirm }, cancelError) {
  const { response } = await dialog.showMessageBox(mainWindow, {
    type: "warning",
    buttons: ["取消", confirm],
    defaultId: 0,
    cancelId: 0,
    message,
    detail
  });
  if (response !== 1) throw cancelError || new Error("已取消，未做任何写入");
}

function rethrowAuthAsLoginRequired(error, sessionManager, username, caseRef = "") {
  if (isAuthFailureError(error) && username) {
    sessionManager.invalidateSession(username);
    const loginErr = new Error(`账号「${username}」会话已失效或在其他地方登录，请重新登录`);
    loginErr.code = "LOGIN_REQUIRED";
    loginErr.username = username;
    if (caseRef) loginErr.caseRef = caseRef;
    throw loginErr;
  }
  throw error;
}

function registerIpc() {
  handleIpc("desk:bootstrap", async () => {
    const { vault, sessionManager } = initServices();
    const credStatus = vault.listStatus();
    const names = new Set([
      REAL_BRIGADE.leader.name,
      ...REAL_BRIGADE.officers.map((o) => o.name),
      SIM_BRIGADE.leader.name,
      ...SIM_BRIGADE.officers.map((o) => o.name),
      ...(credStatus.savedUsers || []),
      ...credStatus.loginHistory.map((entry) => entry.username),
      ...Object.keys(sessionManager.readSessions())
    ]);
    const sessionStatuses = await sessionManager.getAllSessionStatuses([...names]);
    return {
      realBrigade: REAL_BRIGADE,
      simBrigade: SIM_BRIGADE,
      routePresets: ROUTE_PRESETS,
      commonRoadDamages: getCommonRoadDamages(),
      roadDamageCatalog,
      credentialsStatus: credStatus,
      loginHistory: credStatus.loginHistory,
      sessionStatuses
    };
  });

  handleIpc("desk:login", async (payload) => {
    const { sessionManager, vault } = initServices();
    const input = typeof payload === "string" ? { username: payload } : (payload || {});
    const session = await sessionManager.autoLogin({
      username: input.username,
      password: input.password,
      parentWindow: mainWindow
    });
    return {
      ok: true,
      reused: Boolean(session.reused),
      credentialSaved: Boolean(String(input.password || "")),
      savedUsers: vault.listStatus().savedUsers,
      username: session.userInfo?.username || String(input.username || "").trim(),
      organId: session.userInfo?.organId || "",
      organName: session.userInfo?.organName || ""
    };
  });

  handleIpc("desk:ocr-idcard", async ({ base64, mimeType }) => {
    const { rootDir } = initServices();
    const raw = String(base64 || "").includes("base64,") ? String(base64).split("base64,")[1] : String(base64 || "");
    const buf = Buffer.from(raw, "base64");
    return recognizeIdCardImage(buf, mimeType || "image/jpeg", { rootDir });
  });

  handleIpc("desk:save-signing-override", async (payload) => {
    const { vault } = initServices();
    return vault.saveSigningOverride(payload);
  });

  handleIpc("desk:prepare-case", async (input) => {
    const { sessionManager, runner } = initServices();
    const loginAccount = input.loginAccount || input.mainOfficer;
    const mainSession = await sessionManager.requireSession(loginAccount);

    let leaderSession = null;
    const isSim = input.mode === "simulation" || mainSession.userInfo?.organId === SIM_BRIGADE.organId;
    if (!isSim) {
      leaderSession = await sessionManager.requireSession(REAL_BRIGADE.leader.account);
    }

    const run = (extra) => runner.prepareCaseForParty({
      input: { ...input, ...extra },
      mainToken: mainSession.token,
      mainUserInfo: mainSession.userInfo,
      leaderToken: leaderSession?.token,
      leaderUserInfo: leaderSession?.userInfo,
      onProgress: sendProgress
    });
    try {
      return await run();
    } catch (error) {
      if (isAuthFailureError(error)) {
        rethrowAuthAsLoginRequired(error, sessionManager, loginAccount, error.caseRef);
      }
      if (error.code !== "FILING_UNKNOWN") throw error;
      await confirmOrCancel({
        message: "上次立案结果未知",
        detail: `${error.message}\n\n如果系统里已经有这个案件，请点“取消”，不要重新立案。`,
        confirm: "已核对系统中没有此案，重新立案"
      }, error);
      return run({ confirmRefile: true });
    }
  });

  handleIpc("desk:finalize-archive", async ({ caseId, input, paymentInput }) => {
    const { sessionManager, runner } = initServices();
    const loginAccount = input.loginAccount || input.mainOfficer;
    const mainSession = await sessionManager.requireSession(loginAccount);
    try {
      return await runner.finalizeCaseArchive({
        caseId,
        input,
        paymentInput,
        mainToken: mainSession.token,
        mainUserInfo: mainSession.userInfo,
        onProgress: sendProgress
      });
    } catch (error) {
      rethrowAuthAsLoginRequired(error, sessionManager, loginAccount, caseId);
    }
  });

  handleIpc("desk:fetch-pdf", async ({ username, storageId, createTime }) => {
    const { sessionManager, apiClient } = initServices();
    const sess = await sessionManager.requireSession(username);
    try {
      const pdfBuf = await apiClient.downloadPdfBuffer(sess.token, storageId, createTime || "");
      return { base64: pdfBuf.toString("base64") };
    } catch (error) {
      rethrowAuthAsLoginRequired(error, sessionManager, username);
    }
  });

  handleIpc("desk:export-pdfs", async ({ username, caseNumber, docs }) => {
    const { sessionManager, apiClient } = initServices();
    const sess = await sessionManager.requireSession(username);
    const picked = await dialog.showOpenDialog(mainWindow, {
      title: "选择已签章文书导出目录",
      properties: ["openDirectory", "createDirectory"]
    });
    if (picked.canceled || !picked.filePaths?.[0]) return { canceled: true };
    const safeCase = String(caseNumber || "赔补偿案卷").replace(/[\\/:*?"<>|]/g, "_");
    const targetDir = path.join(picked.filePaths[0], safeCase);
    fs.mkdirSync(targetDir, { recursive: true });
    const savedFiles = [];
    try {
      for (let i = 0; i < (docs || []).length; i += 1) {
        const d = docs[i];
        if (!d.storageId) continue;
        const buf = await apiClient.downloadPdfBuffer(sess.token, d.storageId, d.createTime || "");
        const fn = `${String(i + 1).padStart(2, "0")}-${String(d.title || d.docKey).replace(/[\\/:*?"<>|]/g, "_")}.pdf`;
        const full = path.join(targetDir, fn);
        fs.writeFileSync(full, buf);
        savedFiles.push(full);
      }
    } catch (error) {
      rethrowAuthAsLoginRequired(error, sessionManager, username);
    }
    return { ok: true, targetDir, count: savedFiles.length };
  });
}

async function createMainWindow(lifecycle) {
  mainWindow = new BrowserWindow({
    width: 1540,
    height: 960,
    minWidth: 1200,
    minHeight: 780,
    title: "韵家口大队 · 公路赔（补）偿精智办案台",
    backgroundColor: "#fbfcfb",
    autoHideMenuBar: true,
    show: false,
    // The page draws its own title bar; Windows keeps the native caption buttons on top of it.
    titleBarStyle: "hidden",
    titleBarOverlay: { color: "#fbfcfb", symbolColor: "#2c3935", height: 63 },
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      // Required by Chromium's built-in viewer for the signed-PDF preview.
      plugins: true
    }
  });
  mainWindow.once("ready-to-show", () => mainWindow.show());

  if (lifecycle?.handleMainWindowClose) {
    mainWindow.on("close", lifecycle.handleMainWindowClose);
  }

  const devUrl = process.env.VITE_DEV_SERVER_URL;
  if (devUrl) {
    await mainWindow.loadURL(devUrl);
  } else {
    await mainWindow.loadFile(path.join(__dirname, "..", "dist", "index.html"));
  }

  if (process.argv.includes("--smoke-verify")) {
    await new Promise((r) => setTimeout(r, 1200));
    const check = await mainWindow.webContents.executeJavaScript(`({
      title: document.querySelector('.brand-title')?.innerText?.trim() || '',
      officerSelects: document.querySelectorAll('.officer-select').length,
      steps: document.querySelectorAll('.steps button').length,
      hasDeskBridge: Boolean(window.compensationDesk)
    })`);
    console.log("ELECTRON_SMOKE_OK=" + JSON.stringify(check));
    await lifecycle.shutdown(0);
  }
}

const lifecycle = createAppLifecycle({
  app,
  BrowserWindow,
  disposeOfficialSession: () => {},
  closeLocalServer: () => {},
  logger: console
});

if (app.requestSingleInstanceLock()) {
  app.on("before-quit", lifecycle.handleBeforeQuit);
  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") app.quit();
  });
  app.on("second-instance", () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady().then(async () => {
    registerIpc();
    await createMainWindow(lifecycle);
  });
} else {
  app.quit();
}
