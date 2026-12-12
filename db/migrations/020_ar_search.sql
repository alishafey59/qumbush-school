-- 020_ar_search.sql
-- بحث عربي بيوحّد الهمزة والتاء المربوطة والياء والتشكيل والتطويل.
-- «احمد» لازم تلاقي «أحمد»، و«على» تلاقي «علي»، و«فاطمه» تلاقي «فاطمة».
-- ملاحظة: الرقم 018 و019 متروك للناشر (عنده 018 خاص به).

create or replace function ar_normalize(t text)
returns text
language sql
immutable
as $$
  select translate(
           regexp_replace(
             lower(coalesce(t, '')),
             '[\u064B-\u065F\u0640\u0670]', '', 'g'
           ),
           'أإآٱىة',
           'اااايه'
         )
$$;

comment on function ar_normalize(text) is 'توحيد الحروف العربية للبحث: همزات، ألف مقصورة، تاء مربوطة، تشكيل، تطويل.';
