import { Navigate, Route, Routes } from 'react-router-dom';
import { useAuth, homeFor, type Role } from './lib/auth';
import Landing from './pages/Landing';
import Login from './pages/Login';
import NotFound from './pages/NotFound';
import AdminDashboard from './pages/admin/Dashboard';
import AdminStudents from './pages/admin/Students';
import AdminStaff from './pages/admin/Staff';
import AdminGrades from './pages/admin/Grades';
import AdminAudit from './pages/admin/Audit';
import AdminSettings from './pages/admin/Settings';
import AdminAbsences from './pages/admin/Absences';
import AdminFees from './pages/admin/Fees';
import FeeReceipt from './pages/admin/FeeReceipt';
import Followups from './pages/shared/Followups';
import FollowupsPrint from './pages/shared/FollowupsPrint';
import TeacherDashboard from './pages/teacher/Dashboard';
import TeacherAttendance from './pages/teacher/Attendance';
import TeacherGradeEntry from './pages/teacher/GradeEntry';
import AdminExams from './pages/admin/Exams';
import AdminImport from './pages/admin/Import';
import AdminComponents from './pages/admin/Components';
import ResultsPage from './pages/shared/Results';
import NotificationsPage from './pages/shared/NotificationsPage';
import AdminGradeChanges from './pages/admin/GradeChanges';
import ExamSeating from './pages/admin/ExamSeating';
import ClassResultsPrint from './pages/admin/ClassResultsPrint';
import ResultCard from './pages/shared/ResultCard';
import DailyRegister from './pages/shared/DailyRegister';
import AdminNotifications from './pages/admin/Notifications';
import StudentDashboard from './pages/student/Dashboard';
import GuardianDashboard from './pages/guardian/Dashboard';
import ChangePassword from './pages/ChangePassword';
import ContentPage from './pages/shared/Content';
import FilesPage from './pages/shared/Files';
import TimetablePage from './pages/shared/Timetable';
import ExportPage from './pages/shared/Export';
import MessagesPage from './pages/shared/Messages';
import Forgot from './pages/Forgot';
import AdminRecovery from './pages/admin/Recovery';

function Guard({ role, children }: { role: Role; children: React.ReactNode }) {
  const { user, loading } = useAuth();
  if (loading) {
    return (
      <div className="grid min-h-screen place-items-center">
        <div className="h-8 w-8 animate-spin rounded-full border-2 border-brand-200 border-t-brand-600" />
      </div>
    );
  }
  if (!user) return <Navigate to="/login" replace />;
  if (user.role !== role) return <Navigate to={homeFor(user.role)} replace />;
  return <>{children}</>;
}

export default function App() {
  const { user, loading } = useAuth();
  // كلمة مرور مبدئية = لا وصول لأي شاشة قبل تغييرها
  if (!loading && user?.mustChangePassword) return <ChangePassword />;
  return (
    <Routes>
      <Route path="/" element={<Landing />} />
      <Route path="/login" element={!loading && user ? <Navigate to={homeFor(user.role)} replace /> : <Login />} />
      <Route path="/forgot" element={<Forgot />} />

      <Route path="/admin" element={<Guard role="admin"><AdminDashboard /></Guard>} />
      <Route path="/admin/students" element={<Guard role="admin"><AdminStudents /></Guard>} />
      <Route path="/admin/daily" element={<Guard role="admin"><DailyRegister /></Guard>} />
      <Route path="/admin/fees" element={<Guard role="admin"><AdminFees /></Guard>} />
      <Route path="/admin/fees/receipt/:id" element={<Guard role="admin"><FeeReceipt /></Guard>} />
      <Route path="/admin/followups" element={<Guard role="admin"><Followups role="admin" /></Guard>} />
      <Route path="/admin/followups/print" element={<Guard role="admin"><FollowupsPrint /></Guard>} />
      <Route path="/admin/notifications" element={<Guard role="admin"><AdminNotifications /></Guard>} />
      <Route path="/admin/staff" element={<Guard role="admin"><AdminStaff /></Guard>} />
      <Route path="/admin/grades" element={<Guard role="admin"><AdminGrades /></Guard>} />
      <Route path="/admin/grade-changes" element={<Guard role="admin"><AdminGradeChanges /></Guard>} />
      <Route path="/admin/exams" element={<Guard role="admin"><AdminExams /></Guard>} />
      <Route path="/admin/exams/:examId/seating" element={<Guard role="admin"><ExamSeating /></Guard>} />
      <Route path="/admin/components" element={<Guard role="admin"><AdminComponents /></Guard>} />
      <Route path="/admin/import" element={<Guard role="admin"><AdminImport /></Guard>} />
      <Route path="/admin/content" element={<Guard role="admin"><ContentPage /></Guard>} />
      <Route path="/admin/files" element={<Guard role="admin"><FilesPage /></Guard>} />
      <Route path="/admin/timetable" element={<Guard role="admin"><TimetablePage /></Guard>} />
      <Route path="/admin/absences" element={<Guard role="admin"><AdminAbsences /></Guard>} />
      <Route path="/admin/export" element={<Guard role="admin"><ExportPage /></Guard>} />
      <Route path="/admin/recovery" element={<Guard role="admin"><AdminRecovery /></Guard>} />
      <Route path="/admin/audit" element={<Guard role="admin"><AdminAudit /></Guard>} />
      <Route path="/admin/settings" element={<Guard role="admin"><AdminSettings /></Guard>} />

      <Route path="/teacher" element={<Guard role="teacher"><TeacherDashboard /></Guard>} />
      <Route path="/teacher/attendance" element={<Guard role="teacher"><TeacherAttendance /></Guard>} />
      <Route path="/teacher/daily" element={<Guard role="teacher"><DailyRegister /></Guard>} />
      <Route path="/teacher/followups" element={<Guard role="teacher"><Followups role="teacher" /></Guard>} />
      <Route path="/teacher/followups/print" element={<Guard role="teacher"><FollowupsPrint /></Guard>} />
      <Route path="/teacher/exams/:examId/grades" element={<Guard role="teacher"><TeacherGradeEntry /></Guard>} />
      <Route path="/teacher/content" element={<Guard role="teacher"><ContentPage /></Guard>} />
      <Route path="/teacher/files" element={<Guard role="teacher"><FilesPage /></Guard>} />
      <Route path="/teacher/timetable" element={<Guard role="teacher"><TimetablePage /></Guard>} />
      <Route path="/teacher/export" element={<Guard role="teacher"><ExportPage /></Guard>} />
      <Route path="/student" element={<Guard role="student"><StudentDashboard /></Guard>} />
      <Route path="/student/timetable" element={<Guard role="student"><TimetablePage /></Guard>} />
      <Route path="/guardian" element={<Guard role="guardian"><GuardianDashboard /></Guard>} />
      <Route path="/guardian/timetable" element={<Guard role="guardian"><TimetablePage /></Guard>} />

      <Route path="/notifications" element={<Guard role={user?.role ?? 'student'}><NotificationsPage /></Guard>} />
      <Route path="/results" element={<Guard role={user?.role ?? 'student'}><ResultsPage /></Guard>} />
      <Route path="/admin/results/print" element={<Guard role="admin"><ClassResultsPrint /></Guard>} />
      <Route path="/admin/results/:studentId/print" element={<Guard role="admin"><ResultCard /></Guard>} />
      <Route path="/messages" element={<Guard role={user?.role ?? 'student'}><MessagesPage /></Guard>} />

      <Route path="*" element={<NotFound />} />
    </Routes>
  );
}
