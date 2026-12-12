import { useTranslation } from 'react-i18next';

import type { MemberRole } from '@/api/types';

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';

interface RoleSelectProps {
  label: string;
  value: MemberRole;
  onValueChange: (value: MemberRole) => void;
  disabled?: boolean;
  excludeOwner?: boolean;
}

const ROLES: MemberRole[] = ['owner', 'admin', 'editor', 'viewer'];

export function RoleSelect({
  label,
  value,
  onValueChange,
  disabled,
  excludeOwner,
}: RoleSelectProps) {
  const { t } = useTranslation('settings');
  const roles = excludeOwner ? ROLES.filter((r) => r !== 'owner') : ROLES;

  return (
    <Select value={value} onValueChange={(v) => onValueChange(v as MemberRole)} disabled={disabled}>
      <SelectTrigger aria-label={label} className="min-w-0 max-w-44">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {roles.map((role) => (
          <SelectItem key={role} value={role}>
            {t(`members.roles.${role}`)}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
