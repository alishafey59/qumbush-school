import { useEffect, useRef, useState } from 'react';
import { Layout } from '../../components/Layout';
import { Card, Spinner, ErrorBox, EmptyState, Modal, Field, Toast, Select } from '../../components/ui';
import { useFetch } from '../../lib/useFetch';
import { api } from '../../lib/api';
import { dateTime } from '../../lib/format';
import { IconPlus } from '../../components/Icons';

interface Conversation { id: string; kind: string; subject: string | null; last_message_at: string | null; peer_name: string | null; unread: number; last_message: string | null }
interface Message { id: string; body: string; sent_at: string; read_at: string | null; sender_id: string; sender_name: string }

export default function MessagesPage() {
  const list = useFetch<{ conversations: Conversation[] }>('/messages/conversations');
  const contacts = useFetch<{ contacts: { id: string; full_name: string; role: string }[] }>('/messages/contacts');
  const [activeId, setActiveId] = useState<string | null>(null);
  const [thread, setThread] = useState<{ conversation: any; messages: Message[]; me: string } | null>(null);
  const [loadingThread, setLoadingThread] = useState(false);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [toast, setToast] = useState('');
  const [openNew, setOpenNew] = useState(false);
  const [peer, setPeer] = useState('');
  const [subject, setSubject] = useState('');
  const endRef = useRef<HTMLDivElement>(null);

  const openThread = async (id: string) => {
    setActiveId(id);
    setLoadingThread(true);
    setErr('');
    try {
      const data = await api.get<{ conversation: any; messages: Message[]; me: string }>(`/messages/conversations/${id}`);
      setThread(data);
      await list.reload();
      setTimeout(() => endRef.current?.scrollIntoView({ block: 'end' }), 50);
    } catch (e: any) { setErr(e.message ?? 'تعذّر فتح المحادثة'); }
    finally { setLoadingThread(false); }
  };

  useEffect(() => { if (!activeId && list.data?.conversations.length) void openThread(list.data.conversations[0].id); }, [list.data]);

  const send = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!text.trim() || !activeId) return;
    setBusy(true);
    try {
      await api.post(`/messages/conversations/${activeId}/messages`, { body: text.trim() });
      setText('');
      await openThread(activeId);
    } catch (e2: any) { setToast(e2.message ?? 'تعذّر الإرسال'); }
    finally { setBusy(false); }
  };

  const startConversation = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!peer) return;
    try {
      const res = await api.post<{ id: string }>('/messages/conversations', { peerProfileId: peer, subject: subject || null });
      setOpenNew(false); setPeer(''); setSubject('');
      await list.reload();
      await openThread(res.id);
    } catch (e2: any) { setToast(e2.message ?? 'تعذّر بدء المحادثة'); }
  };

  return (
    <Layout title="الرسائل" subtitle="تواصل مدرسي بصلاحيات واضحة"
      actions={<button className="btn-primary" onClick={() => setOpenNew(true)}><IconPlus size={16} /> محادثة</button>}>
      <div className="grid gap-4 lg:grid-cols-3">
        <Card className={`${activeId ? 'hidden lg:block' : ''}`}>
          {list.loading ? <Spinner /> : list.error ? <div className="p-3"><ErrorBox message={list.error} onRetry={list.reload} /></div> : !list.data?.conversations.length ? (
            <EmptyState title="لا توجد محادثات" hint="ابدأ محادثة مع من يُسمح لك بالتواصل معه." />
          ) : (
            <ul className="divide-y divide-line/70">
              {list.data.conversations.map((c) => (
                <li key={c.id}>
                  <button onClick={() => openThread(c.id)} className={`w-full px-4 py-3 text-right hover:bg-paper ${activeId === c.id ? 'bg-brand-50/70' : ''}`}>
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate text-sm font-bold">{c.peer_name ?? 'محادثة'}</span>
                      {c.unread > 0 && <span className="rounded-full bg-brand-600 px-1.5 text-[10px] font-bold text-white">{c.unread}</span>}
                    </div>
                    <div className="truncate text-[11px] text-ink/45">{c.last_message ?? 'لا توجد رسائل بعد'}</div>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card className={`lg:col-span-2 ${activeId ? '' : 'hidden lg:block'}`}>
          {!activeId ? (
            <EmptyState title="اختر محادثة" />
          ) : loadingThread ? <Spinner label="جارٍ تحميل الرسائل…" /> : err ? <div className="p-4"><ErrorBox message={err} /></div> : thread ? (
            <div className="flex h-[65vh] flex-col">
              <div className="flex items-center gap-2 border-b border-line/70 px-4 py-3">
                <button onClick={() => setActiveId(null)} className="text-xs font-bold text-brand-600 lg:hidden">رجوع</button>
                <div className="text-sm font-extrabold">
                  {list.data?.conversations.find((c) => c.id === activeId)?.peer_name ?? 'محادثة'}
                </div>
              </div>
              <div className="flex-1 space-y-2 overflow-y-auto p-4">
                {thread.messages.length === 0 && <EmptyState title="لا توجد رسائل بعد" hint="اكتب أول رسالة." />}
                {thread.messages.map((m) => {
                  const mine = m.sender_id === thread.me;
                  return (
                    <div key={m.id} className={`flex ${mine ? 'justify-start' : 'justify-end'}`}>
                      <div className={`max-w-[80%] rounded-2xl px-3.5 py-2 text-sm ${mine ? 'bg-brand-600 text-white' : 'bg-paper text-ink'}`}>
                        <div className="whitespace-pre-wrap break-words">{m.body}</div>
                        <div className={`mt-1 text-[10px] ${mine ? 'text-brand-100/70' : 'text-ink/35'}`}>{dateTime(m.sent_at)}</div>
                      </div>
                    </div>
                  );
                })}
                <div ref={endRef} />
              </div>
              <form onSubmit={send} className="flex items-end gap-2 border-t border-line/70 p-3">
                <textarea className="input max-h-24 flex-1 resize-none" rows={1} placeholder="اكتب رسالتك…" value={text} onChange={(e) => setText(e.target.value)} />
                <button className="btn-primary" disabled={busy || !text.trim()}>{busy ? '…' : 'إرسال'}</button>
              </form>
            </div>
          ) : null}
        </Card>
      </div>

      <Modal open={openNew} onClose={() => setOpenNew(false)} title="محادثة جديدة"
        footer={<><button className="btn-ghost" onClick={() => setOpenNew(false)}>إلغاء</button><button form="nc" className="btn-primary">بدء</button></>}>
        <form id="nc" onSubmit={startConversation} className="space-y-3">
          <Field label="إلى من؟" hint="القائمة تعرض من يُسمح لك بالتواصل معه فقط.">
            <Select value={peer} onChange={setPeer} placeholder="اختر"
              options={(contacts.data?.contacts ?? []).map((c) => ({ value: c.id, label: `${c.full_name} — ${c.role === 'teacher' ? 'مدرس' : c.role === 'student' ? 'طالب' : c.role === 'guardian' ? 'ولي أمر' : 'إدارة'}` }))} />
          </Field>
          <Field label="الموضوع (اختياري)"><input className="input" value={subject} onChange={(e) => setSubject(e.target.value)} /></Field>
        </form>
      </Modal>
      {toast && <Toast message={toast} onDone={() => setToast('')} />}
    </Layout>
  );
}
