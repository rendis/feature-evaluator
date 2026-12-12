import type { TierRef } from '@/api/types';
import type { CSSProperties } from 'react';

import { cn } from '@/lib/utils';

interface TierBadgeProps {
  tier: TierRef & { icon?: string };
  size?: 'sm' | 'default';
}

export function TierBadge({ tier, size = 'default' }: TierBadgeProps) {
  const iconSize = size === 'sm' ? 'h-2.5 w-2.5' : 'h-3 w-3';
  const color = tier.color;
  const spriteId = tier.icon ?? `tier-${tier.key}`;

  return (
    <span
      className={cn(
        'text-foreground inline-flex items-center gap-1 rounded-full font-medium',
        size === 'sm' ? 'px-2 py-0.5 text-[10px]' : 'px-2.5 py-0.5 text-xs',
      )}
      style={{
        backgroundColor: `${color}26`,
        border: `1px solid ${color}4D`,
      }}
    >
      <svg
        aria-hidden="true"
        className={iconSize}
        style={
          {
            '--icon-fill': `${color}26`,
            '--icon-stroke': color,
          } as CSSProperties
        }
      >
        <use href={`${import.meta.env.BASE_URL}assets/tiers-sprite.svg#${spriteId}`} />
      </svg>
      {tier.name}
    </span>
  );
}
