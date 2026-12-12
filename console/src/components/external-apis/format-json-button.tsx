import { AlignLeft } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';

export function FormatJsonButton({ onClick }: { onClick: () => void }) {
  const { t } = useTranslation('external-apis');
  return (
    <Button type="button" size="sm" variant="outline" onClick={onClick}>
      <AlignLeft aria-hidden="true" className="size-4" />
      {t('actions.formatJson')}
    </Button>
  );
}
