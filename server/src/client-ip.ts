/**
 * عنوان العميل الحقيقي — نقطة واحدة لكل من: حد محاولات الدخول، حد الاستعادة،
 * وحقل `ip` في سجل العمليات وطلبات الاستعادة.
 *
 * القاعدة:
 *  1. `CF-Connecting-IP` تُصدَّق **فقط** لو الاتصال نفسه جاي من نطاق Cloudflare
 *     (يعني العنوان اللي بيتكلم معانا فعليًا واحد من نطاقاتهم). لو حد وصّل
 *     للخادم مباشرة وكتب الهيدر بنفسه، الهيدر بيتجاهَل.
 *  2. الفولباك هو `req.socket.remoteAddress` — عنوان الـTCP الحقيقي.
 *  3. `X-Forwarded-For` بيتصدّق **بشرطين مع بعض**: الاتصال نفسه جاي من عنوان
 *     داخلي (يعني إحنا ورا وكيل داخلي زي راوتر Render، مش قدام العميل)،
 *     و`TRUST_PROXY=1` (وده الافتراضي في الإنتاج). اتصال مباشر من عنوان عام
 *     بيهمل الهيدر تمامًا — اتجرّب: بعد ما اتقفل الـIP، ٣ محاولات بـXFF مختلف
 *     كل مرة عدّت (401) والقفل اتحايل عليه.
 *
 * ليه مش `req.ip`: `req.ip` بيحترم `trust proxy`، و`trust proxy=1` بياخد العنصر
 * **قبل الأخير** من XFF — يعني اللي العميل كتبه. لو رجّعنا له كفولباك، الثقب
 * بيرجع من الباب الجانبي.
 *
 * نطاقات Cloudflare: https://www.cloudflare.com/ips/ — تُحدَّث نادرًا.
 * لو الموقع مش خلف Cloudflare، اضبط TRUSTED_PROXY_IPS بنطاقات الـproxy بتاعك.
 */

const CF_V4 = [
  '173.245.48.0/20', '103.21.244.0/22', '103.22.200.0/22', '103.31.4.0/22',
  '141.101.64.0/18', '108.162.192.0/18', '190.93.240.0/20', '188.114.96.0/20',
  '197.234.240.0/22', '198.41.128.0/17', '162.158.0.0/15', '104.16.0.0/13',
  '104.24.0.0/14', '172.64.0.0/13', '131.0.72.0/22'
];
const CF_V6 = [
  '2400:cb00::/32', '2606:4700::/32', '2803:f800::/32',
  '2405:b500::/32', '2405:8100::/32', '2a06:98c0::/29', '2c0f:f248::/32'
];

const extra = (process.env.TRUSTED_PROXY_IPS ?? '')
  .split(',').map((x) => x.trim()).filter(Boolean);
const TRUSTED = [...CF_V4, ...CF_V6, ...extra];

const v4ToInt = (ip: string): number | null => {
  const p = ip.split('.');
  if (p.length !== 4) return null;
  let n = 0;
  for (const part of p) {
    const b = Number(part);
    if (!Number.isInteger(b) || b < 0 || b > 255) return null;
    n = (n * 256) + b;
  }
  return n >>> 0;
};

/** يوسّع IPv6 لثمانية مجموعات hex (بدون اختصار ::). */
const v6Groups = (ip: string): number[] | null => {
  if (!ip.includes(':')) return null;
  const clean = ip.split('%')[0];
  const [head, tail] = clean.split('::');
  const left = head ? head.split(':').filter(Boolean) : [];
  const right = tail ? tail.split(':').filter(Boolean) : [];
  const fill = 8 - (left.length + right.length);
  if (fill < 0) return null;
  const all = [...left, ...Array(clean.includes('::') ? fill : 0).fill('0'), ...right];
  if (all.length !== 8) return null;
  const nums = all.map((g) => parseInt(g, 16));
  return nums.every((n) => Number.isInteger(n) && n >= 0 && n <= 0xffff) ? nums : null;
};

const inCidr = (ip: string, cidr: string): boolean => {
  const [net, bitsRaw] = cidr.split('/');
  const bits = Number(bitsRaw);
  if (ip.includes(':')) {
    const a = v6Groups(ip); const b = v6Groups(net);
    if (!a || !b) return false;
    let remaining = bits;
    for (let i = 0; i < 8 && remaining > 0; i++) {
      const take = Math.min(16, remaining);
      const mask = take === 16 ? 0xffff : ((0xffff << (16 - take)) & 0xffff);
      if ((a[i] & mask) !== (b[i] & mask)) return false;
      remaining -= take;
    }
    return true;
  }
  const a = v4ToInt(ip); const b = v4ToInt(net);
  if (a === null || b === null || bits < 0 || bits > 32) return false;
  if (bits === 0) return true;
  const mask = bits === 32 ? 0xffffffff : ((0xffffffff << (32 - bits)) >>> 0);
  return ((a & mask) >>> 0) === ((b & mask) >>> 0);
};

/** عنوان الاتصال الفعلي، مع تفكيك صيغة IPv4-داخل-IPv6 (::ffff:1.2.3.4). */
export const peerAddress = (req: any): string | null => {
  const raw: string | undefined = req?.socket?.remoteAddress ?? req?.connection?.remoteAddress;
  if (!raw) return null;
  return raw.startsWith('::ffff:') ? raw.slice(7) : raw;
};

export const isTrustedProxy = (addr: string | null): boolean =>
  !!addr && TRUSTED.some((cidr) => inCidr(addr, cidr));

/**
 * عناوين داخلية: loopback أو شبكات خاصة. لو الاتصال نفسه جاي من واحد منها،
 * يبقى إحنا ورا وكيل داخلي (زي راوتر Render) مش قدام العميل مباشرة.
 */
const PRIVATE_RANGES = ['127.0.0.0/8', '10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', '169.254.0.0/16', '::1/128', 'fc00::/7', 'fe80::/10'];
export const isPrivateAddress = (ip: string | null): boolean =>
  !!ip && PRIVATE_RANGES.some((cidr) => inCidr(ip, cidr));

export function clientIp(req: any): string | null {
  const peer = peerAddress(req);
  const cf = req?.headers?.['cf-connecting-ip'];
  if (typeof cf === 'string' && cf.trim() && isTrustedProxy(peer)) {
    return cf.trim().slice(0, 64);
  }
  // وكيل داخلي معروف (TRUST_PROXY=1) + الاتصال نفسه من عنوان داخلي:
  // هنا بس نصدّق أول عنوان في X-Forwarded-For. غير كده (اتصال مباشر من
  // عنوان عام) الهيدر بيتجاهَل زي الأول — عشان مايتحايلش على القفل.
  const xff = req?.headers?.['x-forwarded-for'];
  // نفس افتراضي config.trustProxy: في الإنتاج الوكيل موثوق إلا لو TRUST_PROXY=0.
  const trustProxy = process.env.TRUST_PROXY ? process.env.TRUST_PROXY === '1' : process.env.NODE_ENV === 'production';
  if (trustProxy && isPrivateAddress(peer) && typeof xff === 'string') {
    const first = xff.split(',')[0]?.trim() ?? '';
    if (first && !isPrivateAddress(first) && /^[0-9a-fA-F:.]+$/.test(first)) return first.slice(0, 64);
  }
  return peer ? peer.slice(0, 64) : null;
}
