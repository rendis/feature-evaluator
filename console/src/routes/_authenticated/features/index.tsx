import { useQuery, useSuspenseQuery } from '@tanstack/react-query';
import { createFileRoute, Link } from '@tanstack/react-router';
import { Check, Plus, Search, Tags, ToggleLeft } from 'lucide-react';
import { useDeferredValue, useState } from 'react';
import { useTranslation } from 'react-i18next';

import type { ListFeaturesParams } from '@/api/features';
import type { Tag } from '@/api/types';

import { FeatureList } from '@/components/features/feature-list';
import { EmptyState } from '@/components/shared/empty-state';
import { ApiErrorState } from '@/components/shared/error-state';
import { ListPagination } from '@/components/shared/list-pagination';
import { LoadingSkeleton } from '@/components/shared/loading-skeleton';
import { PageHeader } from '@/components/shared/page-header';
import { PermissionButton } from '@/components/shared/permission-button';
import { TagBadge } from '@/components/shared/tag-badge';
import { Button } from '@/components/ui/button';
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from '@/components/ui/command';
import { Input } from '@/components/ui/input';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { useDebounce } from '@/hooks/use-debounce';
import { featureQueries } from '@/queries/feature-queries';
import { tagQueries } from '@/queries/tag-queries';

export const Route = createFileRoute('/_authenticated/features/')({
  component: FeaturesPage,
  pendingComponent: () => <LoadingSkeleton rows={5} />,
  errorComponent: ({ error }) => <ApiErrorState error={error} />,
});

function FeaturesPage() {
  const { t } = useTranslation('features');
  const [params, setParams] = useState<ListFeaturesParams>({ page: 1, pageSize: 20 });
  const [search, setSearch] = useState('');
  const debouncedSearch = useDebounce(search.trim(), 300);
  const filters = useDeferredValue(params);
  const querySearch = useDeferredValue(debouncedSearch);
  const filtered =
    !!querySearch ||
    (filters.page ?? 1) > 1 ||
    filters.enabled !== undefined ||
    !!filters.environment ||
    !!filters.tags?.length;
  const reset = () => {
    setSearch('');
    setParams({ page: 1, pageSize: 20 });
  };
  const { data } = useSuspenseQuery(
    featureQueries.summaryList({ ...filters, search: querySearch || undefined }),
  );

  const features = data.data;
  const pagination = data.pagination;

  return (
    <div className="space-y-5" aria-busy={filters !== params || querySearch !== debouncedSearch}>
      <PageHeader
        title={t('title')}
        description={t('description')}
        actions={
          <PermissionButton permission="features.write" asChild>
            <Link to="/features/new">
              <Plus className="size-4" />
              {t('createFeature')}
            </Link>
          </PermissionButton>
        }
      />

      <FeaturesFilters
        params={params}
        search={search}
        onSearchChange={(value) => {
          setSearch(value);
          if (params.page !== 1) setParams({ ...params, page: 1 });
        }}
        onChange={setParams}
      />

      {features.length === 0 ? (
        <EmptyState
          icon={<ToggleLeft className="h-10 w-10" />}
          title={filtered ? t('empty.noMatches', { ns: 'common' }) : t('empty.title')}
          description={filtered ? t('empty.hint', { ns: 'common' }) : t('empty.description')}
          action={
            filtered && (
              <Button variant="outline" onClick={reset}>
                {t('actions.clearFilters', { ns: 'common' })}
              </Button>
            )
          }
        />
      ) : (
        <>
          <FeatureList features={features} />
          <ListPagination
            page={pagination.page}
            totalPages={pagination.totalPages}
            onPageChange={(page) => setParams((p) => ({ ...p, page }))}
          />
        </>
      )}
    </div>
  );
}

interface FeaturesFiltersProps {
  params: ListFeaturesParams;
  search: string;
  onSearchChange: (value: string) => void;
  onChange: (params: ListFeaturesParams) => void;
}

function FeaturesFilters({ params, search, onSearchChange, onChange }: FeaturesFiltersProps) {
  const { t } = useTranslation('features');

  return (
    <div className="flex flex-wrap items-center gap-2">
      <div className="relative w-full sm:min-w-56 sm:flex-1">
        <Search className="text-muted-foreground pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2" />
        <Input
          aria-label={t('search')}
          placeholder={t('search')}
          value={search}
          onChange={(e) => onSearchChange(e.target.value)}
          className="pl-9"
        />
      </div>
      <div
        role="group"
        aria-label={t('filters.status')}
        className="bg-muted flex w-full gap-0.5 rounded-lg p-1 sm:w-auto"
      >
        {[
          { value: undefined, label: 'all' },
          { value: true, label: 'enabled' },
          { value: false, label: 'disabled' },
        ].map(({ value, label }) => (
          <Button
            key={label}
            variant="ghost"
            aria-pressed={params.enabled === value}
            size="sm"
            className="h-8 flex-1 rounded-md px-2.5 text-sm aria-pressed:bg-card aria-pressed:text-primary dark:aria-pressed:bg-accent-soft dark:aria-pressed:text-accent-soft-foreground aria-pressed:shadow-sm"
            onClick={() => onChange({ ...params, enabled: value, page: 1 })}
          >
            {t(`filters.${label}`)}
          </Button>
        ))}
      </div>
      <Select
        value={params.environment ?? 'all'}
        onValueChange={(v) =>
          onChange({ ...params, environment: v === 'all' ? undefined : v, page: 1 })
        }
      >
        <SelectTrigger
          aria-label={t('filters.environment')}
          className="w-auto min-w-0 flex-1 sm:w-40 sm:flex-none"
        >
          <SelectValue placeholder={t('filters.environment')} />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="all">{t('filters.environment')}</SelectItem>
          <SelectItem value="dev">{t('environments.dev')}</SelectItem>
          <SelectItem value="uat">{t('environments.uat')}</SelectItem>
          <SelectItem value="production">{t('environments.production')}</SelectItem>
        </SelectContent>
      </Select>
      <TagFilterSelect
        selected={params.tags ?? []}
        onChange={(tags) =>
          onChange({ ...params, tags: tags.length > 0 ? tags : undefined, page: 1 })
        }
      />
    </div>
  );
}

function TagFilterSelect({
  selected,
  onChange,
}: {
  selected: string[];
  onChange: (tags: string[]) => void;
}) {
  const { t } = useTranslation('features');
  const [open, setOpen] = useState(false);
  const { data: tags = [] } = useQuery(tagQueries.list());

  const selectedSet = new Set(selected);
  if (tags.length === 0 && selected.length === 0) return null;

  const toggleTag = (key: string) => {
    if (selectedSet.has(key)) {
      onChange(selected.filter((k) => k !== key));
    } else {
      onChange([...selected, key]);
    }
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button variant="outline" className="gap-2">
          <Tags />
          {t('filters.tags')}
          {selected.length > 0 && <span className="font-mono text-xs">({selected.length})</span>}
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-[220px] p-0" align="start">
        <Command label={t('tags.searchPlaceholder')}>
          <CommandInput placeholder={t('tags.searchPlaceholder')} />
          <CommandList>
            <CommandEmpty>{t('tags.noResults')}</CommandEmpty>
            <CommandGroup>
              {tags.map((tg: Tag) => (
                <CommandItem key={tg.key} onSelect={() => toggleTag(tg.key)}>
                  <div className="flex items-center gap-2">
                    <div
                      className={`flex h-4 w-4 items-center justify-center rounded-sm border ${selectedSet.has(tg.key) ? 'border-primary bg-primary' : 'border-muted-foreground'}`}
                    >
                      {selectedSet.has(tg.key) ? (
                        <Check className="size-3 text-primary-foreground" />
                      ) : null}
                    </div>
                    <TagBadge tag={tg} size="sm" />
                  </div>
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
