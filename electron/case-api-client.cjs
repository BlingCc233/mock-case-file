"use strict";

const { fetch, encodeMultipart } = require("./http.cjs");
const { decryptSm4EcbBuffer } = require("./sm4.cjs");

const DEFAULT_API_BASE = "http://110.167.233.72:9000";
const DEFAULT_WEB_ORIGIN = "http://110.167.233.70:8084";
const SM4_STATIC_KEY = Buffer.from("36769db0e5c6530c", "utf8");

function decryptSm4Ecb(cipherBase64) {
  if (typeof cipherBase64 !== "string" || !cipherBase64.trim()) return cipherBase64;
  const cleaned = cipherBase64.replace(/''/g, "");
  const text = decryptSm4EcbBuffer(Buffer.from(cleaned, "base64"), SM4_STATIC_KEY).toString("utf8");
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return text;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

function toFormUrlEncoded(payload = {}) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(payload)) {
    if (value === undefined || value === null) continue;
    if (typeof value === "object") {
      params.append(key, JSON.stringify(value));
    } else {
      params.append(key, String(value));
    }
  }
  return params.toString();
}

function isAuthFailureError(error) {
  if (!error) return false;
  const code = Number(error.code);
  if ([-1, 401, 403, 400000].includes(code)) return true;
  const msg = String(error.message || "");
  return /^HTTP (401|403)\b/.test(msg) || /token\s*无效|登录.*失效|被迫下线|重新登录|鉴权失败/i.test(msg);
}

function createCaseApiClient({ apiBase = DEFAULT_API_BASE, webOrigin = DEFAULT_WEB_ORIGIN } = {}) {
  function authHeaders(token, extra = {}) {
    if (!token) throw new Error("缺少办案系统登录 Token，请先登录账号");
    const bearer = String(token).startsWith("Bearer ") ? String(token) : `Bearer ${token}`;
    return {
      Authorization: bearer,
      source: "vue",
      Origin: webOrigin,
      Referer: `${webOrigin}/`,
      Accept: "application/json, text/plain, */*",
      ...extra
    };
  }

  function unwrapEnvelope(envelope, urlPath) {
    if (!envelope || typeof envelope !== "object") return envelope;
    if (envelope.code !== undefined && Number(envelope.code) !== 200) {
      const err = new Error(envelope.msg || `接口调用失败 (${envelope.code}): ${urlPath}`);
      err.code = envelope.code;
      err.urlPath = urlPath;
      throw err;
    }
    if (typeof envelope.data === "string") {
      try {
        return decryptSm4Ecb(envelope.data);
      } catch {
        return envelope.data;
      }
    }
    return envelope.data !== undefined ? envelope.data : envelope;
  }

  async function get(token, urlPath, query = {}) {
    const qs = new URLSearchParams({ time: String(Date.now()) });
    for (const [k, v] of Object.entries(query || {})) {
      if (v !== undefined && v !== null) qs.append(k, String(v));
    }
    const sep = urlPath.includes("?") ? "&" : "?";
    const res = await fetch(`${apiBase}${urlPath}${sep}${qs.toString()}`, {
      method: "GET",
      headers: authHeaders(token)
    });
    if (!res.ok) throw new Error(`HTTP ${res.status} GET ${urlPath}`);
    const json = await res.json();
    return unwrapEnvelope(json, urlPath);
  }

  async function postForm(token, urlPath, formObj = {}) {
    const sep = urlPath.includes("?") ? "&" : "?";
    const res = await fetch(`${apiBase}${urlPath}${sep}time=${Date.now()}`, {
      method: "POST",
      headers: authHeaders(token, {
        "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8"
      }),
      body: toFormUrlEncoded(formObj)
    });
    if (!res.ok) throw new Error(`HTTP ${res.status} POST ${urlPath}`);
    const json = await res.json();
    return unwrapEnvelope(json, urlPath);
  }

  async function postJson(token, urlPath, bodyObj = {}) {
    const sep = urlPath.includes("?") ? "&" : "?";
    const res = await fetch(`${apiBase}${urlPath}${sep}time=${Date.now()}`, {
      method: "POST",
      headers: authHeaders(token, {
        "Content-Type": "application/json;charset=UTF-8"
      }),
      body: JSON.stringify(bodyObj)
    });
    if (!res.ok) throw new Error(`HTTP ${res.status} POST ${urlPath}`);
    const json = await res.json();
    return unwrapEnvelope(json, urlPath);
  }

  async function uploadCaseFile(token, { buffer, fileName, mimeType = "image/jpeg", caseId = "", category = "证据", docId = "" }) {
    const form = encodeMultipart(
      { caseId, docId, category },
      { field: "file", fileName: fileName || "evidence.jpg", mimeType, buffer }
    );

    const res = await fetch(`${apiBase}/case/sys/file/uploadCommon?time=${Date.now()}`, {
      method: "POST",
      headers: authHeaders(token, { "Content-Type": form.contentType }),
      body: form.body
    });
    if (!res.ok) throw new Error(`文件上传失败 HTTP ${res.status}`);
    const json = await res.json();
    const data = unwrapEnvelope(json, "/case/sys/file/uploadCommon");
    // Normalize storageId returned by uploadCommon (string or object/array)
    if (typeof data === "string") return { storageId: data, raw: data };
    if (Array.isArray(data) && data[0]) {
      return { storageId: data[0].storageId || data[0].id || String(data[0]), raw: data[0] };
    }
    if (data && typeof data === "object") {
      return { storageId: data.storageId || data.fileId || data.id || "", raw: data };
    }
    throw new Error(`无法解析上传返回结果: ${JSON.stringify(data)}`);
  }

  async function checkTokenValid(token, userInfo = {}) {
    try {
      const params = { isThisOrgan: 1, flag: 5, current: 1, size: 1 };
      if (userInfo && userInfo.organId) params.organId = userInfo.organId;
      await get(token, "/case/doc/caseBasicInfo/queryCaseBasicInfoListPage", params);
      return true;
    } catch (error) {
      if (isAuthFailureError(error)) return false;
      throw error;
    }
  }

  async function downloadPdfBuffer(token, storageId, createTime = "") {
    const qs = new URLSearchParams({ time: String(Date.now()) });
    if (createTime) qs.append("createTime", createTime);
    const res = await fetch(`${apiBase}/case/sys/file/getFileStreamByStorageId/${storageId}?${qs.toString()}`, {
      method: "GET",
      headers: authHeaders(token)
    });
    if (!res.ok) throw new Error(`下载文书 PDF 失败 HTTP ${res.status}: ${storageId}`);
    return Buffer.from(await res.arrayBuffer());
  }

  return {
    apiBase,
    webOrigin,
    decryptSm4Ecb,
    get,
    postForm,
    postJson,
    checkTokenValid,
    uploadCaseFile,
    downloadPdfBuffer,
    // Domain helpers
    getCaseById: (token, caseId) => get(token, `/case/doc/caseBasicInfo/findById/${caseId}`),
    queryCases: (token, params) => get(token, "/case/doc/caseBasicInfo/queryCaseBasicInfoListPage", params),
    saveOrUpdateBasicInfo: (token, payload) => postForm(token, "/case/doc/caseBasicInfo/saveOrUpdateCaseBasicInfo", payload),
    updateBasicInfo: (token, payload) => postForm(token, "/case/doc/caseBasicInfo/updateCaseBasicInfo", payload),
    queryFlowByCaseId: (token, caseId) => get(token, `/case/caseTemplate/flow/queryFlowBycaseId/${caseId}`),
    unlockStage: (token, caseId, linkTypeId) => get(token, `/case/doc/caseBasicInfo/updateLinkInfoByCaseIdAndLinkTypeId/${caseId}/${linkTypeId}`),
    getStageLinkData: (token, caseId, linkTypeId) => get(token, `/case/doc/linkData/findByCaseIdAndLinkTypeId/${caseId}/${linkTypeId}`),
    saveStageLinkData: (token, payload) => postForm(token, "/case/doc/linkData/saveOrUpdateLink", payload),
    jumpNextStage: (token, payload) => postForm(token, "/case/doc/linkData/jumpNextLink2", payload),
    listStageDocs: (token, caseId, linkTypeId) => get(token, `/case/doc/caseLinkDoc/findListByCaseIdAndLinkTypeId/${caseId}/${linkTypeId}`),
    saveDocData: (token, payload) => postForm(token, "/case/doc/data/create", payload),
    findDocDataByCaseAndDoc: (token, caseId, docId) => get(token, "/case/doc/data/findByCaseIdAndDocId", { caseId, docId }),
    findDocDataById: (token, docDataId) => get(token, `/case/doc/data/findById/${docDataId}`),
    findDocPdfFiles: (token, caseId, docId) => get(token, "/case/sys/file/findByCaseIdAndDocId", { caseId, docId }),
    markDocComplete: (token, docDataId) => get(token, `/case/doc/data/updateDocStatus/${docDataId}`),
    findApproveRoles: (token, caseId, docTypeId) => get(token, `/case/doc/linkData/findApproveRole2/${caseId}/${docTypeId}`),
    submitDocForApproval: (token, payload) => postForm(token, "/case/doc/data/handleTJApproveDoc", payload),
    getCurrentApprovalLevel: (token, docDataId) => get(token, `/case/doc/data/getCurrentApproveAndApproveAmount/${docDataId}`),
    stampApprovalOpinionToPdf: (leaderToken, params) => get(leaderToken, "/case/sys/file/dzqzSh", params),
    approveDoc: (leaderToken, payload) => postForm(leaderToken, "/case/doc/data/handleApproveDoc", payload),
    requestH5SignForm: (token, storageId) => postForm(token, "/dzqz/dzqz/azt/webSignSignature", { fileId: storageId }),
    previewDocCatalog: (token, caseId) => get(token, `/case/doc/docCatalog/previewDocCatalog/${caseId}`),
    findAutoCatalog: (token, caseId) => get(token, `/case/doc/docCatalog/findCatalogByCaseId/${caseId}`),
    findDocCatalog: (token, caseId) => get(token, `/case/doc/docCatalog/findDocCatalogByCaseId/${caseId}`),
    saveDocCatalogList: (token, list) => postJson(token, "/case/doc/docCatalog/saveOrUpdateDocCatalogList", list)
  };
}

module.exports = {
  DEFAULT_API_BASE,
  DEFAULT_WEB_ORIGIN,
  decryptSm4Ecb,
  toFormUrlEncoded,
  isAuthFailureError,
  createCaseApiClient
};
