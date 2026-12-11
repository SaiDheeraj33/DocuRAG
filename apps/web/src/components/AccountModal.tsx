'use client';

import type { MeDto } from '@docurag/shared';
import { LogOut } from 'lucide-react';
import { useState } from 'react';
import type { ApiFailure } from '@/lib/api';
import { api } from '@/lib/api';
import { Button, Field, Modal } from './ui';

export function AccountModal({
  open,
  me,
  onClose,
  onSignedOut,
}: {
  open: boolean;
  me: MeDto;
  onClose: () => void;
  onSignedOut: () => void;
}) {
  const [deleting, setDeleting] = useState(false);
  const [confirmEmail, setConfirmEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function signOut() {
    setBusy(true);
    await api('/api/auth/sign-out', { method: 'POST', body: {} }).catch(() => undefined);
    onSignedOut();
  }

  async function deleteAccount() {
    setBusy(true);
    setError('');
    try {
      await api('/api/account', { method: 'DELETE', body: { confirmEmail } });
      onSignedOut();
    } catch (err) {
      setError((err as ApiFailure).message);
      setBusy(false);
    }
  }

  const close = () => {
    setDeleting(false);
    setConfirmEmail('');
    setError('');
    onClose();
  };

  return (
    <Modal open={open} onClose={close} title={deleting ? 'Delete your account?' : 'Account'}>
      {deleting ? (
        <div className="space-y-4">
          <p>
            This permanently deletes your account, every document and version, everything extracted
            from them, and all your chats. It cannot be undone.
          </p>
          <Field
            id="confirm-email"
            label={`Type ${me.user.email} to confirm`}
            type="email"
            autoComplete="off"
            value={confirmEmail}
            onChange={(e) => setConfirmEmail(e.target.value)}
            error={error || undefined}
          />
          <div className="flex justify-end gap-2">
            <Button onClick={() => setDeleting(false)} disabled={busy}>
              Cancel
            </Button>
            <Button
              variant="danger"
              onClick={deleteAccount}
              loading={busy}
              disabled={confirmEmail.trim().toLowerCase() !== me.user.email.toLowerCase()}
            >
              Delete everything
            </Button>
          </div>
        </div>
      ) : (
        <div className="space-y-5">
          <div>
            <p className="font-medium text-fg">{me.user.name}</p>
            <p>{me.user.email}</p>
          </div>
          <dl className="grid grid-cols-2 gap-3">
            <div className="rounded-lg border border-line p-3">
              <dt className="text-[12px]">Documents</dt>
              <dd className="text-base font-semibold text-fg">
                {me.usage.documents}
                <span className="text-sm font-normal text-muted-fg">
                  {' '}
                  of {me.limits.maxDocuments}
                </span>
              </dd>
            </div>
            <div className="rounded-lg border border-line p-3">
              <dt className="text-[12px]">Questions today</dt>
              <dd className="text-base font-semibold text-fg">
                {me.usage.questionsToday}
                <span className="text-sm font-normal text-muted-fg">
                  {' '}
                  of {me.limits.dailyQuestions}
                </span>
              </dd>
            </div>
          </dl>
          <p className="text-[13px]">
            Limits exist because this deployment runs on a free AI allowance shared by everyone.
            Files up to {me.limits.maxUploadMb} MB and {me.limits.maxPages} pages.
          </p>
          <div className="flex items-center justify-between border-t border-line pt-4">
            <button
              type="button"
              onClick={() => setDeleting(true)}
              className="cursor-pointer rounded-md text-[13px] font-medium text-danger underline-offset-4 hover:underline"
            >
              Delete account…
            </button>
            <Button onClick={signOut} loading={busy}>
              <LogOut className="size-4" aria-hidden /> Sign out
            </Button>
          </div>
        </div>
      )}
    </Modal>
  );
}
