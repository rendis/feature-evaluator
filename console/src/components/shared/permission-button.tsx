import { useTranslation } from 'react-i18next';

import type { Permission } from '@/auth/roles';
import type { ButtonProps } from '@/components/ui/button';

import { Button } from '@/components/ui/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { usePermissions } from '@/hooks/use-permissions';

interface PermissionButtonProps extends ButtonProps {
  permission: Permission;
  tooltipMessage?: string;
}

export function PermissionButton({ permission, tooltipMessage, ...props }: PermissionButtonProps) {
  const { can } = usePermissions();
  const allowed = can(permission);
  const { t } = useTranslation('common');

  if (!allowed) {
    return (
      <Tooltip>
        <TooltipTrigger asChild>
          <span tabIndex={0}>
            <Button
              {...props}
              disabled
              aria-disabled="true"
              tabIndex={-1}
              onClick={(event) => {
                event.preventDefault();
                event.stopPropagation();
              }}
            />
          </span>
        </TooltipTrigger>
        <TooltipContent>{tooltipMessage ?? t('errors.forbidden')}</TooltipContent>
      </Tooltip>
    );
  }

  return <Button {...props} />;
}
