"use strict";

// SM4-ECB decryption (GB/T 32907-2016). Electron's BoringSSL ships no SM4 cipher,
// so node:crypto cannot be used for the case system's encrypted responses.

const SBOX = Buffer.from(
  "d690e9fecce13db716b614c228fb2c052b679a762abe04c3aa441326498606999c4250f491ef987a33540b43edcfac62"
  + "e4b31ca9c908e89580df94fa758f3fa64707a7fcf37317ba83593c19e6854fa8686b81b27164da8bf8eb0f4b70569d35"
  + "1e240e5e6358d1a225227c3b01217887d40046579fd327524c3602e7a0c4c89eeabf8ad240c738b5a3f7f2cef96115a1"
  + "e0ae5da49b341a55ad933230f58cb1e31df6e22e8266ca60c02923ab0d534e6fd5db3745defd8e2f03ff6a726d6c5b51"
  + "8d1baf92bbddbc7f11d95c411f105ad80ac13188a5cd7bbd2d74d012b8e5b4b08969974a0c96777e65b9f109c56ec684"
  + "18f07dec3adc4d2079ee5f3ed7cb3948", "hex");
const FK = [0xa3b1bac6, 0x56aa3350, 0x677d9197, 0xb27022dc];

const rotl = (x, n) => ((x << n) | (x >>> (32 - n))) >>> 0;
const tau = (x) => ((SBOX[x >>> 24] << 24) | (SBOX[(x >>> 16) & 255] << 16) | (SBOX[(x >>> 8) & 255] << 8) | SBOX[x & 255]) >>> 0;

function expandKey(key) {
  const k = [0, 1, 2, 3].map((i) => (key.readUInt32BE(i * 4) ^ FK[i]) >>> 0);
  const roundKeys = [];
  for (let i = 0; i < 32; i += 1) {
    let ck = 0;
    for (let j = 0; j < 4; j += 1) ck = (ck << 8) | (((4 * i + j) * 7) & 255);
    const b = tau((k[1] ^ k[2] ^ k[3] ^ ck) >>> 0);
    const next = (k[0] ^ b ^ rotl(b, 13) ^ rotl(b, 23)) >>> 0;
    k.shift();
    k.push(next);
    roundKeys.push(next);
  }
  return roundKeys;
}

function decryptSm4EcbBuffer(data, key) {
  if (!data.length || data.length % 16) throw new Error("SM4 密文长度无效");
  const roundKeys = expandKey(key).reverse();
  const out = Buffer.alloc(data.length);
  for (let offset = 0; offset < data.length; offset += 16) {
    const x = [0, 4, 8, 12].map((i) => data.readUInt32BE(offset + i));
    for (const rk of roundKeys) {
      const b = tau((x[1] ^ x[2] ^ x[3] ^ rk) >>> 0);
      const next = (x[0] ^ b ^ rotl(b, 2) ^ rotl(b, 10) ^ rotl(b, 18) ^ rotl(b, 24)) >>> 0;
      x.shift();
      x.push(next);
    }
    for (let i = 0; i < 4; i += 1) out.writeUInt32BE(x[3 - i], offset + i * 4);
  }
  const pad = out[out.length - 1];
  if (pad < 1 || pad > 16 || !out.subarray(out.length - pad).every((byte) => byte === pad)) {
    throw new Error("SM4 解密失败：填充无效");
  }
  return out.subarray(0, out.length - pad);
}

module.exports = { decryptSm4EcbBuffer };
