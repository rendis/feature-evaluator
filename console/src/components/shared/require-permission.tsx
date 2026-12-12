import { Navigate } from '@tanstack/react-router';

import type { Permission } from '@/auth/roles';
import type { ReactNode } from 'react';

import { usePermissions } from '@/hooks/use-permissions';

export function RequirePermission({
  permission,
  children,
}: {
  permission: Permission;
  children: ReactNode;
}) {
  const { can } = usePermissions();
  return can(permission) ? children : <Navigate to="/auth/access-denied" replace />;
}
