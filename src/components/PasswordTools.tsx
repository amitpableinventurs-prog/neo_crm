import React, { useState } from 'react';
import { Eye, EyeOff, KeyRound, X } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { adminSetUserPassword } from '../lib/db/auth';

function generatePassword(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
  const bytes = new Uint8Array(10);
  crypto.getRandomValues(bytes);
  let out = '';
  for (const b of bytes) out += chars[b % chars.length];
  return `${out.slice(0, 5)}-${out.slice(5)}`;
}

function ModalFrame(props: { title: string; subtitle?: string; onClose: () => void; children: React.ReactNode }) {
  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) props.onClose();
      }}
    >
      <div className="w-full max-w-md bg-white rounded-xl shadow-xl border border-slate-200">
        <div className="flex items-start justify-between gap-4 px-6 py-4 border-b border-slate-200">
          <div className="flex items-start gap-3">
            <div className="w-9 h-9 rounded-lg bg-slate-100 flex items-center justify-center shrink-0">
              <KeyRound className="w-4 h-4 text-[#142A48]" />
            </div>
            <div>
              <h3 className="font-display text-base font-semibold text-[#142A48]">{props.title}</h3>
              {props.subtitle && <p className="text-xs text-slate-500 mt-0.5">{props.subtitle}</p>}
            </div>
          </div>
          <button type="button" onClick={props.onClose} className="text-slate-400 hover:text-slate-600" aria-label="Close">
            <X className="w-4 h-4" />
          </button>
        </div>
        <div className="px-6 py-5">{props.children}</div>
      </div>
    </div>
  );
}

function PasswordInput(props: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  autoComplete: string;
  placeholder?: string;
}) {
  const [visible, setVisible] = useState(false);
  return (
    <div>
      <label className="block text-xs font-medium text-slate-700 mb-1.5">{props.label}</label>
      <div className="relative">
        <input
          type={visible ? 'text' : 'password'}
          required
          minLength={8}
          autoComplete={props.autoComplete}
          value={props.value}
          placeholder={props.placeholder}
          onChange={(e) => props.onChange(e.target.value)}
          className="w-full pl-3 pr-10 py-2.5 text-sm border border-slate-300 rounded-lg focus:outline-none focus:border-[#142A48]"
        />
        <button
          type="button"
          onClick={() => setVisible((v) => !v)}
          className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
          aria-label={visible ? 'Hide password' : 'Show password'}
        >
          {visible ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
        </button>
      </div>
    </div>
  );
}

function Feedback(props: { error: string | null; success: string | null }) {
  if (props.error) {
    return <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-800">{props.error}</div>;
  }
  if (props.success) {
    return (
      <div className="p-3 rounded-lg bg-emerald-50 border border-emerald-200 text-xs text-emerald-800 whitespace-pre-line">
        {props.success}
      </div>
    );
  }
  return null;
}

/** Lets the signed-in user change their own password. */
export function ChangePasswordModal({ onClose }: { onClose: () => void }) {
  const { changeMyPassword } = useAuth();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSuccess(null);
    if (next !== confirm) {
      setError('The new passwords do not match.');
      return;
    }
    if (next === current) {
      setError('Choose a password different from the current one.');
      return;
    }
    setBusy(true);
    try {
      await changeMyPassword(current, next);
      setSuccess('Password changed. Use the new password next time you sign in.');
      setCurrent('');
      setNext('');
      setConfirm('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not change the password.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <ModalFrame title="Change My Password" subtitle="At least 8 characters." onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        <PasswordInput label="Current Password" value={current} onChange={setCurrent} autoComplete="current-password" />
        <PasswordInput label="New Password" value={next} onChange={setNext} autoComplete="new-password" />
        <PasswordInput label="Confirm New Password" value={confirm} onChange={setConfirm} autoComplete="new-password" />
        <Feedback error={error} success={success} />
        <div className="flex justify-end gap-2 pt-1">
          <button type="button" onClick={onClose} className="px-4 py-2 text-xs font-medium text-slate-600 bg-slate-100 rounded-lg hover:bg-slate-200">
            {success ? 'Close' : 'Cancel'}
          </button>
          <button
            type="submit"
            disabled={busy}
            className="px-4 py-2 text-xs font-medium text-white bg-[#142A48] rounded-lg hover:opacity-95 disabled:opacity-60"
          >
            {busy ? 'Saving...' : 'Change Password'}
          </button>
        </div>
      </form>
    </ModalFrame>
  );
}

/**
 * Admin action: set a password for another person. When `createsAccount` is true the person has
 * an invite but no login yet, and this creates their login.
 */
export function SetUserPasswordModal(props: {
  email: string;
  displayName: string;
  createsAccount?: boolean;
  onClose: () => void;
  onDone?: () => void;
}) {
  const [password, setPassword] = useState(() => generatePassword());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const res = await adminSetUserPassword(props.email, password, props.displayName);
      setSuccess(
        `${res.created ? 'Login created' : 'Password updated'} for ${props.email}.\nShare this password with them privately; they can change it from Profile → Change Password.`
      );
      props.onDone?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not set the password.');
    } finally {
      setBusy(false);
    }
  };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(`Email: ${props.email}\nPassword: ${password}`);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  };

  return (
    <ModalFrame
      title={props.createsAccount ? 'Create Login' : 'Reset Password'}
      subtitle={`${props.displayName || props.email} · ${props.email}`}
      onClose={props.onClose}
    >
      <form onSubmit={submit} className="space-y-4">
        <div>
          <PasswordInput label="New Password" value={password} onChange={setPassword} autoComplete="new-password" />
          <div className="flex items-center gap-3 mt-2 text-[11px]">
            <button type="button" onClick={() => setPassword(generatePassword())} className="font-medium text-[#142A48] hover:underline">
              Generate another
            </button>
            <button type="button" onClick={() => void copy()} className="font-medium text-[#142A48] hover:underline">
              {copied ? 'Copied!' : 'Copy email + password'}
            </button>
          </div>
        </div>
        <Feedback error={error} success={success} />
        <div className="flex justify-end gap-2 pt-1">
          <button type="button" onClick={props.onClose} className="px-4 py-2 text-xs font-medium text-slate-600 bg-slate-100 rounded-lg hover:bg-slate-200">
            {success ? 'Close' : 'Cancel'}
          </button>
          {!success && (
            <button
              type="submit"
              disabled={busy}
              className="px-4 py-2 text-xs font-medium text-white bg-[#142A48] rounded-lg hover:opacity-95 disabled:opacity-60"
            >
              {busy ? 'Saving...' : props.createsAccount ? 'Create Login' : 'Set Password'}
            </button>
          )}
        </div>
      </form>
    </ModalFrame>
  );
}
