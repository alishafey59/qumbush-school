/** أدوات رسالة الغياب على واتساب — بلا أي خدمة مدفوعة، الرابط يفتح تطبيق واتساب نفسه. */

/** يحوّل رقمًا مصريًا (01000001111 أو +201000001111) إلى صيغة دولية يقبلها wa.me. */
export function waPhone(phone: string | null | undefined): string | null {
  if (!phone) return null;
  let d = String(phone).replace(/[^\d]/g, '');
  if (d.startsWith('00')) d = d.slice(2);
  if (!d.startsWith('20')) {
    if (d.startsWith('0')) d = '20' + d.slice(1);
    else if (d.length === 10 && d.startsWith('1')) d = '20' + d;
  }
  return d.length >= 11 && d.length <= 15 ? d : null;
}

/** نص رسالة الغياب: الاسم والمادة والتاريخ. */
export function absenceMessage(name: string, subject: string, isoDate: string): string {
  const [y, m, d] = isoDate.split('-');
  const pretty = `${d}/${m}/${y}`;
  return `السلام عليكم،\nنحيط سيادتكم علمًا بأن الطالب/ـة ${name} لم يحضر حصة ${subject} بتاريخ ${pretty}.\nمدرسة قمبش الثانوية المشتركة`;
}

/** رابط واتساب جاهز، أو null إذا لم يكن هناك رقم صالح. */
export function waLink(phone: string | null | undefined, text: string): string | null {
  const p = waPhone(phone);
  return p ? `https://wa.me/${p}?text=${encodeURIComponent(text)}` : null;
}
