"use strict";

const { URLSearchParams } = require("node:url");
const { fetch } = require("./http.cjs");
const {
  PDF_PT_WIDTH,
  PDF_PT_HEIGHT,
  decodeImageBuffer,
  recognizeDocumentPage,
  resolveDocumentPlacements
} = require("./ocr-anchor-engine.cjs");

const DEFAULT_SIGNING_ORIGIN = "http://111.12.130.39:18083";

function decodeSealName(rawName) {
  const value = String(rawName || "").trim();
  if (!value) return "";
  try {
    const decoded = Buffer.from(value, "base64").toString("utf8");
    if (/[\u4e00-\u9fa5]/.test(decoded)) return decoded.trim();
  } catch {}
  return value;
}

function parseUploadPageHtml(html, signingOrigin = DEFAULT_SIGNING_ORIGIN) {
  const viewId = html.match(/var\s+viewId\s*=\s*"([^"]+)"/)?.[1] || "";
  const appId = html.match(/var\s+appId\s*=\s*"([^"]+)"/)?.[1] || "";
  const imageMultiple = Number(html.match(/var\s+imageMultiple\s*=\s*(\d+(?:\.\d+)?)/)?.[1] || 2);
  const imgSize = Number(html.match(/var\s+imgSize\s*=\s*(\d+)/)?.[1] || 1);
  const imgListLiteral = html.match(/var\s+imgList\s*=\s*(\[[^\]]*\])/)?.[1] || "[]";
  let rawList = [];
  try {
    rawList = JSON.parse(imgListLiteral);
  } catch {}
  const imgUrls = rawList.map((u) => {
    const idx = String(u).indexOf("/H5PDF");
    return idx >= 0 ? `${signingOrigin}${String(u).slice(idx)}` : String(u);
  });
  if (!viewId) {
    throw new Error("签章会话初始化失败：未从 H5PDF 响应中提取到 viewId");
  }
  return { viewId, appId, imageMultiple, imgSize, imgUrls };
}

function createH5SigningClient({
  signingOrigin = DEFAULT_SIGNING_ORIGIN,
  vault,
  rootDir,
  recognize = recognizeDocumentPage
} = {}) {
  const sealDimCache = new Map();

  function getSealDimensions(matched) {
    const cacheKey = matched.sealCode || `${matched.sealName}:${matched.sealImage.length}`;
    let dims = sealDimCache.get(cacheKey);
    if (!dims) {
      const decodedImg = decodeImageBuffer(Buffer.from(matched.sealImage, "base64"), "image/jpeg");
      dims = { width: decodedImg.width, height: decodedImg.height };
      sealDimCache.set(cacheKey, dims);
    }
    return dims;
  }
  async function openSessionFromCaseForm(signForm) {
    const targetUrl = signForm.hfiveUrl || `${signingOrigin}/H5PDF/pdfShow/v2/apiPdfUpload/`;
    const params = new URLSearchParams();
    const fields = [
      "appId", "appKey", "operType", "file_base", "filePath", "returnUrl",
      "certSource", "certType", "sealType", "sealSource",
      "isAddBar", "isAddMuSeal", "isAddWater", "dragSeal", "businessParam"
    ];
    for (const key of fields) {
      params.append(key, signForm[key] !== undefined && signForm[key] !== null ? String(signForm[key]) : "");
    }
    const res = await fetch(targetUrl, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8" },
      body: params.toString()
    });
    if (!res.ok) throw new Error(`H5 签章上传失败 HTTP ${res.status}`);
    const html = await res.text();
    const cookie = res.headers.getSetCookie().map((item) => String(item).split(";")[0]).filter(Boolean).join("; ");
    return { ...parseUploadPageHtml(html, signingOrigin), cookie };
  }

  async function loginSigningAccount({ viewId, appId, cookie }, credential) {
    const params = new URLSearchParams({
      account: credential.username,
      password: credential.password,
      viewId,
      appId
    });
    const headers = { "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8" };
    if (cookie) headers.Cookie = cookie;
    const res = await fetch(`${signingOrigin}/H5PDF/pdfShow/get/seal/list`, {
      method: "POST",
      headers,
      body: params.toString()
    });
    if (!res.ok) throw new Error(`获取印章列表失败 HTTP ${res.status}`);
    let payload = await res.json();
    if (typeof payload === "string") payload = JSON.parse(payload);
    if (Number(payload.CODE) !== 0 || !Array.isArray(payload.sealCodeAndImages)) {
      throw new Error(`签章系统账号校验失败 (${credential.username}): ${payload.MSG || "未知错误"}`);
    }
    return payload.sealCodeAndImages.map((item) => ({
      sealCode: String(item.sealCode || ""),
      sealName: decodeSealName(item.sealName) || String(item.orgName || ""),
      sealImage: String(item.sealImage || ""),
      imageDpi: Math.max(96, Number(item.imageDpi) || 96)
    }));
  }

  async function signDocumentViaOcr({ signForm, docKey, signContext, onLog = () => {} }) {
    const dryCheck = resolveDocumentPlacements(docKey, [{ pageNum: 1, lines: [] }], signContext);
    if (!dryCheck.length) {
      return { skipped: true, reason: "该文书仅需当事人手写签字，无需执法人员或公章电签", placements: [] };
    }

    // Validate & collect required CA signer credentials upfront before opening H5 session
    const distinctAccounts = new Map();
    for (const pl of dryCheck) {
      const signerName = pl.signer;
      const cred = vault.findSigningCredential(signerName);
      if (!cred) {
        throw new Error(`未找到「${signerName}」的签章系统账号映射，请在“签章库”中补充其身份证号`);
      }
      distinctAccounts.set(cred.username, cred);
    }

    const session = await openSessionFromCaseForm(signForm);
    onLog(`已建立签章会话 viewId=${session.viewId}（共 ${session.imgUrls.length || session.imgSize} 页）`);

    // Concurrently: (1) fetch & OCR all rendered pages, and (2) log into H5PDF for all required signers on this viewId
    const pagesTask = Promise.all(
      session.imgUrls.map(async (imgUrl, p) => {
        const pageNum = p + 1;
        const imgRes = await fetch(imgUrl, {
          headers: session.cookie ? { Cookie: session.cookie } : {}
        });
        if (!imgRes.ok) throw new Error(`下载签章渲染页失败 P${pageNum}: HTTP ${imgRes.status}`);
        const buf = Buffer.from(await imgRes.arrayBuffer());
        const ocr = await recognize(buf, "image/jpeg", { rootDir, docKey });
        return {
          pageNum,
          width: ocr.width,
          height: ocr.height,
          lines: ocr.lines,
          cssSize: {
            width: ocr.width / session.imageMultiple,
            height: ocr.height / session.imageMultiple
          }
        };
      })
    );

    const sealsTask = (async () => {
      const sealMap = new Map();
      for (const cred of distinctAccounts.values()) {
        const seals = await loginSigningAccount(session, cred);
        for (const seal of seals) {
          sealMap.set(seal.sealCode || seal.sealName, seal);
        }
      }
      return sealMap;
    })();

    const [recognizedPages, sealMap] = await Promise.all([pagesTask, sealsTask]);

    const pageCssSizes = new Map();
    const pageOcrList = recognizedPages.map((pg) => {
      pageCssSizes.set(pg.pageNum, pg.cssSize);
      return { pageNum: pg.pageNum, width: pg.width, height: pg.height, lines: pg.lines };
    });

    const placements = resolveDocumentPlacements(docKey, pageOcrList, signContext);
    if (!placements.length) {
      return { skipped: true, reason: "无需电签", placements: [] };
    }

    // Ensure any additional signer discovered on multi-page docs is also logged in
    for (const pl of placements) {
      const cred = vault.findSigningCredential(pl.signer);
      if (!cred) {
        throw new Error(`未找到「${pl.signer}」的签章系统账号映射，请在“签章库”中补充其身份证号`);
      }
      if (!distinctAccounts.has(cred.username)) {
        distinctAccounts.set(cred.username, cred);
        const seals = await loginSigningAccount(session, cred);
        for (const seal of seals) sealMap.set(seal.sealCode || seal.sealName, seal);
      }
    }
    const sealPool = [...sealMap.values()];

    const locationList = [];
    const summary = [];
    for (const pl of placements) {
      const matched = pl.isOfficialSeal
        ? (sealPool.find((s) => (pl.sealCode && s.sealCode === pl.sealCode) || (pl.sealName && s.sealName === pl.sealName))
          || sealPool.find((s) => /韵家口大队.*单位公章/.test(s.sealName)))
        : sealPool.find((s) => s.sealName === pl.signer);
      if (!matched) {
        throw new Error(`签章池中未找到印章「${pl.isOfficialSeal ? pl.sealName : pl.signer}」（可用：${sealPool.map((s) => s.sealName).slice(0, 20).join("、")}）`);
      }

      const decodedImg = getSealDimensions(matched);
      const realWidth = (decodedImg.width * 96) / matched.imageDpi;
      const realHeight = (decodedImg.height * 96) / matched.imageDpi;

      const pageSize = pageCssSizes.get(pl.pageNum) || { width: PDF_PT_WIDTH, height: PDF_PT_HEIGHT };
      const [bx1, by1, bx2, by2] = pl.targetBoxPt;
      const boxCssW = ((bx2 - bx1) / PDF_PT_WIDTH) * pageSize.width;
      const boxCssH = ((by2 - by1) / PDF_PT_HEIGHT) * pageSize.height;

      const rawScale = Math.min(boxCssW / realWidth, boxCssH / realHeight);
      const sealScale = Math.max(0.2, Math.min(2.5, rawScale)).toFixed(2);

      const centerXCss = (((bx1 + bx2) / 2) / PDF_PT_WIDTH) * pageSize.width;
      const centerYTopCss = (((by1 + by2) / 2) / PDF_PT_HEIGHT) * pageSize.height;
      const centerYBottomCss = pageSize.height - centerYTopCss;

      locationList.push({
        x: Number(centerXCss.toFixed(2)),
        y: Number(centerYBottomCss.toFixed(2)),
        pageNum: pl.pageNum,
        imageStr: matched.sealImage,
        addType: 0,
        imageDpi: String(matched.imageDpi),
        sealCode: matched.sealCode,
        sealScale
      });

      summary.push({
        pageNum: pl.pageNum,
        role: pl.role,
        sealName: matched.sealName,
        sealCode: matched.sealCode,
        source: pl.source,
        sealScale,
        x: Number(centerXCss.toFixed(1)),
        y: Number(centerYBottomCss.toFixed(1))
      });
    }

    const submitParams = new URLSearchParams({
      viewId: session.viewId,
      addPagingSeal: "0",
      addMultiPageSign: "0",
      signedIsSource: "false",
      sealCode: "",
      locationList: JSON.stringify(locationList)
    });
    const headers = { "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8" };
    if (session.cookie) headers.Cookie = session.cookie;
    const submitRes = await fetch(`${signingOrigin}/H5PDF/pdfShow/startSignAndCallBack`, {
      method: "POST",
      headers,
      body: submitParams.toString()
    });
    if (!submitRes.ok) throw new Error(`提交电子签章失败 HTTP ${submitRes.status}`);
    let submitJson = await submitRes.json();
    if (typeof submitJson === "string") submitJson = JSON.parse(submitJson);
    if (String(submitJson.CODE) !== "0") {
      throw new Error(`电子签章服务端返回失败: ${submitJson.MSG || JSON.stringify(submitJson)}`);
    }

    onLog(`文书《${docKey}》完成 ${summary.length} 处 OCR 定位电签（${summary.map((s) => `${s.role}:${s.sealName}@${s.sealScale}x[${s.source}]`).join("，")}）`);
    return { ok: true, viewId: session.viewId, placements: summary };
  }

  return {
    signingOrigin,
    openSessionFromCaseForm,
    loginSigningAccount,
    signDocumentViaOcr
  };
}

module.exports = {
  DEFAULT_SIGNING_ORIGIN,
  decodeSealName,
  parseUploadPageHtml,
  createH5SigningClient
};
