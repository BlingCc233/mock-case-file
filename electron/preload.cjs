"use strict";

const { contextBridge, ipcRenderer } = require("electron");

async function invoke(channel, payload) {
  const res = await ipcRenderer.invoke(channel, payload);
  if (res && res.__desk === true) {
    if (res.ok) return res.value;
    // Return a plain error envelope so the renderer can rebuild an Error with code/username intact
    // (custom properties on Error objects do not survive contextBridge boundaries).
    return { __deskError: res.error || { code: "ERROR", message: "操作失败" } };
  }
  return res;
}

contextBridge.exposeInMainWorld("compensationDesk", {
  getBootstrap: () => invoke("desk:bootstrap"),
  loginAccount: (payload) => invoke("desk:login", payload),
  ocrIdCard: (payload) => invoke("desk:ocr-idcard", payload),
  saveSigningOverride: (payload) => invoke("desk:save-signing-override", payload),
  runPrepareCase: (payload) => invoke("desk:prepare-case", payload),
  runFinalizeArchive: (payload) => invoke("desk:finalize-archive", payload),
  fetchDocPdf: (payload) => invoke("desk:fetch-pdf", payload),
  exportSignedPdfs: (payload) => invoke("desk:export-pdfs", payload),
  onProgress: (handler) => {
    const listener = (_event, data) => handler(data);
    ipcRenderer.on("desk:progress", listener);
    return () => ipcRenderer.removeListener("desk:progress", listener);
  }
});
