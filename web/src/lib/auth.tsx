import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { api } from './api';

export type Role = 'admin' | 'teacher' | 'student' | 'guardian';

export interface User {
  id: string;
  role: Role;
  fullName: string;
  username: string | null;
  mustChangePassword: boolean;
  teacherId: string | null;
  studentId: string | null;
  guardianId: string | null;
}

interface AuthState {
  user: User | null;
  context: any;
  loading: boolean;
  login: (mode: 'staff' | 'student', identifier: string, secret: string) => Promise<User>;
  logout: () => Promise<void>;
  refresh: () => Promise<void>;
}

const AuthCtx = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [context, setContext] = useState<any>(null);
  const [loading, setLoading] = useState(true);

  const refresh = useCallback(async () => {
    try {
      const data = await api.get<{ user: User; context: any }>('/auth/me');
      setUser(data.user);
      setContext(data.context);
    } catch {
      setUser(null);
      setContext(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void refresh(); }, [refresh]);

  const login = useCallback(async (mode: 'staff' | 'student', identifier: string, secret: string) => {
    const data = await api.post<{ user: User }>('/auth/login', { mode, identifier, secret });
    setUser(data.user);
    // السياق يأتي من /me لأن الاستعلامات تعمل داخل سياق المستخدم في قاعدة البيانات
    const me = await api.get<{ user: User; context: any }>('/auth/me');
    setUser(me.user);
    setContext(me.context);
    return me.user;
  }, []);

  const logout = useCallback(async () => {
    try { await api.post('/auth/logout'); } catch { /* ignore */ }
    setUser(null);
    setContext(null);
  }, []);

  const value = useMemo(() => ({ user, context, loading, login, logout, refresh }), [user, context, loading, login, logout, refresh]);
  return <AuthCtx.Provider value={value}>{children}</AuthCtx.Provider>;
}

export function useAuth() {
  const ctx = useContext(AuthCtx);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}

export const roleLabel: Record<Role, string> = {
  admin: 'إدارة المدرسة',
  teacher: 'مدرس',
  student: 'طالب',
  guardian: 'ولي أمر'
};

export const homeFor = (role: Role) => (role === 'admin' ? '/admin' : `/${role}`);
