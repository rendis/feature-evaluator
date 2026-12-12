import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';

import { MemberDesktopTable } from './member-desktop-table';
import { MemberMobileCards } from './member-mobile-cards';

import type { Member, MemberRole } from '@/api/types';

import { ConfirmDialog } from '@/components/shared/confirm-dialog';
import { useCurrentUser } from '@/hooks/use-current-user';
import { useSubmissionLoadingModal } from '@/hooks/use-global-loading';
import { usePermissions } from '@/hooks/use-permissions';
import { getVisibleErrorMessage } from '@/lib/display-error';
import { useRemoveMember, useUpdateMemberRole } from '@/mutations/member-mutations';

interface MemberTableProps {
  members: Member[];
}

export function MemberTable({ members }: MemberTableProps) {
  const { t } = useTranslation('settings');
  const currentUser = useCurrentUser();
  const { can } = usePermissions();
  const updateRole = useUpdateMemberRole();
  const removeMember = useRemoveMember();
  const [deleteTarget, setDeleteTarget] = useState<Member | null>(null);

  const canManage = can('members.manage');
  const pending = updateRole.isPending || removeMember.isPending;
  useSubmissionLoadingModal(pending, 'update');
  const target = members.find((member) => member.id === deleteTarget?.id);
  const removable = canManage && target && target.role !== 'owner' && target.id !== currentUser.id;

  const handleRoleChange = (member: Member, role: MemberRole) => {
    if (!canManage || pending || role === member.role || role === 'owner') return;
    if (member.id === currentUser.id || member.role === 'owner') return;
    updateRole.mutate(
      { id: member.id, role },
      { onError: (error) => toast.error(getVisibleErrorMessage(error, t('members.roleError'))) },
    );
  };

  const handleDelete = () => {
    if (!removable || pending) return;
    removeMember.mutate(target.id, {
      onSuccess: () => setDeleteTarget(null),
      onError: (error) => toast.error(getVisibleErrorMessage(error, t('members.removeError'))),
    });
  };

  const shared = { members, currentUser, canManage, handleRoleChange, setDeleteTarget };

  return (
    <>
      <MemberDesktopTable {...shared} />
      <MemberMobileCards {...shared} />
      <ConfirmDialog
        open={!!removable}
        onOpenChange={(open) => !open && setDeleteTarget(null)}
        title={t('members.deleteConfirm.title')}
        description={t('members.deleteConfirm.description', { email: target?.email })}
        variant="destructive"
        onConfirm={handleDelete}
        loading={removeMember.isPending}
      />
    </>
  );
}
