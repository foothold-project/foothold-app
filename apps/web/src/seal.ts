// PC · 폰 짝 맺기 세션의 종단 간 봉하기 (wifilink-1202 · 조정 14:57). 새 의존성 없이, http 로 연 PC 처럼 crypto.subtle 이 없는 곳에서도 같게 돈다.
// 키 K(32 바이트)는 PC 가 만들어 앱 열기 QR 의 URL 조각(# 뒤)에만 싣는다. 서버는 K 를 모르고 봉한 덩어리만 5 분 중계한다.
//  키 흐름 = HMAC-SHA256(K, "fh-link-enc" ‖ nonce ‖ 카운터 4 바이트) 을 이어 붙여 XOR (nonce 16 바이트는 봉할 때마다 새로)
//  꼬리표 = HMAC-SHA256(K, "fh-link-mac" ‖ by ‖ nonce ‖ 봉한 바이트) · 풀 때 상수 시간 비교 뒤에만 푼다 (encrypt-then-MAC)
// 정본 계약: apps/contracts/models.py PairingSealed (서버 가지) · 서버 시험 apps/server/tests/test_pairing_link.py 가 같은 식으로 푼다.
import type { PairingSealed, PairingSide } from './api';

const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3,
  0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
  0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
  0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2]);

/** SHA-256 (FIPS 180-4) */
export function sha256(msg: Uint8Array): Uint8Array {
  const bits = msg.length * 8, n = ((msg.length + 9 + 63) >> 6) << 6, m = new Uint8Array(n);
  m.set(msg); m[msg.length] = 0x80;
  const dv = new DataView(m.buffer);
  dv.setUint32(n - 8, Math.floor(bits / 2 ** 32)); dv.setUint32(n - 4, bits >>> 0);
  const h = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]), w = new Uint32Array(64);
  const r = (x: number, k: number) => (x >>> k) | (x << (32 - k));
  for (let o = 0; o < n; o += 64) {
    for (let i = 0; i < 16; i++) w[i] = dv.getUint32(o + i * 4);
    for (let i = 16; i < 64; i++) {
      const a = w[i - 15], b = w[i - 2];
      w[i] = (w[i - 16] + (r(a, 7) ^ r(a, 18) ^ (a >>> 3)) + w[i - 7] + (r(b, 17) ^ r(b, 19) ^ (b >>> 10))) >>> 0;
    }
    let [a, b, c, d, e, f, g, hh] = h;
    for (let i = 0; i < 64; i++) {
      const t1 = (hh + (r(e, 6) ^ r(e, 11) ^ r(e, 25)) + ((e & f) ^ (~e & g)) + K[i] + w[i]) >>> 0;
      const t2 = ((r(a, 2) ^ r(a, 13) ^ r(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) >>> 0;
      hh = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    h[0] += a; h[1] += b; h[2] += c; h[3] += d; h[4] += e; h[5] += f; h[6] += g; h[7] += hh;
  }
  const out = new Uint8Array(32), ov = new DataView(out.buffer);
  h.forEach((x, i) => ov.setUint32(i * 4, x));
  return out;
}

const cat = (...parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
};

/** HMAC-SHA256 (RFC 2104) */
export function hmac(key: Uint8Array, msg: Uint8Array): Uint8Array {
  const k = new Uint8Array(64);
  k.set(key.length > 64 ? sha256(key) : key);
  return sha256(cat(k.map((x) => x ^ 0x5c), sha256(cat(k.map((x) => x ^ 0x36), msg))));
}

export const b64u = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
export const unb64u = (s: string) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
const text = (s: string) => new TextEncoder().encode(s);
const random = (n: number) => crypto.getRandomValues(new Uint8Array(n));

/** 일회용 키 32 바이트 → URL 조각용 43 자 */
export const newLinkKey = () => b64u(random(32));

function stream(key: Uint8Array, nonce: Uint8Array, length: number) {
  const out = new Uint8Array(Math.ceil(length / 32) * 32);
  for (let i = 0; i * 32 < length; i++) {
    const ctr = new Uint8Array(4);
    new DataView(ctr.buffer).setUint32(0, i);
    out.set(hmac(key, cat(text('fh-link-enc'), nonce, ctr)), i * 32);
  }
  return out;
}

export type SealedPlain = { code: string; psk: string };

/** {code, psk} 를 키로 봉한다. 결과에는 평문이 없다 */
export function seal(keyText: string, by: PairingSide, plain: SealedPlain): PairingSealed {
  const key = unb64u(keyText), nonce = random(16), data = text(JSON.stringify(plain)), s = stream(key, nonce, data.length);
  const sealed = data.map((x, i) => x ^ s[i]);
  data.fill(0);
  return { by, nonce: b64u(nonce), data: b64u(sealed), mac: b64u(hmac(key, cat(text('fh-link-mac'), text(by), nonce, sealed))) };
}

/** 꼬리표가 맞을 때만 푼다. 틀린 키 · 바뀐 덩어리 · 꼴이 다르면 null */
export function unseal(keyText: string, box: PairingSealed): SealedPlain | null {
  try {
    const key = unb64u(keyText), nonce = unb64u(box.nonce), sealed = unb64u(box.data), mac = unb64u(box.mac);
    const want = hmac(key, cat(text('fh-link-mac'), text(box.by), nonce, sealed));
    if (mac.length !== 32) return null;
    let diff = 0;
    for (let i = 0; i < 32; i++) diff |= mac[i] ^ want[i];
    if (diff) return null;
    const s = stream(key, nonce, sealed.length);
    const v = JSON.parse(new TextDecoder().decode(sealed.map((x, i) => x ^ s[i])));
    return typeof v?.code === 'string' && typeof v?.psk === 'string' ? { code: v.code, psk: v.psk } : null;
  } catch { return null; }
}
