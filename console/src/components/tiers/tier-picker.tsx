import { useQuery } from '@tanstack/react-query';
import { Check, ChevronsUpDown } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import type { TierRef } from '@/api/types';

import { ApiErrorState } from '@/components/shared/error-state';
import { TierBadge } from '@/components/shared/tier-badge';
import { Button } from '@/components/ui/button';
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from '@/components/ui/command';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { packQueries } from '@/queries/pack-queries';

interface TierPickerProps {
  initialTier?: TierRef | null;
  value: string;
  onChange: (key: string) => void;
}

export function TierPicker({ initialTier, value, onChange }: TierPickerProps) {
  const { t } = useTranslation('packs');
  const [open, setOpen] = useState(false);
  const { data: tiers, error, refetch } = useQuery({ ...packQueries.tiers(), enabled: open });
  const selected =
    tiers?.find((tier) => tier.key === value) ?? (initialTier?.key === value ? initialTier : null);
  const categories = [...new Set(tiers?.map((tier) => tier.category))];
  const selectTier = (key: string) => {
    onChange(key === value ? '' : key);
    setOpen(false);
  };

  return (
    <Popover modal open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          variant="outline"
          id="pack-tier"
          type="button"
          role="combobox"
          aria-expanded={open}
          className="w-full justify-between"
        >
          {selected ? (
            <TierBadge tier={selected} />
          ) : (
            <span className="text-muted-foreground">{value || t('tier.placeholder')}</span>
          )}
          <ChevronsUpDown className="ml-2 h-4 w-4 shrink-0 opacity-50" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        className="w-[var(--radix-popover-trigger-width)] p-0"
        align="start"
        onWheel={(e) => e.stopPropagation()}
      >
        {error ? (
          <ApiErrorState error={error} onRetry={() => void refetch()} />
        ) : !tiers ? (
          <p className="text-muted-foreground p-3 text-sm" role="status">
            {t('actions.loading', { ns: 'common' })}
          </p>
        ) : (
          <Command label={t('tier.search')}>
            <CommandInput placeholder={t('tier.search')} />
            <CommandList className="overscroll-contain">
              <CommandEmpty>{t('tier.empty')}</CommandEmpty>
              <CommandItem onSelect={() => selectTier('')}>{t('tier.none')}</CommandItem>
              {categories.map((category) => (
                <CommandGroup key={category} heading={t(`tier.categories.${category}`, category)}>
                  {tiers
                    .filter((tier) => tier.category === category)
                    .map((tier) => (
                      <CommandItem
                        key={tier.key}
                        value={`${tier.name} ${tier.key}`}
                        onSelect={() => selectTier(tier.key)}
                      >
                        <TierBadge tier={tier} />
                        {value === tier.key && <Check className="ml-auto size-4" />}
                      </CommandItem>
                    ))}
                </CommandGroup>
              ))}
            </CommandList>
          </Command>
        )}
      </PopoverContent>
    </Popover>
  );
}
