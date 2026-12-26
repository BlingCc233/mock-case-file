"use strict";

const { join } = require("node:path");
const { readFileSync, writeFileSync, existsSync, mkdirSync } = require("node:fs");

const AUTO_LOGIN_TIMEOUT_MS = 120000;
const MANUAL_LOGIN_TIMEOUT_MS = 180000;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function loginError(code, message, extra = {}) {
  const error = new Error(message);
  error.code = code;
  Object.assign(error, extra);
  return error;
}

/** Never persist password-like fields that may be echoed back inside userInfo. */
function sanitizeUserInfo(value) {
  if (!value || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map(sanitizeUserInfo);
  const out = {};
  for (const [key, item] of Object.entries(value)) {
    if (/^(password|passwd|pwd)$/i.test(key)) continue;
    out[key] = item && typeof item === "object" ? sanitizeUserInfo(item) : item;
  }
  return out;
}

function createSessionManager({ userDataDir, BrowserWindow, vault, apiClient }) {
  const dir = userDataDir || join(process.cwd(), ".profiles");
  const sessionFile = join(dir, "active-sessions-v2.json");

  function readSessions() {
    try {
      return existsSync(sessionFile) ? JSON.parse(readFileSync(sessionFile, "utf8")) : {};
    } catch {
      return {};
    }
  }

  function writeSessions(map) {
    mkdirSync(dir, { recursive: true });
    writeFileSync(sessionFile, JSON.stringify(map, null, 2), "utf8");
  }

  function saveSession(username, { token, expired, userInfo }) {
    const key = String(username || userInfo?.username || "").trim();
    if (!key || !token) throw new Error("无效的会话数据");
    const all = readSessions();
    all[key] = {
      token,
      expired: String(expired || Date.now() + 10 * 3600 * 1000),
      userInfo: sanitizeUserInfo(userInfo) || { username: key },
      savedAt: Date.now()
    };
    writeSessions(all);
    return all[key];
  }

  const isExpired = (expired) => Boolean(Number(expired)) && Number(expired) < Date.now() + 60_000;

  const belongsTo = (username, userInfo) => Boolean(userInfo?.organId)
    && [userInfo.username, userInfo.nickName].includes(username);

  async function isUsableToken(username, token, expired, userInfo) {
    if (!token || isExpired(expired) || !belongsTo(username, userInfo)) return false;
    return apiClient.checkTokenValid(token, userInfo);
  }

  async function getValidSession(username) {
    const key = String(username || "").trim();
    if (!key) return null;
    const all = readSessions();
    const rec = all[key];
    if (!rec || !rec.token) return null;
    if (!(await isUsableToken(key, rec.token, rec.expired, rec.userInfo))) {
      delete all[key];
      writeSessions(all);
      return null;
    }
    return rec;
  }

  async function getAllSessionStatuses(usernames = []) {
    const all = readSessions();
    const statuses = {};
    for (const name of usernames) {
      const rec = all[name];
      statuses[name] = {
        hasCachedToken: Boolean(rec?.token) && !isExpired(rec.expired),
        organName: rec?.userInfo?.organName || "",
        organId: rec?.userInfo?.organId || "",
        savedAt: rec?.savedAt || 0
      };
    }
    return statuses;
  }

  /** Return a cached valid session, or throw LOGIN_REQUIRED so the renderer can ask for credentials. */
  async function requireSession(username) {
    const key = String(username || "").trim();
    if (!key) throw loginError("INVALID_CREDENTIAL", "缺少登录账号");
    const cached = await getValidSession(key);
    if (cached) return cached;
    throw loginError(
      "LOGIN_REQUIRED",
      `账号「${key}」尚未登录或会话已过期，请点击顶部会话按钮输入帐密重新登录`,
      { username: key }
    );
  }

  /* ------------------------------------------------------------------ browser automation helpers */

  function isWindowUsable(win) {
    return Boolean(win && !win.isDestroyed());
  }

  function attachWindowGuards(win) {
    const webContents = win.webContents;
    const origin = new URL(apiClient.webOrigin).origin;
    try {
      webContents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
      webContents.session.setPermissionCheckHandler(() => false);
    } catch {}
    webContents.setWindowOpenHandler(({ url }) => {
      if (String(url).startsWith(origin)) {
        webContents.loadURL(url).catch(() => {});
      }
      return { action: "deny" };
    });
    webContents.on("will-navigate", (event, url) => {
      if (!String(url).startsWith(origin) && !String(url).startsWith("about:")) event.preventDefault();
    });
  }

  async function waitForPageReady(win) {
    if (!isWindowUsable(win)) return;
    try {
      await win.webContents.executeJavaScript(`new Promise((resolve) => {
        const ready = () => document.readyState === "complete" && (
          document.querySelector('#app') || document.querySelector('input[type="password"]')
        );
        if (ready()) return resolve();
        const observer = new MutationObserver(() => {
          if (!ready()) return;
          observer.disconnect();
          resolve();
        });
        observer.observe(document.documentElement, { childList: true, subtree: true });
        window.addEventListener('load', () => {
          if (ready()) { observer.disconnect(); resolve(); }
        }, { once: true });
        setTimeout(() => { observer.disconnect(); resolve(); }, 1500);
      })`);
    } catch {}
    await sleep(100);
  }

  async function waitForLoginForm(win, timeoutMs = 15000) {
    if (!isWindowUsable(win)) return false;
    try {
      return await win.webContents.executeJavaScript(`new Promise((resolve) => {
        const ready = () => Boolean(
          document.querySelector('input[type="password"]')
          && Array.from(document.querySelectorAll('button, .el-button, [role="button"]'))
            .some((element) => /登录|登\\s*录|login/i.test(element.textContent || ''))
        );
        if (ready()) return resolve(true);
        const observer = new MutationObserver(() => {
          if (!ready()) return;
          observer.disconnect();
          clearTimeout(timer);
          resolve(true);
        });
        const timer = setTimeout(() => { observer.disconnect(); resolve(false); }, ${Math.max(0, Number(timeoutMs) || 0)});
        observer.observe(document.documentElement, { childList: true, subtree: true });
      })`);
    } catch {
      return false;
    }
  }

  async function fillLoginForm(win, username, password) {
    if (!isWindowUsable(win)) return false;
    try {
      const result = await win.webContents.executeJavaScript(`(() => {
        const u = ${JSON.stringify(String(username))};
        const p = ${JSON.stringify(String(password))};
        const setNativeValue = (el, value) => {
          const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
          setter.call(el, value);
          el.dispatchEvent(new Event('input', { bubbles: true }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
        };
        const usernameSelectors = [
          'input[placeholder*="用户名"]', 'input[placeholder*="账号"]',
          'input[placeholder*="手机"]', 'input[name="username"]',
          'input[name="account"]', 'input[type="text"]:not([readonly])',
          '.el-input input[type="text"]', '#username', '#account',
          'input:not([type="password"]):not([type="hidden"]):not([readonly])'
        ];
        const passwordSelectors = [
          'input[placeholder*="密码"]', 'input[name="password"]',
          'input[type="password"]', '.el-input input[type="password"]', '#password'
        ];
        let usernameEl = null;
        for (const sel of usernameSelectors) {
          usernameEl = document.querySelector(sel);
          if (usernameEl) break;
        }
        let passwordEl = null;
        for (const sel of passwordSelectors) {
          passwordEl = document.querySelector(sel);
          if (passwordEl) break;
        }
        if (!usernameEl || !passwordEl) {
          return { ok: false, usernameFound: Boolean(usernameEl), passwordFound: Boolean(passwordEl) };
        }
        setNativeValue(usernameEl, u);
        setNativeValue(passwordEl, p);
        return { ok: true, usernameFound: true, passwordFound: true };
      })()`);
      return Boolean(result && result.ok);
    } catch {
      return false;
    }
  }

  async function clickLoginButton(win) {
    if (!isWindowUsable(win)) return false;
    try {
      return await win.webContents.executeJavaScript(`(() => {
        const buttons = document.querySelectorAll('button, .el-button, span.el-button, [role="button"]');
        for (const btn of buttons) {
          if (/登录|登\\s*录|login/i.test(btn.textContent || '')) {
            btn.click();
            return true;
          }
        }
        const form = document.querySelector('form');
        if (form) { form.dispatchEvent(new Event('submit', { bubbles: true })); return true; }
        const pwdEl = document.querySelector('input[type="password"]');
        if (pwdEl) {
          pwdEl.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 13, bubbles: true }));
          return true;
        }
        return false;
      })()`);
    } catch {
      return false;
    }
  }

  async function installCaptchaObserver(win) {
    if (!isWindowUsable(win)) return false;
    try {
      return await win.webContents.executeJavaScript(`(function() {
        try {
          if (window.__qhCaptchaObserverInstalled) return true;
          window.__qhCaptchaObserverInstalled = true;
          var origOpen = XMLHttpRequest.prototype.open;
          var origSend = XMLHttpRequest.prototype.send;
          XMLHttpRequest.prototype.open = function(method, url) {
            this.__qhCaptchaUrl = url;
            return origOpen.apply(this, arguments);
          };
          XMLHttpRequest.prototype.send = function(body) {
            var request = this;
            if (request.__qhCaptchaUrl) {
              request.addEventListener('load', function() {
                if (!new RegExp('captcha/check', 'i').test(request.__qhCaptchaUrl) || request.status !== 200) return;
                try {
                  var response = JSON.parse(request.responseText);
                  if (response.success && response.repData && response.repData.result === true) {
                    localStorage.setItem('_captcha_solved', '1');
                  }
                } catch(e) {}
              });
            }
            return origSend.apply(this, arguments);
          };
          return true;
        } catch(e) { return false; }
      })()`);
    } catch {
      return false;
    }
  }

  async function clearCaptchaSolved(win) {
    if (!isWindowUsable(win)) return;
    try {
      await win.webContents.executeJavaScript(`try { localStorage.removeItem('_captcha_solved'); } catch(e) {}`);
    } catch {}
  }

  async function detectSlider(win) {
    if (!isWindowUsable(win)) return null;
    try {
      return await win.webContents.executeJavaScript(`(() => {
        const containerSelectors = [
          '.dx_captcha_slider', '.slider-container', '.captcha-slider',
          '.verify-slider', '.slide-verify', '.slider-verify',
          '.nc_wrapper', '.nc-container', '.geetest_slider',
          '.verify-box', '.captcha-box', '.drag-slider',
          '[class*="slider"]', '[class*="slide"]', '[class*="captcha"]',
          '[class*="verify"]', '[class*="drag"]'
        ];
        const handleSelectors = [
          '.dx_captcha_slider-btn', '.slider-btn', '.slider-thumb',
          '.slider-handle', '.slider-button', '.drag-btn',
          '.verify-btn', '.nc_iconfont', '.btn_slide',
          '[class*="slider-btn"]', '[class*="handle"]', '[class*="thumb"]',
          '[class*="block"]', '.slider > button', '.slider > div[class*="btn"]'
        ];
        let container = null;
        let containerSel = "";
        for (const sel of containerSelectors) {
          container = document.querySelector(sel);
          if (container && container.offsetParent !== null) { containerSel = sel; break; }
        }
        if (!container) return null;
        let handle = null;
        for (const sel of handleSelectors) {
          handle = container.querySelector(sel);
          if (handle && handle.offsetParent !== null) break;
        }
        if (!handle) handle = container;
        const cRect = container.getBoundingClientRect();
        const hRect = handle.getBoundingClientRect();
        return {
          found: true,
          containerSelector: containerSel,
          containerRect: { x: cRect.x, y: cRect.y, width: cRect.width, height: cRect.height },
          handleRect: { x: hRect.x, y: hRect.y, width: hRect.width, height: hRect.height },
          trackWidth: cRect.width - hRect.width - 4
        };
      })()`);
    } catch {
      return null;
    }
  }

  // NCC template matching for the slider puzzle piece against the background gap.
  async function findGapPosition(win, sliderInfo) {
    if (!sliderInfo || !isWindowUsable(win)) return null;
    try {
      const imageData = await win.webContents.executeJavaScript(`(() => {
        try {
          var imgs = document.querySelectorAll('img.verify-image, img[class*="verify-img"]');
          if (!imgs || imgs.length < 2) return null;
          var pieceUri = imgs[0].src, bgUri = imgs[1].src;
          var pW = imgs[0].naturalWidth, pH = imgs[0].naturalHeight;
          var bW = imgs[1].naturalWidth, bH = imgs[1].naturalHeight;
          var panel = document.querySelector('.verify-img-out, .verify-image-panel, [class*="img-out"]');
          if (!panel) panel = document.querySelector('.verify-bar-area, [class*="bar-area"]');
          var panelW = panel ? panel.getBoundingClientRect().width : 0;
          return { pieceUri, pW, pH, bgUri, bW, bH, panelW };
        } catch(e) { return null; }
      })()`);
      if (!imageData || !imageData.pieceUri) return null;

      const { pieceUri, pW, pH, bgUri, bW, bH } = imageData;
      const panelW = imageData.panelW || sliderInfo.containerRect.width;
      const { nativeImage } = require("electron");
      const pieceImg = nativeImage.createFromDataURL(pieceUri);
      const bgImg = nativeImage.createFromDataURL(bgUri);
      let pieceBitmap;
      let bgBitmap;
      try { pieceBitmap = pieceImg.toBitmap(); } catch { pieceBitmap = pieceImg.getBitmap(); }
      try { bgBitmap = bgImg.toBitmap(); } catch { bgBitmap = bgImg.getBitmap(); }
      if (!pieceBitmap?.length || !bgBitmap?.length) return null;

      const pieceMask = new Uint8Array(pW * pH);
      let maskCount = 0;
      const pGray = new Float64Array(pW * pH);
      const bGray = new Float64Array(bW * bH);
      for (let i = 0; i < pW * pH; i += 1) {
        const idx = i * 4;
        pGray[i] = pieceBitmap[idx] * 0.299 + pieceBitmap[idx + 1] * 0.587 + pieceBitmap[idx + 2] * 0.114;
        if (pieceBitmap[idx + 3] > 64) { pieceMask[i] = 1; maskCount += 1; }
      }
      for (let i = 0; i < bW * bH; i += 1) {
        const idx = i * 4;
        bGray[i] = bgBitmap[idx] * 0.299 + bgBitmap[idx + 1] * 0.587 + bgBitmap[idx + 2] * 0.114;
      }
      const useMask = maskCount > pW * pH * 0.1;

      let tMean = 0;
      let count = 0;
      for (let i = 0; i < pW * pH; i += 1) {
        if (useMask && !pieceMask[i]) continue;
        tMean += pGray[i];
        count += 1;
      }
      if (!count) return null;
      tMean /= count;
      const tNorm = new Float64Array(pW * pH);
      let tVar = 0;
      for (let i = 0; i < pW * pH; i += 1) {
        if (useMask && !pieceMask[i]) continue;
        const v = pGray[i] - tMean;
        tNorm[i] = v;
        tVar += v * v;
      }
      if (tVar < 0.5) return null;

      const searchEnd = bW - pW;
      let bestNcc = -Infinity;
      let bestGx = -1;
      for (let gx = 0; gx <= searchEnd; gx += 1) {
        let sMean = 0;
        let sc = 0;
        for (let ty = 0; ty < pH; ty += 1) {
          for (let tx = 0; tx < pW; tx += 1) {
            const idx = ty * pW + tx;
            if (useMask && !pieceMask[idx]) continue;
            sMean += bGray[ty * bW + (gx + tx)];
            sc += 1;
          }
        }
        if (!sc) continue;
        sMean /= sc;
        let num = 0;
        let sVar = 0;
        for (let ty = 0; ty < pH; ty += 1) {
          for (let tx = 0; tx < pW; tx += 1) {
            const idx = ty * pW + tx;
            if (useMask && !pieceMask[idx]) continue;
            const t = tNorm[idx];
            const s = bGray[ty * bW + (gx + tx)] - sMean;
            num += t * s;
            sVar += s * s;
          }
        }
        const ncc = sVar > 0.001 ? num / Math.sqrt(tVar * sVar) : 0;
        if (ncc > bestNcc) { bestNcc = ncc; bestGx = gx; }
      }
      if (bestGx < 0) return null;

      const cssScale = panelW > 0 ? panelW / bW : sliderInfo.containerRect.width / bW;
      const gapLeftCss = Math.round(bestGx * cssScale);
      const handleLeft = sliderInfo.handleRect.x - sliderInfo.containerRect.x;
      const correctedOffset = gapLeftCss + handleLeft;
      return { offset: correctedOffset, method: `ncc-${Math.round(bestNcc * 1000) / 1000}`, confidence: Math.round(bestNcc * 100) };
    } catch {
      return null;
    }
  }

  async function resolveSliderOffset(win, sliderInfo, previousGap, attempt) {
    const freshGap = attempt === 0 && previousGap ? previousGap : await findGapPosition(win, sliderInfo);
    const gapInfo = freshGap || previousGap;
    if (gapInfo && Number.isFinite(gapInfo.offset)) {
      const tweaks = [0, 3, -3, 5, -5];
      return {
        gapInfo,
        offset: gapInfo.offset + (freshGap ? 0 : (tweaks[attempt] || 0)),
        fresh: Boolean(freshGap)
      };
    }
    return {
      gapInfo: null,
      offset: Math.round(sliderInfo.trackWidth * (0.7 + attempt * 0.04)),
      fresh: false
    };
  }

  async function waitForSliderSolution(win, sliderInfo, timeoutMs = 1200) {
    const deadline = Date.now() + timeoutMs;
    do {
      const gap = await findGapPosition(win, sliderInfo);
      if (gap && Number.isFinite(gap.offset) && Number(gap.confidence) >= 60) return gap;
      await sleep(50);
    } while (Date.now() < deadline);
    return null;
  }

  async function simulateSliderDragV2(win, sliderInfo, targetOffset) {
    if (!sliderInfo || !isWindowUsable(win)) return false;
    const wc = win.webContents;
    const handleCX = Math.round(sliderInfo.handleRect.x + sliderInfo.handleRect.width / 2);
    const startY = Math.round(sliderInfo.handleRect.y + sliderInfo.handleRect.height / 2);
    const handleOff = sliderInfo.handleRect.x - sliderInfo.containerRect.x;
    let dragDist = targetOffset > 0 ? targetOffset - handleOff : sliderInfo.trackWidth;
    if (dragDist < 5) dragDist = targetOffset;
    if (dragDist > sliderInfo.trackWidth + 10) dragDist = sliderInfo.trackWidth;
    const endX = Math.round(handleCX + dragDist);

    if (typeof wc.sendInputEvent === "function") {
      wc.sendInputEvent({ type: "mouseDown", x: handleCX, y: startY, button: "left", clickCount: 1 });
      await sleep(35 + Math.random() * 20);
      const steps = 16;
      for (let index = 1; index <= steps; index += 1) {
        const time = index / steps;
        const eased = time < 0.5 ? 2 * time * time : 1 - Math.pow(-2 * time + 2, 2) / 2;
        wc.sendInputEvent({
          type: "mouseMove",
          x: Math.round(handleCX + dragDist * eased),
          y: Math.round(startY + Math.sin(index * 0.55) * 2),
          button: "left"
        });
        await sleep(time > 0.85 ? 8 + Math.random() * 5 : 4 + Math.random() * 3);
      }
      wc.sendInputEvent({ type: "mouseUp", x: endX, y: startY, button: "left", clickCount: 1 });
      return true;
    }

    try {
      wc.debugger.attach("1.3");
    } catch (error) {
      if (error?.message?.includes("already attached")) {
        try { wc.debugger.detach(); } catch {}
        try { wc.debugger.attach("1.3"); } catch { return false; }
      } else {
        return false;
      }
    }
    try {
      await wc.debugger.sendCommand("Input.dispatchMouseEvent", { type: "mousePressed", x: handleCX, y: startY, button: "left", clickCount: 1 });
      await sleep(40 + Math.random() * 60);
      const steps = 22 + Math.floor(Math.random() * 8);
      for (let i = 1; i <= steps; i += 1) {
        const t = i / steps;
        const eased = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
        const cx = Math.round(handleCX + dragDist * eased);
        const cy = Math.round(startY + Math.sin(i * 0.5) * 2);
        await wc.debugger.sendCommand("Input.dispatchMouseEvent", {
          type: "mouseMoved", x: cx, y: cy, button: "left",
          movementX: Math.round(dragDist / steps), movementY: 0
        });
        await sleep(t > 0.9 ? 8 + Math.random() * 15 : 3 + Math.random() * 5);
      }
      await wc.debugger.sendCommand("Input.dispatchMouseEvent", { type: "mouseReleased", x: endX, y: startY, button: "left", clickCount: 1 });
      return true;
    } catch {
      return false;
    } finally {
      try { wc.debugger.detach(); } catch {}
    }
  }

  /* ------------------------------------------------------------------ session capture */

  async function readRawSnapshot(win) {
    if (!isWindowUsable(win)) return null;
    try {
      return await win.webContents.executeJavaScript(`(() => {
        let token = "";
        let expired = "";
        let rawUser = "";
        let href = "";
        try {
          token = localStorage.getItem('TokenKey') || sessionStorage.getItem('TokenKey') || "";
          expired = localStorage.getItem('TokenKey_expired') || "";
          rawUser = localStorage.getItem('userInfo') || "";
          href = location.href || "";
        } catch(e) {}
        let userInfo = null;
        try { userInfo = rawUser ? JSON.parse(rawUser) : null; } catch(e) {}
        return {
          token,
          expired,
          userInfo: userInfo && typeof userInfo === 'object' ? userInfo : null,
          href,
          onLoginPage: /login/i.test(href)
        };
      })()`);
    } catch {
      return null;
    }
  }

  async function readRestoredSession(win, username) {
    const snap = await readRawSnapshot(win);
    if (!(await isUsableToken(username, snap?.token, snap?.expired, snap?.userInfo))) return null;
    return {
      token: snap.token,
      expired: snap.expired || String(Date.now() + 10 * 3600 * 1000),
      userInfo: snap.userInfo
    };
  }

  async function readValidSnapshot(win) {
    const snap = await readRawSnapshot(win);
    if (!snap?.token || !snap.userInfo?.organId || isExpired(snap.expired)) return null;
    return {
      token: snap.token,
      expired: snap.expired || String(Date.now() + 10 * 3600 * 1000),
      userInfo: snap.userInfo
    };
  }

  async function readLoginProgress(win) {
    if (!isWindowUsable(win)) return null;
    try {
      return await win.webContents.executeJavaScript(`(() => {
        let token = false;
        let captchaSolved = false;
        let slider = false;
        try {
          const stores = [window.localStorage, window.sessionStorage];
          token = stores.some((store) => {
            for (let index = 0; index < store.length; index += 1) {
              const key = store.key(index);
              if (/^TokenKey$/i.test(String(key)) && Boolean(store.getItem(key))) return true;
            }
            return false;
          });
          captchaSolved = localStorage.getItem('_captcha_solved') === '1';
          slider = Boolean(document.querySelector('.verify-slider, .dx_captcha_slider, .captcha-slider, .slide-verify'));
        } catch(e) {}
        return { token, captchaSolved, slider };
      })()`);
    } catch {
      return null;
    }
  }

  async function advanceLoginAfterCaptcha(win, progress, state) {
    if (!progress || !state) return null;
    if (progress.captchaSolved && state.captchaSolvedAt === null) {
      state.captchaSolvedAt = Date.now();
    }
    if (
      state.captchaSolvedAt !== null
      && !state.submittedAfterCaptcha
      && Date.now() - state.captchaSolvedAt >= 120
    ) {
      state.submittedAfterCaptcha = await clickLoginButton(win);
    }
    if (!progress.token) return null;
    const now = Date.now();
    if (now - (state.lastVerifyAt || 0) < 300) return null;
    state.lastVerifyAt = now;
    return await readValidSnapshot(win);
  }

  async function disposeLoginWindow(win) {
    if (!isWindowUsable(win)) return;
    try { await win.loadURL("about:blank"); } catch {}
    if (isWindowUsable(win)) {
      try { win.close(); } catch {}
    }
  }

  /**
   * User supplies case-system username/password in the app; the login window is filled and
   * submitted automatically (including the slider CAPTCHA). If automation cannot finish,
   * the window is shown so the user can complete it manually. Only the resulting Token session
   * and an entry in the login history (username/time/organ, never the password) are stored.
   */
  async function autoLogin({ username: rawUsername, password: rawPassword, parentWindow = null } = {}) {
    const username = String(rawUsername || "").trim();
    const suppliedPassword = String(rawPassword || "");
    if (!username) throw loginError("INVALID_CREDENTIAL", "请输入执法系统登录账号");

    const savedCredential = vault.findCaseCredential?.(username) || null;
    let password = suppliedPassword;
    if (!password) {
      const cached = await getValidSession(username);
      if (cached) {
        vault.recordLoginHistory?.(username, {
          organName: cached.userInfo?.organName,
          organId: cached.userInfo?.organId
        });
        return { reused: true, ...cached };
      }
      if (!savedCredential?.password) {
        throw loginError("INVALID_CREDENTIAL", "该账号尚未保存密码，请输入执法系统登录密码");
      }
      password = savedCredential.password;
    } else if (savedCredential?.password && savedCredential.password === suppliedPassword) {
      const cached = await getValidSession(username);
      if (cached) {
        vault.recordLoginHistory?.(username, {
          organName: cached.userInfo?.organName,
          organId: cached.userInfo?.organId
        });
        return { reused: true, ...cached };
      }
    }
    if (!BrowserWindow) throw loginError("LOGIN_UNAVAILABLE", "当前环境无法打开登录窗口");

    const win = new BrowserWindow({
      width: 1220,
      height: 820,
      minWidth: 980,
      minHeight: 680,
      parent: parentWindow || undefined,
      show: false,
      title: `正在自动登录：${username}`,
      autoHideMenuBar: true,
      backgroundColor: "#f4f6f8",
      webPreferences: {
        partition: `persist:qh-login-${Buffer.from(String(username)).toString("hex")}`,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        webSecurity: true
      }
    });
    attachWindowGuards(win);

    let closedEarly = false;
    win.on("closed", () => { closedEarly = true; });

    let finalSnap = null;
    try {
      await win.loadURL(`${apiClient.webOrigin}/#/login`);
      await waitForPageReady(win);

      // Reuse a still-valid session already present in this account's persistent login partition.
      const restored = suppliedPassword && suppliedPassword !== savedCredential?.password
        ? null
        : await readRestoredSession(win, username);
      if (restored) {
        finalSnap = restored;
        // leave finalSnap in place; skip login rounds below
      } else {
        try {
          await win.webContents.executeJavaScript(`try {
            localStorage.removeItem('TokenKey');
            localStorage.removeItem('TokenKey_expired');
            localStorage.removeItem('userInfo');
            localStorage.removeItem('_captcha_solved');
          } catch (e) {}`);
        } catch {}
      }

      const deadline = Date.now() + AUTO_LOGIN_TIMEOUT_MS;
      for (let round = 0; round < 3 && Date.now() < deadline && !closedEarly && !finalSnap; round += 1) {
        await clearCaptchaSolved(win);
        await waitForLoginForm(win, 2500);
        let filled = await fillLoginForm(win, username, password);
        if (!filled) {
          await waitForLoginForm(win, 1500);
          filled = await fillLoginForm(win, username, password);
        }
        if (!filled) {
          try { await win.loadURL(`${apiClient.webOrigin}/#/login`); await waitForPageReady(win); } catch {}
          continue;
        }

        await installCaptchaObserver(win);
        const clicked = await clickLoginButton(win);
        if (!clicked) continue;

        let slider = null;
        const sliderDeadline = Date.now() + 1800;
        while (Date.now() < sliderDeadline && !(slider && slider.found)) {
          slider = await detectSlider(win);
          if (!(slider && slider.found)) await sleep(100);
        }

        let gapInfo = null;
        if (slider && slider.found) {
          gapInfo = await waitForSliderSolution(win, slider);
          if (!gapInfo) continue;
        } else {
          await sleep(150);
          const direct = await readValidSnapshot(win);
          if (direct) { finalSnap = direct; break; }
          continue;
        }

        let success = false;
        const state = { captchaSolvedAt: null, submittedAfterCaptcha: false, lastVerifyAt: 0 };
        for (let sub = 0; sub < 5 && !success && Date.now() < deadline && !closedEarly; sub += 1) {
          const curSlider = (await detectSlider(win)) || slider;
          if (curSlider && curSlider.found) {
            const resolved = await resolveSliderOffset(win, curSlider, gapInfo, sub);
            gapInfo = resolved.gapInfo;
            await simulateSliderDragV2(win, curSlider, resolved.offset);
          }
          const subStartedAt = Date.now();
          const subDeadline = subStartedAt + 10000;
          while (Date.now() < subDeadline && !success && Date.now() < deadline && !closedEarly) {
            const progress = await readLoginProgress(win);
            const verified = await advanceLoginAfterCaptcha(win, progress, state);
            if (verified) { success = true; finalSnap = verified; break; }
            if (progress?.slider && !progress.captchaSolved && !progress.token && Date.now() - subStartedAt >= 2200) break;
            await sleep(75);
          }
        }
        if (success && finalSnap) break;
        try { await win.loadURL(`${apiClient.webOrigin}/#/login`); await waitForPageReady(win); } catch {}
      }

      if (!finalSnap && !closedEarly) {
        // Automation exhausted: show the window and let the user finish the slider manually.
        if (isWindowUsable(win)) {
          win.setTitle(`请完成登录：${username}`);
          win.show();
          win.focus();
        }
        const manualDeadline = Date.now() + MANUAL_LOGIN_TIMEOUT_MS;
        while (Date.now() < manualDeadline && !closedEarly) {
          const snap = await readValidSnapshot(win);
          if (snap) { finalSnap = snap; break; }
          await sleep(300);
        }
      }
    } catch (error) {
      await disposeLoginWindow(win);
      if (error?.code) throw error;
      throw loginError("LOGIN_FAILED", `自动登录失败：${error?.message || error}`);
    }

    if (!finalSnap) {
      await disposeLoginWindow(win);
      if (closedEarly) throw loginError("LOGIN_CANCELLED", "登录窗口已关闭，未完成登录");
      throw loginError("LOGIN_TIMEOUT", "自动登录超时，请核对帐密是否正确后重试");
    }

    if (!belongsTo(username, finalSnap.userInfo)) {
      await disposeLoginWindow(win);
      throw loginError("ACCOUNT_MISMATCH", `登录结果与账号「${username}」不一致，请使用该账号登录`);
    }
    const saved = saveSession(username, finalSnap);
    if (suppliedPassword) {
      vault.rememberCaseCredential?.(username, suppliedPassword);
    } else if (!savedCredential) {
      vault.rememberCaseCredential?.(username, password);
    }
    vault.recordLoginHistory?.(username, {
      organName: finalSnap.userInfo?.organName,
      organId: finalSnap.userInfo?.organId
    });
    await disposeLoginWindow(win);
    return { reused: false, ...saved };
  }

  function invalidateSession(username) {
    const key = String(username || "").trim();
    if (!key) return;
    const all = readSessions();
    if (all[key]) {
      delete all[key];
      writeSessions(all);
    }
  }

  return {
    readSessions,
    saveSession,
    invalidateSession,
    getValidSession,
    requireSession,
    getAllSessionStatuses,
    autoLogin
  };
}

module.exports = { createSessionManager };
