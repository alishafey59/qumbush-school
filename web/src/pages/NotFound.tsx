import { Link } from 'react-router-dom';
export default function NotFound() {
  return (
    <div className="min-h-screen grid place-items-center p-6 text-center">
      <div>
        <div className="text-6xl font-extrabold text-brand-600">٤٠٤</div>
        <p className="mt-2 text-sm text-ink/60">الصفحة غير موجودة أو ليس لديك صلاحية الوصول إليها.</p>
        <Link to="/" className="btn-primary mt-5">العودة للرئيسية</Link>
      </div>
    </div>
  );
}
