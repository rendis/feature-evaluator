import { LogOut } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { Avatar, AvatarFallback } from '@/components/ui/avatar';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { useAuth } from '@/hooks/use-auth';

export function UserMenu() {
  const { t } = useTranslation();
  const { member, logout, userManager } = useAuth();

  if (!member) return null;

  const initials = (member.displayName || member.email)
    .split(' ')
    .map((n) => n[0])
    .join('')
    .toUpperCase()
    .slice(0, 2);

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          aria-label={t('actions.account')}
          className="relative size-11 rounded-full p-0"
        >
          <Avatar className="h-8 w-8">
            <AvatarFallback className="bg-accent-soft text-accent-soft-foreground text-xs font-semibold">
              {initials}
            </AvatarFallback>
          </Avatar>
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent className="w-56" align="end" forceMount>
        <DropdownMenuLabel className="font-normal">
          <div className="flex flex-col space-y-1 wrap-anywhere">
            <p className="text-sm font-medium leading-none">{member.displayName || member.email}</p>
            <p className="text-muted-foreground text-xs leading-none">{member.email}</p>
            <Badge variant="secondary" className="mt-1 w-fit text-xs capitalize">
              {member.role}
            </Badge>
          </div>
        </DropdownMenuLabel>
        {userManager && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem onClick={() => void logout()}>
              <LogOut className="mr-2 h-4 w-4" />
              {t('actions.logout')}
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
