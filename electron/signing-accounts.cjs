"use strict";

// Electronic signing accounts (111.12.130.39:18083) and verified brigade seal codes.
// Passwords never leave the Electron main process.
const ACCOUNT_PAYLOAD = "KhMPBhoCHAcPCkhDWUFZRl5FQx9HCklRHUBbVF9fXD8PTUETDgYdAxxfEhFLSh9AWFFcMUwaARpBFhwQHBoSQBMRS0obQFlWXlpfXhRSUlJdRl5AQh5UH1MYTAAaEAEbCkUXQ1FQX0FfR1FQWkhTHV4WGwkPBAtFF0NVUF9EXkBCFE4DQVodSltXXFlMSw8RAhAcAgEGFw9MEUFRH0NbV0wUQhwPFBAGHRsPGRYPTBFHWx1CWVNfUFZWHFNRUF5FXyxRAVRDEBteBAYVCktURR9SUlNeLUwJX1ZURgINXx0ICgtLVEUbUlNSXURfTUofRgRBUBVBW15MRUwXTBIQFAAHClZJD0YLSVofSksaQhJMEl4EEQ0OGAtWSQ9AAENZH0JYXlZdX1YcVlNTXkNMWFFdF0ACH0IBDUVUS19QHVFSVU0IQg9RWAVWAwZMHgxFVEtYVB9QUVFeTFZGQxREBUFYH0FLS0wZDxReFgwRC1dUVkEbRgNDWg8ORRxMHB0CXw8CDgpXVFZFHkQCQ1ocSlBWX1tfVB1RUVBNWUwEEl4FRB4aSVFTRV9aXlcfUkEeQw5MAQBIBF0QBUhRU0VYWlxWH1VSWldMXkBBGEYDR1wPX0sXDxodEEITB0FVV1xBQx1AB1MVAQhLEh0MHAlMDAZBVVdYR0EcRAZAURpAWFdeXl9XHDlBT00FDwcAWhlBFUoXUVlQX1lfPw8cTxhNAB0RAUMXXhRKF1FfVFxYXFEcWFpXXkVfQEEYRwJTRA8DCBQdHgEVSUNZQV5BXEFCHFROXRMPBhoCHAcPCkhDWUFZRlxFQRpHCkZeHENYUV5ZXFIPTUETDgYdAxxfEhFLShxFWVdcXEwaARpBFhwQHBoSQBMRS0obQFtVXFpfXhpYU1BfQl5BRRVUH1MYTAAaEAEbCkUXQ1NUX0BYTFFQWkhTHV4WGwkPBAtFF0NVUF1HXEBCFEEKQFkfR1hVX1tMSw8RAhAcAgEGFw9MEUNcHEFYVUwUQhwPFBAGHRsPGRYPTBFHWx1CWVNfUFZeHVBRVF1AX01RAVRDEBteBAYVCktURR9WUVZeTEwJX1ZURgINXx0ICgtLVEUbUlNSX0FfTUQeRgtDUBxGX1BMRUwXTBIQFAAHClZJD0QLQF0bREsaMw==";
const PAYLOAD_KEY = "qh-signing-accounts-v3";

const SEALS = Object.freeze({
  YJK_OFFICIAL_SEAL: Object.freeze({
    name: "青海省交通运输综合行政执法西宁高速支队韵家口大队单位公章",
    code: "000000101000000057",
    holder: "史正健"
  }),
  YJK_CHECK_SEAL: Object.freeze({
    name: "青海省交通运输综合行政执法西宁高速支队韵家口大队核对无误章",
    code: "000000103000000054",
    holder: "马玲瑞"
  }),
  YJK_INSPECT_SEAL: Object.freeze({
    name: "青海省交通运输综合行政执法西宁高速支队韵家口大队检查核对章",
    code: "000000105000000057",
    holder: "马玲瑞"
  })
});

const VERIFIED_OFFICER_ACCOUNTS = Object.freeze({
  "马玲瑞": "63010219890323162X",
  "黄昇鹏": "630103199311230413",
  "王英": "630104198002092020",
  "韩德荣": "63010419811223101X",
  "兰萍萍": "630121199207088229",
  "牟强": "632121198411170016",
  "段小燕": "632122198209260022",
  "张彩琪": "632122199112130023",
  "李彩燕": "632124198904250064",
  "赵成华": "63212519731007101X",
  "李得祥": "632126199410142511",
  "李芬红": "632127197610160025",
  "李文香": "632223197903070568",
  "史正健": "632224197911241212",
  "张景雲": "630104198901272519",
  "唐宁": "630104197308281567"
});

const VERIFIED_SEAL_CODES = Object.freeze({
  "马玲瑞": "000000001000000490",
  "黄昇鹏": "000000001000000465",
  "王英": "000000001000000462",
  "韩德荣": "000000001000001686",
  "兰萍萍": "000000001000000946",
  "牟强": "000000001000000500",
  "段小燕": "000000001000000491",
  "张彩琪": "000000001000000440",
  "李彩燕": "000000001000001666",
  "赵成华": "000000001000000492",
  "李得祥": "000000001000000181",
  "李芬红": "000000001000000477",
  "李文香": "000000001000000460",
  "史正健": "000000001000000466",
  "张景雲": "000000001000001786",
  "唐宁": "000000001000000488"
});

function decodeAccounts() {
  const source = Buffer.from(ACCOUNT_PAYLOAD, "base64");
  const text = [...source]
    .map((byte, index) => String.fromCharCode(byte ^ PAYLOAD_KEY.charCodeAt(index % PAYLOAD_KEY.length)))
    .join("");
  const accounts = JSON.parse(text);
  return Object.freeze(accounts.map((item) => Object.freeze({
    username: String(item.username).trim(),
    password: String(item.password)
  })));
}

const ACCOUNTS = decodeAccounts();
const BY_USERNAME = new Map(ACCOUNTS.map((account) => [account.username, account]));

function findAccount(username) {
  return BY_USERNAME.get(String(username || "").trim()) || null;
}

function forOfficer(name, customOverrides = {}) {
  const key = String(name || "").trim();
  if (customOverrides && customOverrides[key]) {
    return customOverrides[key];
  }
  return findAccount(VERIFIED_OFFICER_ACCOUNTS[key]);
}

function sealCodeForOfficer(name) {
  return VERIFIED_SEAL_CODES[String(name || "").trim()] || "";
}

function hasVerifiedOfficer(name, customOverrides = {}) {
  return Boolean(forOfficer(name, customOverrides));
}

function maskedUsername(username) {
  const value = String(username || "");
  return value.length < 9 ? value : `${value.slice(0, 6)}********${value.slice(-4)}`;
}

function publicStatus(customOverrides = {}) {
  const merged = { ...VERIFIED_OFFICER_ACCOUNTS };
  for (const [officer, cred] of Object.entries(customOverrides || {})) {
    if (cred?.username) merged[officer] = cred.username;
  }
  return {
    availableAccountCount: ACCOUNTS.length + Object.keys(customOverrides || {}).length,
    verifiedOfficerCount: Object.keys(merged).length,
    officialSeal: { name: SEALS.YJK_OFFICIAL_SEAL.name, code: SEALS.YJK_OFFICIAL_SEAL.code, holder: SEALS.YJK_OFFICIAL_SEAL.holder },
    verified: Object.entries(merged).map(([officer, username]) => ({
      officer,
      account: maskedUsername(username),
      sealCode: VERIFIED_SEAL_CODES[officer] || ""
    }))
  };
}

module.exports = {
  SEALS,
  VERIFIED_OFFICER_ACCOUNTS,
  VERIFIED_SEAL_CODES,
  findAccount,
  forOfficer,
  sealCodeForOfficer,
  hasVerifiedOfficer,
  maskedUsername,
  publicStatus
};
