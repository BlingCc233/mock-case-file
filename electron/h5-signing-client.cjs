"use strict";

const { URLSearchParams } = require("node:url");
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

function createH5SigningClient({ signingOrigin = DEFAULT_SIGNING_ORIGIN, vault, rootDir } = {}) {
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
    const cookie = res.headers.get("set-cookie") || "";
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
    // 0. Check quickly if document type requires any officer/unit stamps at all
    const dryCheck = resolveDocumentPlacements(docKey, [{ pageNum: 1, lines: [] }], signContext);
    if (!dryCheck.length) {
      return { skipped: true, reason: "该文书仅需当事人手写签字，无需执法人员或公章电签", placements: [] };
    }

    // 1. Create H5PDF session from the case-system handoff form
    const session = await openSessionFromCaseForm(signForm);
    onLog(`已建立签章会话 viewId=${session.viewId}（共 ${session.imgSize} 页）`);

    // 2. Download rendered page JPEGs & run PP-OCRv6 anchor recognition
    const pageOcrList = [];
    const pageCssSizes = new Map();
    for (let p = 0; p < session.imgUrls.length; p += 1) {
      const pageNum = p + 1;
      const imgRes = await fetch(session.imgUrls[p], {
        headers: session.cookie ? { Cookie: session.cookie } : {}
      });
      if (!imgRes.ok) throw new Error(`下载签章渲染页失败 P${pageNum}: HTTP ${imgRes.status}`);
      const buf = Buffer.from(await imgRes.arrayBuffer());
      const ocr = await recognizeDocumentPage(buf, "image/jpeg", { rootDir });
      pageCssSizes.set(pageNum, {
        width: ocr.width / session.imageMultiple,
        height: ocr.height / session.imageMultiple
      });
      pageOcrList.push({ pageNum, width: ocr.width, height: ocr.height, lines: ocr.lines });
    }

    // 3. Resolve exact target placements from OCR anchor bounding boxes
    const placements = resolveDocumentPlacements(docKey, pageOcrList, signContext);
    if (!placements.length) {
      return { skipped: true, reason: "无需电签", placements: [] };
    }

    // 4. Log into H5PDF for every required signer account on this viewId (seals accumulate on viewId)
    const distinctAccounts = new Map();
    for (const pl of placements) {
      const signerName = pl.signer;
      const cred = vault.findSigningCredential(signerName);
      if (!cred) {
        throw new Error(`未找到「${signerName}」的签章系统账号映射，请在签章账号管理中补充其身份证号`);
      }
      distinctAccounts.set(cred.username, cred);
    }

    let sealPool = [];
    for (const cred of distinctAccounts.values()) {
      sealPool = await loginSigningAccount(session, cred);
    }

    // 5. Match seals, compute exact aspect-preserving sealScale and bottom-origin PageLocation coordinates
    const locationList = [];
    const summary = [];
    for (const pl of placements) {
      let matched = null;
      if (pl.isOfficialSeal) {
        matched = sealPool.find((s) => (pl.sealCode && s.sealCode === pl.sealCode) || (pl.sealName && s.sealName === pl.sealName))
          || sealPool.find((s) => /韵家口大队.*单位公章/.test(s.sealName));
      } else {
        matched = sealPool.find((s) => s.sealName === pl.signer);
      }
      if (!matched) {
        throw new Error(`签章池中未找到印章「${pl.isOfficialSeal ? pl.sealName : pl.signer}」（可用：${sealPool.map((s) => s.sealName).slice(0, 20).join("、")}）`);
      }

      const sealBuf = Buffer.from(matched.sealImage, "base64");
      const decodedImg = decodeImageBuffer(sealBuf, "image/jpeg");
      const realWidth = (decodedImg.width * 96) / matched.imageDpi;
      const realHeight = (decodedImg.height * 96) / matched.imageDpi;

      const pageSize = pageCssSizes.get(pl.pageNum) || { width: PDF_PT_WIDTH, height: PDF_PT_HEIGHT };
      const [bx1, by1, bx2, by2] = pl.targetBoxPt;
      const boxCssW = ((bx2 - bx1) / PDF_PT_WIDTH) * pageSize.width;
      const boxCssH = ((by2 - by1) / PDF_PT_HEIGHT) * pageSize.height;

      const rawScale = pl.isOfficialSeal
        ? Math.min(boxCssW / realWidth, boxCssH / realHeight)
        : Math.min(boxCssW / realWidth, boxCssH / realHeight);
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

    // 6. Submit /pdfShow/startSignAndCallBack to stamp PDF and callback the case server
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
